package core

import (
	"testing"
)

func lbTestConfig() *DaemonConfig {
	dc := NewDaemonConfig()
	dc.DNS.Servers = []string{"192.0.2.1:53"}
	g := dc.Groups[0]
	own := DefaultDNS()
	own.Servers = []string{"192.0.2.9:53"}
	own.Queries = []DNSQuery{{Name: "example.com", Type: "A"}}
	dc.DNS.Queries = []DNSQuery{{Name: "example.com", Type: "A"}}
	g.DNS = &own
	dc.Groups = []GroupConfig{g}
	return dc
}

// A gateway's own pool follows Settings for load balancing until it is given its own values.
func TestGatewayPoolFollowsSettingsLoadBalancing(t *testing.T) {
	dc := lbTestConfig()
	dc.DNS.SpreadBand, dc.DNS.MaxAttempts, dc.DNS.Spread = 200, 5, false
	_, c := dc.PoolFor(&dc.Groups[0])
	if c.SpreadBand != 200 || c.MaxAttempts != 5 || c.Spread {
		t.Fatalf("a pool at the defaults must follow Settings, got band %d attempts %d spread %v", c.SpreadBand, c.MaxAttempts, c.Spread)
	}
	if c.Servers[0] != "192.0.2.9:53" {
		t.Fatalf("the gateway's own servers must stay: %v", c.Servers)
	}
	// its own values win, and a later Settings change does not touch them
	lb := LBConfig{Spread: true, SpreadBand: 50, DownPercent: 60, FailThreshold: 4, MaxAttempts: 2, LatencyAlpha: 0.5}
	dc.Groups[0].DNS.LB = &lb
	dc.DNS.SpreadBand = 300
	_, c = dc.PoolFor(&dc.Groups[0])
	if c.SpreadBand != 50 || c.DownPercent != 60 || c.FailThreshold != 4 || c.MaxAttempts != 2 || c.LatencyAlpha != 0.5 || !c.Spread || c.LB != nil {
		t.Fatalf("own load balancing: %+v", c)
	}
	// a gateway without its own pool is the shared pool itself
	dc.Groups[0].DNS = nil
	if k, c := dc.PoolFor(&dc.Groups[0]); k != 0 || c.SpreadBand != 300 {
		t.Fatalf("shared pool: key %d band %d", k, c.SpreadBand)
	}
}

// A pool written before LB existed, at values other than the defaults, keeps them (they were set on purpose).
func TestLegacyGatewayPoolKeepsItsOwnValues(t *testing.T) {
	dc := lbTestConfig()
	dc.DNS.SpreadBand = 200
	dc.Groups[0].DNS.SpreadBand = 75
	if l, own := dc.Groups[0].DNS.OwnLB(); !own || l.SpreadBand != 75 {
		t.Fatalf("a legacy pool at non-default values is the gateway's own: %+v %v", l, own)
	}
	if _, c := dc.PoolFor(&dc.Groups[0]); c.SpreadBand != 75 {
		t.Fatalf("band %d, want the pool's own 75", c.SpreadBand)
	}
	dc.Groups[0].DNS.SpreadBand = 20
	if _, own := dc.Groups[0].DNS.OwnLB(); own {
		t.Fatal("a pool at the defaults follows Settings")
	}
}

// The answer cache and the client rules are edited on the Settings page only, so a gateway's own pool must follow
// them: switching the cache off, or setting a rate, there has to reach every gateway.
func TestGatewayPoolFollowsSettingsCacheAndClientRules(t *testing.T) {
	dc := lbTestConfig()
	dc.DNS.Cache = false
	dc.DNS.ClientRate, dc.DNS.ClientBurst, dc.DNS.ClientAction = 5, 7, "refused"
	dc.DNS.AllowedClients = []string{"10.0.0.0/8"}
	dc.DNS.ClientExempt = []string{"10.1.0.0/16"}
	_, c := dc.PoolFor(&dc.Groups[0])
	if c.Cache || c.ClientRate != 5 || c.ClientBurst != 7 || c.ClientAction != "refused" ||
		len(c.AllowedClients) != 1 || len(c.ClientExempt) != 1 {
		t.Fatalf("own pool must follow Settings: %+v", c)
	}
	if c.Servers[0] != "192.0.2.9:53" {
		t.Fatalf("the gateway's own servers must stay: %v", c.Servers)
	}
	p := NewPool(c)
	if p.Cache != nil {
		t.Fatal("cache switched off in Settings, but the gateway's pool still has one")
	}
	if p.lim == nil {
		t.Fatal("rate set in Settings, but the gateway's pool has no limiter")
	}
	// and back again
	dc.DNS.Cache, dc.DNS.ClientRate, dc.DNS.AllowedClients, dc.DNS.ClientExempt = true, 0, nil, nil
	_, c = dc.PoolFor(&dc.Groups[0])
	if p := NewPool(c); p.Cache == nil || p.lim != nil {
		t.Fatalf("settings turned back: cache %v limiter %v", p.Cache != nil, p.lim != nil)
	}
	// the Settings slices are not shared with the pool's copy
	dc.DNS.AllowedClients = []string{"192.0.2.0/24"}
	_, c = dc.PoolFor(&dc.Groups[0])
	c.AllowedClients[0] = "x"
	if dc.DNS.AllowedClients[0] != "192.0.2.0/24" {
		t.Fatal("poolFor must copy the lists")
	}
}

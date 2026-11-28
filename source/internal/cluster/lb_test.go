package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func lbTestConfig() *core.DaemonConfig {
	dc := core.NewDaemonConfig()
	dc.DNS.Servers = []string{"192.0.2.1:53"}
	g := dc.Groups[0]
	own := core.DefaultDNS()
	own.Servers = []string{"192.0.2.9:53"}
	own.Queries = []core.DNSQuery{{Name: "example.com", Type: "A"}}
	dc.DNS.Queries = []core.DNSQuery{{Name: "example.com", Type: "A"}}
	g.DNS = &own
	dc.Groups = []core.GroupConfig{g}
	return dc
}

func TestLoadBalancingConfigRules(t *testing.T) {
	dc := lbTestConfig()
	dc.Groups[0].DNS.LB = &core.LBConfig{Spread: true, SpreadBand: 0, DownPercent: 50, FailThreshold: 2, MaxAttempts: 3, LatencyAlpha: 0.3}
	if err := dc.Validate(); err == nil || !strings.Contains(err.Error(), "spread_band") {
		t.Fatalf("a gateway's lb is validated: %v", err)
	}
	dc = lbTestConfig()
	dc.DNS.LB = &core.LBConfig{Spread: true, SpreadBand: 20, DownPercent: 50, FailThreshold: 2, MaxAttempts: 3, LatencyAlpha: 0.3}
	if err := dc.Validate(); err == nil {
		t.Fatal("the shared pool has no lb of its own")
	}
	// absent unless used, so an older version can still read the file
	b, _ := json.Marshal(core.DefaultDNS())
	if strings.Contains(string(b), `"lb"`) {
		t.Fatalf("lb must be omitted when unused: %s", b)
	}
	// round trip, and a deep copy
	d := core.DefaultDNS()
	d.LB = &core.LBConfig{Spread: true, SpreadBand: 33, DownPercent: 50, FailThreshold: 2, MaxAttempts: 3, LatencyAlpha: 0.3}
	b, _ = json.Marshal(d)
	var back core.DNSConfig
	if err := json.Unmarshal(b, &back); err != nil || back.LB == nil || back.LB.SpreadBand != 33 {
		t.Fatalf("round trip: %v %+v", err, back.LB)
	}
	c := CloneDNS(d)
	c.LB.SpreadBand = 1
	if d.LB.SpreadBand != 33 {
		t.Fatal("cloneDNS must copy lb")
	}
}

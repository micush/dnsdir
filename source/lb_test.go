package main

import (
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

func TestCanvasSetOwnLoadBalancingAndBack(t *testing.T) {
	dc := lbTestConfig()
	dc.DNS.SpreadBand, dc.DNS.MaxAttempts = 200, 4
	gid := dc.Groups[0].GroupID
	msg, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "gateway", Group: gid, SpreadBand: 80, Spread: "off"})
	if err != nil || !strings.Contains(msg, "own load balancing") {
		t.Fatalf("set: %q %v", msg, err)
	}
	lb := dc.Groups[0].DNS.LB
	if lb == nil || lb.SpreadBand != 80 || lb.Spread || lb.MaxAttempts != 4 {
		t.Fatalf("the rest must start from what the gateway used (Settings): %+v", lb)
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "gateway", Group: gid, SpreadBand: 5000}); err == nil {
		t.Fatal("a band of 5000 must be refused")
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "gateway", Group: gid, Spread: "maybe"}); err == nil {
		t.Fatal("--spread must be on or off")
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "gateway", Group: gid, LB: "settings", SpreadBand: 10}); err == nil {
		t.Fatal("--lb settings with values must be refused")
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "gateway", Group: gid, LB: "own"}); err == nil {
		t.Fatal("--lb only takes settings")
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "gateway", Group: gid, LB: "settings"}); err != nil {
		t.Fatal(err)
	}
	if dc.Groups[0].DNS.LB != nil {
		t.Fatal("lb must be gone")
	}
	if _, own := dc.Groups[0].DNS.OwnLB(); own {
		t.Fatal("after --lb settings the pool must not count as own again")
	}
	if _, c := dc.PoolFor(&dc.Groups[0]); c.SpreadBand != 200 || c.MaxAttempts != 4 {
		t.Fatalf("back to Settings: band %d attempts %d", c.SpreadBand, c.MaxAttempts)
	}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
}

// Giving a gateway its own pool (adding a server, setting ECS) must not freeze today's Settings values into it.
func TestNewOwnPoolStillFollowsSettings(t *testing.T) {
	dc := core.NewDaemonConfig()
	dc.DNS.SpreadBand = 200
	dc.Groups[0].DNS = nil
	gid := dc.Groups[0].GroupID
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "gateway", Group: gid, ECS: "off"}); err != nil {
		t.Fatal(err)
	}
	if _, own := dc.Groups[0].DNS.OwnLB(); own {
		t.Fatalf("a pool made by setting ECS must follow Settings, has band %d", dc.Groups[0].DNS.SpreadBand)
	}
	dc.DNS.SpreadBand = 300
	if _, c := dc.PoolFor(&dc.Groups[0]); c.SpreadBand != 300 {
		t.Fatalf("band %d, want 300 after Settings changed", c.SpreadBand)
	}
}

func TestCanvasShowsLoadBalancingInUse(t *testing.T) {
	dc := lbTestConfig()
	dc.DNS.SpreadBand = 200
	cg := buildCanvas(dc, nil, nil)[0]
	if cg.LB.SpreadBand != 200 || cg.LBOwn {
		t.Fatalf("following Settings: %+v own=%v", cg.LB, cg.LBOwn)
	}
	dc.Groups[0].DNS.LB = &core.LBConfig{Spread: true, SpreadBand: 40, DownPercent: 50, FailThreshold: 2, MaxAttempts: 3, LatencyAlpha: 0.3}
	cg = buildCanvas(dc, nil, nil)[0]
	if cg.LB.SpreadBand != 40 || !cg.LBOwn {
		t.Fatalf("own: %+v own=%v", cg.LB, cg.LBOwn)
	}
}

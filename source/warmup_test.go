package main

import (
	"context"
	"testing"
	"time"

	"dnsdir/internal/core"
)

// A gateway that serves DNS must not join the election and take traffic until
// its DNS servers answer: starting at once sent clients to a node that could
// only SERVFAIL until its next probe round.
func TestGatewayWaitsForDNSBeforeServing(t *testing.T) {
	oldE, oldF, oldM := core.WarmEvery, core.WarmFloor, core.WarmMax
	core.WarmEvery, core.WarmFloor, core.WarmMax = 20*time.Millisecond, 10*time.Second, 10*time.Second
	defer func() { core.WarmEvery, core.WarmFloor, core.WarmMax = oldE, oldF, oldM }()

	up := newFakeDNS(t)
	up.mode.Store(3) // SERVFAIL: not answering yet
	g := core.DefaultGroup()
	g.Interface = "dnsdirnone0" // no such interface: the engine starts and idles, nothing on the host changes
	d := testDNSCfg(up.addr)
	g.DNSProxy, g.DNS = true, &d
	dc := core.NewDaemonConfig()
	dc.Groups = []core.GroupConfig{g}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	s := core.NewSupervisor(context.Background(), dc)
	t.Cleanup(s.StopAll)
	s.RefreshPool(dc, true)
	s.Mu.Lock()
	s.StartGroupWhenReadyLocked(g)
	s.Mu.Unlock()
	time.Sleep(300 * time.Millisecond)
	if n := len(s.EngineList()); n != 0 {
		t.Fatalf("started %d engine(s) while no DNS server answered", n)
	}
	if !s.WarmingGroups()[1] {
		t.Fatal("not reported as warming up")
	}
	groups := buildCanvas(dc, nil, s.PoolList())
	markWarming(groups, s.WarmingGroups())
	if groups[0].Status != "warn" || groups[0].Families[0].Status != "warn" {
		t.Fatalf("canvas while warming: %s %s", groups[0].Status, groups[0].Detail)
	}
	up.mode.Store(0) // the server starts answering
	deadline := time.Now().Add(5 * time.Second)
	for len(s.EngineList()) == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if len(s.EngineList()) == 0 {
		t.Fatal("never started after the server began answering")
	}
	if s.WarmingGroups()[1] {
		t.Fatal("still reported as warming up")
	}
}

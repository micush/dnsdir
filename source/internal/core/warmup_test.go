package core

import (
	"context"
	"testing"
	"time"
)

// Pausing (or removing) the gateway while it waits cancels the start; a gateway
// with nothing to wait for starts at once; and after the floor one answering
// server is enough while another stays down.
func TestWarmupCancelAndFloor(t *testing.T) {
	oldE, oldF, oldM := WarmEvery, WarmFloor, WarmMax
	WarmEvery, WarmFloor, WarmMax = 20*time.Millisecond, 200*time.Millisecond, 10*time.Second
	defer func() { WarmEvery, WarmFloor, WarmMax = oldE, oldF, oldM }()

	good, bad := newFakeDNS(t), newFakeDNS(t)
	bad.mode.Store(2)
	g := DefaultGroup()
	g.Interface = "dnsdirnone0"
	d := testDNSCfg(good.addr, bad.addr)
	g.DNSProxy, g.DNS = true, &d
	dc := NewDaemonConfig()
	dc.Groups = []GroupConfig{g}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	s := NewSupervisor(context.Background(), dc)
	t.Cleanup(s.StopAll)
	s.RefreshPool(dc, true)

	// one server up, one down: waits for the floor, then starts with the one
	s.Mu.Lock()
	s.StartGroupWhenReadyLocked(g)
	s.Mu.Unlock()
	time.Sleep(60 * time.Millisecond)
	if n := len(s.EngineList()); n != 0 {
		t.Fatalf("started before the floor with a server still down (%d)", n)
	}
	deadline := time.Now().Add(3 * time.Second)
	for len(s.EngineList()) == 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if len(s.EngineList()) == 0 {
		t.Fatal("did not start once one server answered past the floor")
	}
	s.Mu.Lock()
	for _, e := range s.stopGroupLocked(1) {
		e.Stop()
	}
	s.Mu.Unlock()

	// cancelled by stopping the group (pause/remove)
	good.mode.Store(2)
	s.Mu.Lock()
	s.StartGroupWhenReadyLocked(g)
	s.Mu.Unlock()
	time.Sleep(60 * time.Millisecond)
	s.Mu.Lock()
	s.stopGroupLocked(1)
	s.Mu.Unlock()
	good.mode.Store(0)
	time.Sleep(300 * time.Millisecond)
	if n := len(s.EngineList()); n != 0 || s.WarmingGroups()[1] {
		t.Fatalf("a cancelled warm-up still started the group (%d engines)", n)
	}

	// nothing to wait for (no DNS servers configured yet): starts at once
	g2 := DefaultGroup()
	g2.Interface = "dnsdirnone0"
	d2 := testDNSCfg()
	g2.DNS = &d2
	dc2 := NewDaemonConfig()
	dc2.Groups = []GroupConfig{g2}
	if err := dc2.Validate(); err != nil {
		t.Fatal(err)
	}
	s2 := NewSupervisor(context.Background(), dc2)
	t.Cleanup(s2.StopAll)
	s2.RefreshPool(dc2, true)
	s2.Mu.Lock()
	s2.StartGroupWhenReadyLocked(g2)
	s2.Mu.Unlock()
	if len(s2.EngineList()) == 0 {
		t.Fatal("a gateway with no DNS servers has nothing to wait for and must start at once")
	}
}

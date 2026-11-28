package main

import (
	"context"
	"testing"
	"time"

	"dnsdir/internal/core"
)

// The canvas marks the servers that take turns (the GUI draws their line blue); a server that is slower than the
// band, one that is down and every server with spread off are not marked.
func TestCanvasMarksServersInBand(t *testing.T) {
	a, b, slow, down := newFakeDNS(t), newFakeDNS(t), newFakeDNS(t), newFakeDNS(t)
	for _, f := range []*fakeDNS{a, b} {
		f.delay.Store(int64(20 * time.Millisecond))
	}
	slow.delay.Store(int64(400 * time.Millisecond))
	down.mode.Store(2)
	for _, spread := range []bool{true, false} {
		d := testDNSCfg(a.addr, b.addr, slow.addr, down.addr)
		d.Spread = spread
		d.SpreadBand = 150 // wide, so scheduling jitter on a loaded machine cannot push one of the two equal servers out of it; the slow one is 20 times slower
		d.ProbeTimeoutMS, d.QueryTimeoutMS = 1000, 1000
		g := core.DefaultGroup()
		g.DNSProxy, g.DNS = true, &d
		dc := core.NewDaemonConfig()
		dc.Groups = []core.GroupConfig{g}
		s := core.NewSupervisor(context.Background(), dc)
		s.RefreshPool(dc, true)
		rows := []core.SnapshotRow{{GroupID: 1, AF: "v4", Local: true, State: "active", DNSUp: true}}
		cv := buildCanvas(dc, rows, s.PoolList())
		s.StopAll()
		got := map[string]bool{}
		for _, sv := range cv[0].Servers {
			got[sv.Addr] = sv.InBand
		}
		want := map[string]bool{a.addr: spread, b.addr: spread, slow.addr: false, down.addr: false}
		for addr, w := range want {
			if got[addr] != w {
				t.Fatalf("spread=%v: in_band of %s = %v, want %v (all: %v)", spread, addr, got[addr], w, got)
			}
		}
	}
}

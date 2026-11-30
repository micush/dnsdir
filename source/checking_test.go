package main

import (
	"context"
	"testing"
	"time"
)

// A node that has just restarted (an update) does not show the others as down while its first round is out: they are "checking"
// on the Upgrade, Cluster and Topology pages, and that first round goes out at once, not after a sync interval.
func TestRestartedNodeChecksBeforeSayingDown(t *testing.T) {
	a, b := newTNode(t, "A"), newTNode(t, "B")
	b.join(a)
	b.sync()
	a.sync()
	// a restart: nothing known of the others, and a long interval, so only the first round can bring them back in time
	a.mg.cl.ForgetPeers(120)
	for _, n := range a.mg.cl.UpdateNodes() {
		if !n.Self && (!n.Checking || n.Reachable) {
			t.Fatalf("Upgrade page right after a restart: %+v (want checking, not reachable)", n)
		}
	}
	v := a.mg.cl.View()
	for _, p := range v.Peers {
		if !p.Self && !p.Checking {
			t.Fatalf("Cluster page right after a restart: %+v (want checking)", p)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.mg.cl.Run(ctx)
	deadline := time.Now().Add(5 * time.Second)
	for {
		ok := true
		for _, n := range a.mg.cl.UpdateNodes() {
			if !n.Self && (n.Checking || !n.Reachable) {
				ok = false
			}
		}
		if ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the first round did not go out at once: %+v", a.mg.cl.UpdateNodes())
		}
		time.Sleep(50 * time.Millisecond)
	}
	// a node that does not answer, once asked, is down as before (not "checking" for ever)
	b.mg.cl.Stop()
	a.mg.cl.ForgetPeers(1)
	ctx2, cancel2 := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel2()
	a.mg.cl.SyncOnce(ctx2)
	for _, n := range a.mg.cl.UpdateNodes() {
		if !n.Self && (n.Checking || n.Reachable) {
			t.Fatalf("a node that does not answer: %+v (want down)", n)
		}
	}
}

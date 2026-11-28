package main

import (
	"context"
	"encoding/json"
	"net/netip"
	"testing"

	"dnsdir/internal/core"
	"dnsdir/internal/mcp"
	"dnsdir/internal/web"
)

// ── through two real cluster nodes ───────────────────────────────────────────

func withWeb(t *testing.T, n *tnode) {
	t.Helper()
	sup := core.NewSupervisor(context.Background(), core.NewDaemonConfig())
	st := NewStatusServer("", sup)
	st.mg = n.mg
	ws := web.NewWebServer(n.mg, st, &fakeAuth{})
	mcp.NewMCPEndpoint(ws)
	n.mg.webH = ws.Handler()
}

// Both nodes answer: the cluster's numbers are the two added (both nodes of this test share one process, so each answers
// with the same numbers, and the sum is twice any one's).
func TestClusterQStatsAndHostThroughTheRelay(t *testing.T) {
	a, b := twoNodeCluster(t)
	withWeb(t, a)
	withWeb(t, b)
	for i := 0; i < 40; i++ {
		core.Qstats.Record(netip.MustParseAddr("192.0.2.77"), "relay.example", 1, false, 0)
	}
	core.Hoststats.Sample()
	args, _ := json.Marshal(map[string]string{"from": "1h"})

	// statistics
	one, err := a.mg.Op("qstats.get", args, "tester")
	if err != nil {
		t.Fatal(err)
	}
	both, err := a.mg.Op("qstats.cluster", args, "tester")
	if err != nil {
		t.Fatal(err)
	}
	o, c := one.(*core.QStatsResult), both.(*core.QStatsResult)
	if o.Sums.Total == 0 {
		t.Fatal("nothing was recorded")
	}
	if c.Sums.Total != 2*o.Sums.Total {
		t.Fatalf("cluster total %d, one node %d", c.Sums.Total, o.Sums.Total)
	}
	if c.Cluster == nil || len(c.Cluster.Nodes) != 2 || !c.Cluster.Nodes[0].OK || !c.Cluster.Nodes[1].OK {
		t.Fatalf("cluster info %+v", c.Cluster)
	}

	// host load
	oh, err := a.mg.Op("host.get", args, "tester")
	if err != nil {
		t.Fatal(err)
	}
	bh, err := a.mg.Op("host.cluster", args, "tester")
	if err != nil {
		t.Fatal(err)
	}
	h1, h2 := oh.(*core.HostResult), bh.(*core.HostResult)
	if h1.Now.Cores == 0 || h2.Now.Cores != 2*h1.Now.Cores || h2.Now.MemTotal != 2*h1.Now.MemTotal {
		t.Fatalf("cores %d vs %d, memory %d vs %d", h2.Now.Cores, h1.Now.Cores, h2.Now.MemTotal, h1.Now.MemTotal)
	}

	// a node that cannot be reached is named, and the rest are still added
	b.mg.webH = nil // it answers 503 to the relay
	both, err = a.mg.Op("qstats.cluster", args, "tester")
	if err != nil {
		t.Fatal(err)
	}
	c = both.(*core.QStatsResult)
	if c.Sums.Total != o.Sums.Total || c.Cluster.Nodes[1].OK || c.Cluster.Nodes[1].Error == "" {
		t.Fatalf("with one node down: total %d, info %+v", c.Sums.Total, c.Cluster)
	}
}

// Not clustered: just this node.
func TestClusterQStatsWithoutACluster(t *testing.T) {
	e := newWebEnv(t)
	args, _ := json.Marshal(map[string]string{"from": "1h"})
	got, err := e.mg.Op("qstats.cluster", args, "tester")
	if err != nil {
		t.Fatal(err)
	}
	r := got.(*core.QStatsResult)
	if r.Cluster == nil || len(r.Cluster.Nodes) != 1 || !r.Cluster.Nodes[0].OK {
		t.Fatalf("cluster info %+v", r.Cluster)
	}
}

// Two nodes with one host name are told apart by address, as in the Node menu.
func TestClusterNodesWithOneHostNameAreNamedByAddress(t *testing.T) {
	a, b := twoNodeCluster(t)
	withWeb(t, a)
	withWeb(t, b)
	// both nodes of this test run in one process, so they have one host name
	args, _ := json.Marshal(map[string]string{"from": "1h"})
	got, err := a.mg.Op("qstats.cluster", args, "tester")
	if err != nil {
		t.Fatal(err)
	}
	nodes := got.(*core.QStatsResult).Cluster.Nodes
	if len(nodes) != 2 || nodes[0].Name == nodes[1].Name {
		t.Fatalf("nodes %+v", nodes)
	}
}

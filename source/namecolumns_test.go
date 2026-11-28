package main

import (
	"context"
	"reflect"
	"testing"

	"dnsdir/internal/core"
)

// The two nodes of a cluster tell each other their addresses, so each can name the other's gateway address.
func TestPeersReportTheirAddresses(t *testing.T) {
	a, b := twoNodeCluster(t)
	a.mg.gwIPsFn = func() []string { return []string{"10.1.1.1", "fe80::1"} }
	b.mg.gwIPsFn = func() []string { return []string{"10.1.1.2", "fe80::2"} }
	a.sync()
	b.sync()
	v := a.mg.cl.View()
	if len(v.Peers) != 2 {
		t.Fatalf("peers %+v", v.Peers)
	}
	self, other := v.Peers[0], v.Peers[1]
	if !self.Self || !reflect.DeepEqual(self.GwIPs, []string{"10.1.1.1", "fe80::1"}) {
		t.Fatalf("self: %+v", self)
	}
	if !reflect.DeepEqual(other.GwIPs, []string{"10.1.1.2", "fe80::2"}) {
		t.Fatalf("the other node's gateway addresses: %+v", other)
	}
	if len(self.IPs) == 0 || !reflect.DeepEqual(self.IPs, other.IPs) { // both nodes of the test are on this one machine
		t.Fatalf("addresses: self %v other %v", self.IPs, other.IPs)
	}
	names := core.NodeNamesByIP(v.Peers)
	if names["10.1.1.2"] == "" || names["10.1.1.2"] != names["fe80::2"] || names["10.1.1.1"] == names["10.1.1.2"] {
		t.Fatalf("names %v", names)
	}
}

// The DNS page's servers carry the names given on the Topology page, for the shared pool and for a gateway's own.
func TestDNSStatusServersCarryTheirNames(t *testing.T) {
	shared := newUDPStub(t, func(q []byte, reply func([]byte)) { reply(answerTo(q)) })
	own := newUDPStub(t, func(q []byte, reply func([]byte)) { reply(answerTo(q)) })
	sc, oc := testDNSCfg(shared.addr), testDNSCfg(own.addr)
	sc.ServerNames = map[string]string{shared.addr: "shared-ns"}
	oc.ServerNames = map[string]string{own.addr: "own-ns"}
	mk := func(id int, vip string, d *core.DNSConfig) core.GroupConfig {
		g := core.DefaultGroup()
		g.GroupID, g.VIP4, g.DNSProxy, g.DNS = id, vip, true, d
		return g
	}
	dc := core.NewDaemonConfig()
	dc.DNS = sc
	dc.Groups = []core.GroupConfig{mk(1, "10.1.0.1/24", &oc), mk(2, "10.2.0.1/24", nil)}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	s := core.NewSupervisor(context.Background(), dc)
	s.RefreshPool(dc, true)
	t.Cleanup(func() { s.StopAll() })
	st := NewStatusServer("", s)
	res := st.DNSStatus()
	pools := res["data"].(map[string]any)["pools"].([]map[string]any)
	got := map[int]string{}
	for _, p := range pools {
		for _, sv := range p["servers"].([]core.ServerStat) {
			got[p["key"].(int)] = sv.Name
		}
	}
	if got[0] != "shared-ns" || got[1] != "own-ns" {
		t.Fatalf("names by pool: %v", got)
	}
	// a server without a name has none
	sc.ServerNames = nil
	if n := s.ServerNames(0)[shared.addr]; n != "shared-ns" {
		t.Fatalf("the running configuration still names it: %q", n)
	}
}

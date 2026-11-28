package cluster

import (
	"testing"

	"dnsdir/internal/core"
)

func pauseTestConfig() *core.DaemonConfig {
	dc := core.NewDaemonConfig()
	g := core.DefaultGroup()
	g.DNS = nil
	dc.Groups = []core.GroupConfig{g}
	dc.DNS.Servers = []string{"192.0.2.1:53", "192.0.2.2:53"}
	dc.DNS.Queries = []core.DNSQuery{{Name: "a.example", Type: "A"}, {Name: "b.example", Type: "A"}}
	if err := dc.Validate(); err != nil {
		panic(err)
	}
	return dc
}

func TestPauseScopeEffectiveLiveShared(t *testing.T) {
	dc := pauseTestConfig()
	k := core.QueryKey("192.0.2.1:53", "a.example", "A")
	dc.PausedQueriesHere = []string{k}
	dc.PausedServersHere = []string{"192.0.2.2:53"}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	eff := dc.Effective()
	if eff.DNS.QueryPausedScope("192.0.2.1:53", core.DNSQuery{Name: "a.example", Type: "A"}) != "node" || eff.DNS.ServerPausedScope("192.0.2.2:53") != "node" {
		t.Fatal("effective config lost the node-local pauses")
	}
	live := eff.DNS.Live()
	if len(live.Servers) != 1 || live.Servers[0] != "192.0.2.1:53" {
		t.Fatalf("live servers: %v", live.Servers)
	}
	for _, q := range live.QueriesFor("192.0.2.1:53") {
		if q.Name == "a.example" {
			t.Fatal("paused domain still probed")
		}
	}
	// the node-local lists are never replicated; the shared ones are
	if h1 := SharedOf(dc).Hash(); h1 != SharedOf(pauseTestConfig()).Hash() {
		t.Fatal("node-local pauses changed the shared hash")
	}
	dc.DNS.PausedQueries = []string{core.QueryKey("192.0.2.2:53", "b.example", "A")}
	if SharedOf(dc).Hash() == SharedOf(pauseTestConfig()).Hash() {
		t.Fatal("shared domain pause not replicated")
	}
	// pausing a domain must restart the pool; a rename of a server label must not
	a, b := pauseTestConfig(), pauseTestConfig()
	b.DNS.PausedQueries = []string{k}
	if reflectEqualLive(a.DNS, b.DNS) {
		t.Fatal("domain pause does not change the live pool")
	}
}

func reflectEqualLive(a, b core.DNSConfig) bool {
	x, y := a.Live(), b.Live()
	return len(x.QueriesFor("192.0.2.1:53")) == len(y.QueriesFor("192.0.2.1:53"))
}

package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func TestSharedConfigCarriesGroupPools(t *testing.T) {
	g := core.DefaultGroup()
	d := testDNSCfg("1.1.1.1")
	d.ServerQueries = map[string][]core.DNSQuery{"1.1.1.1": {{Name: "a.example", Type: "A"}}}
	g.DNS, g.DNSProxy = &d, true
	dc := core.NewDaemonConfig()
	dc.Groups = []core.GroupConfig{g}
	dc.DNS = testDNSCfg("9.9.9.9")
	if err := dc.Validate(); err != nil { // normalises addresses, as every real save does
		t.Fatal(err)
	}
	sh := SharedOf(dc)
	h1 := sh.Hash()

	// the replica starts without the group's pool and adopts it
	rep := core.NewDaemonConfig()
	rep.DNS = testDNSCfg("9.9.9.9")
	rg := core.DefaultGroup()
	rg.Interface = "eth7"
	rg.GroupID, rg.VIP4 = 1, g.VIP4
	rep.Groups = []core.GroupConfig{rg}
	changed, err := MergeShared(rep, sh, SeedsOf(dc))
	if err != nil || !changed {
		t.Fatalf("merge: %v %v", changed, err)
	}
	if rep.Groups[0].DNS == nil || len(rep.Groups[0].DNS.ServerQueries) != 1 || !rep.Groups[0].DNSProxy {
		t.Fatalf("the pool must replicate: %+v", rep.Groups[0].DNS)
	}
	if rep.Groups[0].Interface != "eth7" {
		t.Fatal("the interface stays local")
	}
	if SharedOf(rep).Hash() != h1 {
		t.Fatal("after the merge both nodes must hash the same")
	}
	// zero gateways replicate too
	empty := SharedConfig{DNS: dc.DNS, Groups: []SharedGroup{}}
	if err := empty.Validate(); err != nil {
		t.Fatalf("an empty shared config is valid: %v", err)
	}
	if _, err := MergeShared(rep, empty, nil); err != nil || len(rep.Groups) != 0 {
		t.Fatalf("empty merge: %v %d", err, len(rep.Groups))
	}
}

func TestHistoryDescribesCanvasChanges(t *testing.T) {
	mk := func(mut func(*core.GroupConfig)) *core.DaemonConfig {
		dc := core.NewDaemonConfig()
		dc.Groups[0].DNSProxy = true
		d := testDNSCfg("1.1.1.1:53")
		d.Queries = nil
		d.ServerQueries = map[string][]core.DNSQuery{"1.1.1.1:53": {{Name: "a.example", Type: "A"}}}
		dc.Groups[0].DNS = &d
		if mut != nil {
			mut(&dc.Groups[0])
		}
		return dc
	}
	before := mk(nil)
	after := mk(func(g *core.GroupConfig) {
		g.DNS.Servers = append(g.DNS.Servers, "2.2.2.2:53")
		g.DNS.ServerQueries["2.2.2.2:53"] = []core.DNSQuery{{Name: "b.example", Type: "A"}}
		g.DNS.ServerQueries["1.1.1.1:53"] = nil
	})
	var detail string
	for _, s := range ConfigSections(before, after) {
		detail += s.Label + ": " + s.Detail + "\n"
	}
	for _, want := range []string{"servers added 2.2.2.2:53", "domains added 2.2.2.2:53 b.example/A", "domains removed 1.1.1.1:53 a.example/A"} {
		if !strings.Contains(detail, want) {
			t.Fatalf("history should say %q, got:\n%s", want, detail)
		}
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

package cluster

import (
	"strconv"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func clientsOf(r *core.QStatsResult) string {
	var l []string
	for _, c := range r.Clients {
		l = append(l, c.Name+"="+strconv.FormatUint(c.Count, 10))
	}
	return strings.Join(l, " ")
}

// In a cluster, a node before v619 answers with every client: they are left out, and its queries over the transport are "(others)".
func TestMergeTopClientsByTransport(t *testing.T) {
	mk := func(proto string, clients ...core.NameCount) *core.QStatsResult {
		return &core.QStatsResult{Proto: proto, Start: 0, Step: 60, Total: []uint64{10}, NoError: []uint64{10}, ServFail: []uint64{0}, NXDomain: []uint64{0},
			Refused: []uint64{0}, Other: []uint64{0}, Updates: []uint64{0}, ClientsN: []uint64{2}, Sums: core.QStatsSums{Total: 10, Clients: 2},
			Protos: []core.NameCount{{Name: "UDP · IPv4", Count: 6}, {Name: "DoT · IPv4", Count: 4}}, Clients: clients}
	}
	a := mk("DoT · IPv4", core.NameCount{Name: "192.0.2.1", Count: 4})
	old := mk("", core.NameCount{Name: "192.0.2.7", Count: 6}, core.NameCount{Name: "192.0.2.8", Count: 4})
	r := MergeQStats([]clusterPart[core.QStatsResult]{qpart("A", a), qpart("B", old)}, infosOf("A", "B"))
	if got := clientsOf(r); got != "192.0.2.1=4 (others)=4" || r.Proto != "DoT · IPv4" {
		t.Fatalf("merged: %s (%q)", got, r.Proto)
	}
	// every node older: nothing was filtered, and the answer says so
	r = MergeQStats([]clusterPart[core.QStatsResult]{qpart("B", old)}, infosOf("B"))
	if r.Proto != "" || len(r.Clients) != 2 {
		t.Fatalf("all older: %q %+v", r.Proto, r.Clients)
	}
}

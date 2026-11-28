package cluster

import (
	"reflect"
	"testing"

	"dnsdir/internal/core"
)

func TestMergeQStatsClientsUnionAcrossNodes(t *testing.T) {
	mk := func(start int64, total []uint64, news [][]string) *core.QStatsResult {
		return &core.QStatsResult{Start: start, Step: 60, From: start, To: start + 180, Total: total, ClientsNew: news}
	}
	a := mk(600, []uint64{1, 1, 1}, [][]string{{"x", "y"}, nil, {"z"}})
	b := mk(660, []uint64{1, 1, 1}, [][]string{{"y"}, {"w", "x"}, nil})
	r := MergeQStats([]clusterPart[core.QStatsResult]{qpart("A", a), qpart("B", b)}, infosOf("A", "B"))
	if want := []uint64{2, 2, 4, 4}; !reflect.DeepEqual(r.ClientsN, want) {
		t.Fatalf("cluster running count %v, want %v (a client two nodes saw counts once)", r.ClientsN, want)
	}
	if r.Sums.Clients != 4 {
		t.Fatalf("tile %d, want 4", r.Sums.Clients)
	}
}

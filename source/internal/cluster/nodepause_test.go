package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func TestNodePauseFlagIsLocalAndOptional(t *testing.T) {
	dc := core.NewDaemonConfig()
	if b, _ := json.Marshal(dc); strings.Contains(string(b), "node_paused") {
		t.Fatalf("a config that never paused the node must have no node_paused key (older versions reject unknown keys): %s", b)
	}
	dc.NodePaused = true
	b, _ := json.Marshal(dc)
	var back core.DaemonConfig
	if err := json.Unmarshal(b, &back); err != nil || !back.NodePaused {
		t.Fatalf("round trip: %v %+v", err, back.NodePaused)
	}
	if sb, _ := json.Marshal(SharedOf(dc)); strings.Contains(string(sb), "paused") {
		t.Fatalf("the node pause is per node and must not be replicated: %s", sb)
	}
}

func TestNodePauseHistoryReadsInWords(t *testing.T) {
	a, b := core.NewDaemonConfig(), core.NewDaemonConfig()
	b.NodePaused = true
	var found bool
	for _, s := range ConfigSections(a, b) {
		if s.Label == "Node" && strings.Contains(s.Detail, "paused") {
			found = true
		}
	}
	if !found {
		t.Fatalf("history diff: %+v", ConfigSections(a, b))
	}
}

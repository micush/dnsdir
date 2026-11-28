package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func TestRealMACSettingInConfigAndCluster(t *testing.T) {
	g := core.DefaultGroup()
	g.GroupID, g.VIP4 = 1, "192.0.2.9/24"
	b, _ := json.Marshal(g)
	if strings.Contains(string(b), "real_macs") {
		t.Fatalf("the default is written to the file: %s", b)
	}
	g.RealMACs = true
	b, _ = json.Marshal(g)
	if !strings.Contains(string(b), `"real_macs":true`) {
		t.Fatalf("not written when on: %s", b)
	}
	// a change of it restarts the gateway; it is not a live setting
	a, c := core.DefaultGroup(), core.DefaultGroup()
	c.RealMACs = true
	if !core.RestartDiffers(&a, &c) || core.LiveDiffers(&a, &c) {
		t.Fatalf("restart %v live %v", core.RestartDiffers(&a, &c), core.LiveDiffers(&a, &c))
	}
	// shared by every node
	dc := core.NewDaemonConfig()
	dc.Groups = []core.GroupConfig{g}
	sc := SharedOf(dc)
	if !sc.Groups[0].RealMACs {
		t.Fatal("not in the shared settings")
	}
	var gc core.GroupConfig
	applySharedGroup(&gc, sc.Groups[0])
	if !gc.RealMACs {
		t.Fatal("not applied from the shared settings")
	}
	sc.Groups[0].RealMACs = false
	b, _ = json.Marshal(sc.Groups[0])
	if strings.Contains(string(b), "real_macs") {
		t.Fatal("the shared form carries the default (the hash of a cluster that never used it would change)")
	}
}

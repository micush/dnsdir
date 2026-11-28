package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

// The config file only has a "bgp" key once BGP was used, so a config that never
// touched it stays readable by older versions (they reject unknown keys).
func TestBGPKeyOmittedWhenUnused(t *testing.T) {
	b, _ := json.Marshal(core.NewDaemonConfig())
	if strings.Contains(string(b), `"bgp"`) {
		t.Fatalf("bgp key present by default: %s", b)
	}
	dc := core.NewDaemonConfig()
	dc.BGP = &core.BGPConfig{ASN: 1}
	if err := dc.Validate(); err != nil {
		t.Fatal(err)
	}
	b, _ = json.Marshal(dc)
	var back core.DaemonConfig
	if err := json.Unmarshal(b, &back); err != nil || back.BGP == nil || back.BGP.ASN != 1 {
		t.Fatalf("round trip: %v %+v", err, back.BGP)
	}
	// the shared (cluster) config never carries it
	if strings.Contains(string(bgpJSON(SharedOf(dc))), "bgp") {
		t.Fatal("BGP settings leak into the shared config")
	}
}

func bgpJSON(v any) []byte { b, _ := json.Marshal(v); return b }

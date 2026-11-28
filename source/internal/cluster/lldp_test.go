package cluster

import (
	"encoding/json"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

// The setting is shared, and absent while off, so a cluster that never used it keeps the hash older versions compute.
func TestLLDPSettingSharedAndOmittedWhenOff(t *testing.T) {
	b, _ := json.Marshal(SharedOf(core.NewDaemonConfig()))
	if strings.Contains(string(b), "lldp") {
		t.Fatalf("off is written: %s", b)
	}
	dc := core.NewDaemonConfig()
	dc.DNS.LLDP = true
	b, _ = json.Marshal(SharedOf(dc))
	if !strings.Contains(string(b), `"lldp":true`) {
		t.Fatalf("on is not shared: %s", b)
	}
}

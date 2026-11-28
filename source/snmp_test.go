package main

import (
	"testing"

	"dnsdir/internal/core"
)

func TestSNMPCommunitiesAreRedactedInSupportBundles(t *testing.T) {
	v, n := redactJSON(map[string]any{"ntp": map[string]any{"snmp_communities": []any{"public", "x"}, "snmp_contact": "noc"}, "snmp": map[string]any{"location": "lab"}})
	m := v.(map[string]any)["ntp"].(map[string]any)
	if m["snmp_communities"] != core.TshootRedacted || m["snmp_contact"] != "noc" || n != 1 {
		t.Fatalf("%v (%d)", m, n)
	}
}

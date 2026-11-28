package web

import (
	"encoding/json"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func TestRedactSecrets(t *testing.T) {
	dc := core.NewDaemonConfig()
	dc.DNS.RegisterKeyName = "k."
	dc.DNS.RegisterKey = "c2VjcmV0"
	out := redactSecrets(dc)
	b, _ := json.Marshal(out)
	if strings.Contains(string(b), "c2VjcmV0") || !strings.Contains(string(b), "(hidden)") || !strings.Contains(string(b), `"register_key_name":"k."`) {
		t.Fatalf("redacted: %s", b)
	}
	if dc.DNS.RegisterKey != "c2VjcmV0" {
		t.Fatal("the real config was changed")
	}
}

func TestRedactRoutingTakesSecretsOutOfTheApplyText(t *testing.T) {
	st := core.BGPStatus{Config: core.BGPConfig{ASN: 64512, Neighbors: []core.BGPNeighbor{{Peer: "192.0.2.1", RemoteAS: 64500, Password: "bgp-sekrit-1"}}},
		Applied: core.BGPApplied{OK: false, Detail: "reloading FRR failed: exit status 1  neighbor 192.0.2.1 password bgp-sekrit-1\n ip ospf message-digest-key 1 md5 ospfpw1"}}
	b, _ := json.Marshal(redactRouting(st))
	for _, s := range []string{"bgp-sekrit-1", "ospfpw1"} {
		if strings.Contains(string(b), s) {
			t.Errorf("%q is still in %s", s, b)
		}
	}
	if !strings.Contains(string(b), "reloading FRR failed") || !strings.Contains(string(b), `"peer":"192.0.2.1"`) {
		t.Errorf("the rest must stay: %s", b)
	}
	if st.Config.Neighbors[0].Password != "bgp-sekrit-1" {
		t.Error("the status itself must not be changed")
	}
}

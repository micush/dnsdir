package cluster

import (
	"strings"
	"testing"

	"dnsdir/internal/core"
)

// The history's one-line summary, which the log prints too, never holds a secret.
func TestSummaryHasNoSecrets(t *testing.T) {
	const s = "hunter2hunter2"
	was := map[string]any{"poll_s": 60.0}
	now := map[string]any{"poll_s": 30.0, "key": s, "ldap_bind_password": s, "sso_google_client_secret": s, "trap_communities": []any{s}, "min_password_length": 9.0,
		"url": "https://h.example/x?token=" + s, "alerts": map[string]any{"email": map[string]any{"password": s}, "url": "https://u:" + s + "@h/" + s},
		"rows": []any{map[string]any{"token": s}, map[string]any{"key": s}}}
	for _, l := range [][]string{changedFields(was, now), changedFields(now, was)} {
		x := strings.Join(l, "; ")
		if strings.Contains(x, s[:4]) || !strings.Contains(x, "poll_s 60 → 30") && !strings.Contains(x, "poll_s 30 → 60") {
			t.Error(x)
		}
		for _, w := range []string{"key changed", "ldap_bind_password changed", "trap_communities changed", "min_password_length", "https://h.example"} {
			if !strings.Contains(x, w) {
				t.Errorf("%q is not in %s", w, x)
			}
		}
	}
	// a whole configuration
	var a, b core.DaemonConfig
	b.Web.LDAPBindPassword = s
	if x := summarizeSections(ConfigSections(&a, &b)); strings.Contains(x, s[:4]) || !strings.Contains(x, "ldap_bind_password changed") {
		t.Error(x)
	}
}

package main

import (
	"context"
	"strings"
	"time"

	"dnsdir/internal/core"
)

// registerServerName sends the update and says how it went: a sentence, and the reason alone when it failed.
func (m *Mgmt) registerServerName(r *core.ServerRegistration, actor string) (msg, failure string) {
	if m.regNameFn == nil {
		return "DNS was not updated: registration is not available on this node", "not available"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	lines, err := m.regNameFn(ctx, r.Fqdn, r.Old, r.Addr)
	core.Warnf("canvas: %q registered %s as %s in DNS: %s", actor, r.Addr, r.Fqdn, strings.Join(lines, "; "))
	if err != nil {
		f := strings.Join(lines, "; ")
		if f == "" {
			f = err.Error()
		}
		return "DNS was not updated for " + r.Fqdn + ": " + f, f
	}
	return "registered " + r.Fqdn + " in DNS", ""
}

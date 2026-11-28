package main

import (
	"strings"
	"testing"

	"dnsdir/internal/core"
)

// --canvas-set server|fallback ... --cert check|none|NAME, and the setting is gone with the server.
func TestCanvasCertEdits(t *testing.T) {
	dc := core.NewDaemonConfig()
	dc.Groups[0].DNS = nil
	gid := dc.Groups[0].GroupID
	do := func(e core.CanvasEdit) string {
		t.Helper()
		e.Group = gid
		msg, err := applyCanvasEdit(dc, e)
		if err != nil {
			t.Fatalf("%+v: %v", e, err)
		}
		if err := dc.Validate(); err != nil {
			t.Fatalf("%+v: %v", e, err)
		}
		return msg
	}
	do(core.CanvasEdit{Action: "add", Kind: "server", Server: "tls://86.54.11.1", Name: "example.com", Cert: "protective.joindns4.eu"})
	d := dc.Groups[0].DNS
	if d.ServerTLS["tls://86.54.11.1:853"].Name != "protective.joindns4.eu" {
		t.Fatalf("add: %v", d.ServerTLS)
	}
	if msg := do(core.CanvasEdit{Action: "set", Kind: "server", Server: "tls://86.54.11.1", Cert: "none"}); !strings.Contains(msg, "NOT checked") || !d.ServerTLS["tls://86.54.11.1:853"].Insecure {
		t.Fatalf("set none: %s %v", msg, d.ServerTLS)
	}
	do(core.CanvasEdit{Action: "set", Kind: "server", Server: "tls://86.54.11.1", Cert: "check"})
	if d.ServerTLS != nil {
		t.Fatalf("set check: %v", d.ServerTLS)
	}
	do(core.CanvasEdit{Action: "add", Kind: "fallback", Server: "tls://9.9.9.9"})
	do(core.CanvasEdit{Action: "set", Kind: "fallback", Server: "tls://9.9.9.9", Cert: "none"})
	if !d.ServerTLS["tls://9.9.9.9:853"].Insecure {
		t.Fatalf("fallback: %v", d.ServerTLS)
	}
	do(core.CanvasEdit{Action: "del", Kind: "fallback", Server: "tls://9.9.9.9"})
	if d.ServerTLS != nil {
		t.Fatalf("deleted with its server: %v", d.ServerTLS)
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "server", Group: gid, Server: "8.8.8.8", Cert: "none"}); err == nil {
		t.Fatal("a plain server got a certificate setting")
	}
}

package main

import (
	"context"
	"errors"
	"net/netip"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func TestPlanServerRegistration(t *testing.T) {
	dc := &core.DaemonConfig{}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "add", Kind: "gateway", VIP: "10.0.0.1/24", Interface: "eth0"}); err != nil {
		t.Fatal(err)
	}
	add := core.CanvasEdit{Action: "add", Kind: "server", Group: 1, Server: "5.5.5.5", Name: "google.com", Label: "dns-a.corp.example"}
	if _, err := applyCanvasEdit(dc, add); err != nil {
		t.Fatal(err)
	}
	set := core.CanvasEdit{Action: "set", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "DNS-B.Corp.Example"}
	r := core.PlanServerRegistration(dc, set)
	if r == nil || r.Fqdn != "dns-b.corp.example" || r.Old != "dns-a.corp.example" || r.Addr != netip.MustParseAddr("5.5.5.5") {
		t.Fatalf("a full name is registered and the old full name removed: %+v", r)
	}
	// adding a server sends nothing, whatever its name
	if r := core.PlanServerRegistration(dc, add); r != nil {
		t.Fatalf("adding a server registers nothing: %+v", r)
	}
	// the same name again: nothing old to remove
	set.Label = "dns-a.corp.example"
	if r := core.PlanServerRegistration(dc, set); r == nil || r.Old != "" {
		t.Fatalf("%+v", r)
	}
	// a short name is only a label; an old short name has no record to remove
	if r := core.PlanServerRegistration(dc, core.CanvasEdit{Action: "set", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "dns-a"}); r != nil {
		t.Fatalf("a short name registers nothing: %+v", r)
	}
	if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "set", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "dns-a"}); err != nil {
		t.Fatal(err)
	}
	if r := core.PlanServerRegistration(dc, core.CanvasEdit{Action: "set", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "dns-c.corp.example"}); r == nil || r.Old != "" {
		t.Fatalf("%+v", r)
	}
	for _, e := range []core.CanvasEdit{
		{Action: "set", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "-"},
		{Action: "set", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "Google DNS v2.0"}, // not a host name
		{Action: "set", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "a..b"},
		{Action: "set", Kind: "server", Group: 1, Server: "dns.example.com", Label: "x.corp.example"}, // no address of its own
		{Action: "del", Kind: "server", Group: 1, Server: "5.5.5.5", Label: "x.corp.example"},
		{Action: "set", Kind: "gateway", Group: 1, Label: "x.corp.example"},
	} {
		if r := core.PlanServerRegistration(dc, e); r != nil {
			t.Errorf("%+v registers %+v", e, r)
		}
	}
}

func TestRegisterServerName(t *testing.T) {
	var got regCall
	m := &Mgmt{regNameFn: func(_ context.Context, name, old string, a netip.Addr) ([]string, error) {
		got = regCall{name, old, a.String()}
		return []string{"A ok"}, nil
	}}
	msg, bad := m.registerServerName(&core.ServerRegistration{Fqdn: "dns-b.corp.example", Old: "dns-a.corp.example", Addr: netip.MustParseAddr("8.8.8.8")}, "t")
	if bad != "" || !strings.Contains(msg, "registered dns-b.corp.example") || got != (regCall{"dns-b.corp.example", "dns-a.corp.example", "8.8.8.8"}) {
		t.Fatalf("%q %q %+v", msg, bad, got)
	}
	m.regNameFn = func(context.Context, string, string, netip.Addr) ([]string, error) {
		return []string{"A of x: no zone found"}, errors.New("no zone found")
	}
	if msg, bad := m.registerServerName(&core.ServerRegistration{Fqdn: "x.corp.example", Addr: netip.MustParseAddr("8.8.8.8")}, "t"); bad == "" || !strings.Contains(msg, "DNS was not updated") {
		t.Fatalf("%q %q", msg, bad)
	}
}

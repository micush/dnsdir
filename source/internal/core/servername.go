package core

import (
	"net"
	"net/netip"
	"strings"
)

// A DNS server's name (the Name on its form, --label) that is a full host name (it has a dot, such as dns-a.example.com) is
// also registered in DNS when an existing server is renamed (not when one is added): it gets the server's address (A or AAAA, and the PTR record), with the same RFC 2136 update a client
// name gets, and the record of the server's previous name is removed when that was a full name too.  A short name is only a
// label, as before; clearing a name leaves DNS alone, like Remove name for a client.

type ServerRegistration struct {
	Fqdn, Old string     `json:"-"`
	Addr      netip.Addr `json:"-"`
}

// serverIP is the address of a server written as 8.8.8.8, 8.8.8.8:53, [2001:db8::1]:53 or 2001:db8::1; a host name or a
// tls:// or https:// server has no address of its own to register.
func serverIP(s string) (netip.Addr, bool) {
	s = strings.TrimSpace(s)
	if a, err := netip.ParseAddr(s); err == nil {
		return a, true
	}
	if h, _, err := net.SplitHostPort(s); err == nil {
		if a, err := netip.ParseAddr(h); err == nil {
			return a, true
		}
	}
	return netip.Addr{}, false
}

// fullName is a name worth registering: lowercased, with a dot, and a valid host name.
func fullName(s string) (string, bool) {
	s = strings.ToLower(strings.TrimSpace(s))
	if !strings.Contains(s, ".") {
		return "", false
	}
	n, err := CleanHostname(s)
	return n, err == nil
}

// planServerRegistration says what a canvas edit registers in DNS: nil unless it names (renames) a server that already
// exists and has an IP address, with a full host name.  Adding a server sends nothing.
func PlanServerRegistration(dc *DaemonConfig, e CanvasEdit) *ServerRegistration {
	if e.Kind != "server" || e.Action != "set" {
		return nil
	}
	fqdn, ok := fullName(e.Label)
	if !ok {
		return nil
	}
	addr, err := NormalizeServer(e.Server)
	if err != nil {
		return nil
	}
	ip, ok := serverIP(addr)
	if !ok {
		return nil
	}
	r := &ServerRegistration{Fqdn: fqdn, Addr: ip}
	if g, err := FindGroup(dc, e.Group); err == nil {
		pool := &dc.DNS
		if g.DNS != nil {
			pool = g.DNS
		}
		if prev, ok := fullName(pool.ServerNames[addr]); ok && prev != fqdn {
			r.Old = prev
		}
	}
	return r
}

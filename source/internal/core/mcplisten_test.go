package core

import (
	"io"
	"net"
	"net/netip"
	"testing"
	"time"
)

func TestMCPPortValidation(t *testing.T) {
	for _, c := range []struct {
		port, doh int
		listen    string
		bad       bool
	}{{0, 0, ":443", false}, {8443, 0, ":12380", false}, {8443, 8443, ":12380", false}, {-1, 0, ":12380", true},
		{70000, 0, ":12380", true}, {12380, 0, ":12380", true}, {53, 0, ":12380", true}} {
		dc := NewDaemonConfig()
		dc.DNS.MCPPort, dc.DNS.DoHPort, dc.Web.Listen = c.port, c.doh, c.listen
		if err := dc.Validate(); (err != nil) != c.bad {
			t.Errorf("mcp_port %d doh_port %d web.listen %s: %v", c.port, c.doh, c.listen, err)
		}
	}
}

// The GUI refuses a connection that arrived on a gateway address.
func TestNoGatewayListener(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	nl := NoGatewayListener{Listener: ln, Blocked: func(a netip.Addr) bool { return a == netip.MustParseAddr("127.0.0.1") }}
	done := make(chan error, 1)
	go func() { _, err := nl.Accept(); done <- err }()
	c, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := c.Read(make([]byte, 1)); err != io.EOF {
		t.Fatalf("a blocked connection should be closed: %v", err)
	}
	ln.Close()
	<-done
}

func TestGUIBlocked(t *testing.T) {
	dc := NewDaemonConfig()
	a := NewGatewayGroup()
	a.VIP4, a.VIP6, a.MoreVIP4, a.ExtraVIPs, a.Paused = "10.0.0.100/24", "2001:db8::100/64", []string{"10.0.0.101/24"}, []string{"10.9.9.9"}, true
	dc.Groups = []GroupConfig{a}
	for s, want := range map[string]bool{"10.0.0.100": true, "2001:db8::100": true, "10.0.0.101": true, "10.9.9.9": true,
		"::ffff:10.9.9.9": true, "10.0.0.11": false, "127.0.0.1": false} {
		if got := GuiBlocked(dc, netip.MustParseAddr(s)); got != want {
			t.Errorf("%s: blocked %v, want %v", s, got, want)
		}
	}
	if GuiBlocked(nil, netip.MustParseAddr("10.0.0.100")) {
		t.Error("no configuration blocks nothing")
	}
}

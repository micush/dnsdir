package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

// The GUI on a gateway address is for web.gateway_gui_acl only: nobody while it is empty, and a change counts at once.
func TestGatewayGUIAccessList(t *testing.T) {
	port := mcpFreePort(t)
	_, ws, _ := newMCPListenNode(t, func(dc *core.DaemonConfig) { dc.DNS.MCPPort = port })
	base := "https://" + net.JoinHostPort("127.0.0.2", strconv.Itoa(port))
	get := func(p string) (int, string) {
		req, _ := http.NewRequest("GET", base+p, nil)
		req.Header.Set("X-Forwarded-For", "10.9.9.9") // what a caller says of itself does not count
		res, err := mcpTLSClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
	set := func(acl ...string) {
		p := core.DefaultWeb()
		p.GatewayGUIACL = acl
		if err := p.Validate(); err != nil {
			t.Fatal(err)
		}
		ws.Policy.Store(&p)
	}
	_, plain := get("/no/such/page")
	for _, acl := range [][]string{nil, {"10.0.0.0/8", "192.0.2.1"}} {
		set(acl...)
		for _, p := range []string{"/", "/app/core.js", "/api/session", "/metrics", "/dns-query"} {
			if c, b := get(p); c != 404 || b != plain {
				t.Fatalf("list %v: %s: %d %q", acl, p, c, b)
			}
		}
	}
	for _, acl := range []string{"127.0.0.1", "127.0.0.0/8"} {
		set("192.0.2.1", acl)
		if c, b := get("/"); c != 200 || !strings.Contains(b, "<html") {
			t.Fatalf("list %s: / %d", acl, c)
		}
		if c, _ := get("/api/session"); c != 401 {
			t.Fatalf("list %s: the API without a sign-in: %d", acl, c)
		}
	}
	set() // taken off: gone with the next request, on the same connection
	if c, _ := get("/"); c != 404 {
		t.Fatalf("off the list: %d", c)
	}
}

// On the port of DNS over HTTPS: a DNS query is a DNS query whoever asks, the rest is the GUI for the list.
func TestGatewayGUIOnTheDoHListener(t *testing.T) {
	port := mcpFreePort(t)
	_, ws, gw := newMCPListenNode(t, func(dc *core.DaemonConfig) { dc.DNS.MCPPort, dc.DNS.DoHPort = port, port })
	f := &core.DNSFrontend{}
	get := func(p, from string) int {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest("GET", p, nil)
		req.RemoteAddr = net.JoinHostPort(from, "5000")
		f.ServeDoH(rec, req)
		return rec.Code
	}
	p := core.DefaultWeb()
	p.GatewayGUIACL = []string{"127.0.0.1", "2001:db8::/32"}
	ws.Policy.Store(&p)
	for _, c := range []struct {
		path, from string
		want       int
	}{
		{"/", "127.0.0.1", 200}, {"/", "::ffff:127.0.0.1", 200}, {"/", "2001:db8::5", 200}, {"/", "10.0.0.1", 404}, {"/api/session", "10.0.0.1", 404},
		{"/dns-query", "127.0.0.1", 400}, {"/dns-query", "10.0.0.1", 400}, // (no question in it)
	} {
		if got := get(c.path, c.from); got != c.want {
			t.Errorf("%s from %s: %d, want %d", c.path, c.from, got, c.want)
		}
	}
	gw.Stop()
	if got := get("/", "127.0.0.1"); got != 404 {
		t.Fatalf("not shared any more: %d", got)
	}
}

func TestGatewayGUIListIsShared(t *testing.T) {
	dc := core.NewDaemonConfig()
	if cluster.SharedOf(dc).WebAuth != nil {
		t.Fatal("an empty list is in the shared document")
	}
	dc.Web.GatewayGUIACL = []string{" 10.1.0.7/24 ", "Admin.Example.com.", "10.1.0.0/24"}
	if err := dc.Web.Validate(); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(dc.Web.GatewayGUIACL, ","); got != "10.1.0.0/24,admin.example.com" {
		t.Fatalf("written as %s", got)
	}
	if a := cluster.SharedOf(dc).WebAuth; a == nil || len(a.GatewayGUIACL) != 2 {
		t.Fatalf("not shared: %+v", a)
	}
	bad := core.DefaultWeb()
	bad.GatewayGUIACL = []string{"10.1.0.0/99"}
	if bad.Validate() == nil {
		t.Fatal("a bad entry was accepted")
	}
}

// A listener that is let go of frees its port at once and still finishes the answer it is writing.
func TestStopServingFinishesAnswers(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	in := make(chan struct{})
	srv := &http.Server{Handler: http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) {
		close(in)
		time.Sleep(300 * time.Millisecond)
		io.WriteString(rw, "saved")
	})}
	done := make(chan struct{})
	go func() { srv.Serve(ln); close(done) }()
	got := make(chan string, 1)
	go func() {
		res, err := http.Get("http://" + ln.Addr().String())
		if err != nil {
			got <- err.Error()
			return
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		got <- string(b)
	}()
	<-in
	core.StopServing(srv)
	<-done
	l2, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", ln.Addr().String())
	if err != nil {
		t.Fatalf("the port is not free: %v", err)
	}
	l2.Close()
	if s := <-got; s != "saved" {
		t.Fatalf("answer: %s", s)
	}
}

package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"dnsdir/internal/core"
	"dnsdir/internal/mcp"
	"dnsdir/internal/web"
)

func mcpFreePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

// a node with one gateway on 127.0.0.2 and an anycast address 127.0.0.3, whose web server and /mcp listeners are made
func newMCPListenNode(t *testing.T, mutate func(*core.DaemonConfig)) (*core.Supervisor, *web.WebServer, *mcp.McpGateways) {
	t.Helper()
	dir := t.TempDir()
	dc := core.NewDaemonConfig()
	dc.Cluster.Enabled = false
	mg, err := NewMgmt(filepath.Join(dir, "dnsdir.conf"), filepath.Join(dir, "state"), dc)
	if err != nil {
		t.Fatal(err)
	}
	sup := core.NewSupervisor(context.Background(), core.NewDaemonConfig())
	run := core.NewDaemonConfig()
	g := core.NewGatewayGroup()
	g.VIP4, g.ExtraVIPs = "127.0.0.2/8", []string{"127.0.0.3"}
	run.Groups = []core.GroupConfig{g}
	run.DNS.MCPACL = []string{"127.0.0.1"}
	run.Web.Listen = "127.0.0.1:1"
	mutate(run)
	sup.Mu.Lock()
	sup.Dc = run
	sup.Mu.Unlock()
	st := NewStatusServer("", sup)
	st.mg = mg
	ws := web.NewWebServer(mg, st, &fakeAuth{})
	mcp.NewMCPEndpoint(ws)
	gw := mcp.NewMCPGateways(ws)
	gw.Start()
	t.Cleanup(gw.Stop)
	return sup, ws, gw
}

var mcpTLSClient = &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}}

func TestMCPListensOnGatewayAddresses(t *testing.T) {
	port := mcpFreePort(t)
	newMCPListenNode(t, func(dc *core.DaemonConfig) { dc.DNS.MCPPort = port })
	st := core.GetMCPListenState()
	if st.Port != port || strings.Join(st.Listening, ",") != "127.0.0.2,127.0.0.3" || len(st.Failed) != 0 || st.SharedDoH {
		t.Fatalf("state %+v: want the VIP and the anycast address", st)
	}
	for _, a := range []string{"127.0.0.2", "127.0.0.3"} {
		base := "https://" + net.JoinHostPort(a, strconv.Itoa(port))
		res, err := mcpTLSClient.Post(base+"/mcp", "application/json", bytes.NewReader([]byte(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`)))
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != 200 || !strings.Contains(string(b), `"serverInfo"`) {
			t.Fatalf("%s/mcp: %d %s", base, res.StatusCode, b)
		}
		for _, p := range []string{"/", "/api/session", "/app/core.js", "/metrics", "/dns-query"} { // nothing but /mcp
			res, err := mcpTLSClient.Get(base + p)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			if res.StatusCode != 404 {
				t.Fatalf("%s%s: %d, want 404", base, p, res.StatusCode)
			}
		}
	}
}

func TestMCPListenerFollowsPause(t *testing.T) {
	port := mcpFreePort(t)
	sup, _, _ := newMCPListenNode(t, func(dc *core.DaemonConfig) { dc.DNS.MCPPort = port })
	nu := *sup.Config()
	nu.Groups = append([]core.GroupConfig(nil), nu.Groups...)
	nu.Groups[0].Paused = true
	sup.Mu.Lock()
	sup.Dc = &nu
	sup.Mu.Unlock()
	time.Sleep(4 * time.Second) // one round
	if st := core.GetMCPListenState(); len(st.Listening) != 0 {
		t.Fatalf("a gateway paused here still has listeners: %+v", st)
	}
}

func TestMCPListenerSamePortAsGUI(t *testing.T) {
	port := mcpFreePort(t)
	newMCPListenNode(t, func(dc *core.DaemonConfig) { dc.DNS.MCPPort = port; dc.Web.Listen = "127.0.0.1:" + strconv.Itoa(port) })
	st := core.GetMCPListenState()
	if len(st.Listening) != 0 || !strings.Contains(st.Failed["all"], "web GUI uses port") {
		t.Fatalf("state %+v: want one failure naming the GUI's port", st)
	}
}

// mcp_port = doh_port: no listener of its own; the DoH listeners answer /mcp beside /dns-query.
func TestMCPSharesTheDoHListener(t *testing.T) {
	port := mcpFreePort(t)
	_, _, gw := newMCPListenNode(t, func(dc *core.DaemonConfig) { dc.DNS.MCPPort, dc.DNS.DoHPort = port, port })
	st := core.GetMCPListenState()
	if !st.SharedDoH || strings.Join(st.Listening, ",") != "127.0.0.2,127.0.0.3" || len(st.Failed) != 0 {
		t.Fatalf("state %+v: want shared with DoH", st)
	}
	gw.Mu.Lock()
	own := len(gw.Ls)
	gw.Mu.Unlock()
	if own != 0 {
		t.Fatalf("%d listeners of its own while sharing the DoH port", own)
	}
	if c, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.2", strconv.Itoa(port)), time.Second); err == nil {
		c.Close()
		t.Fatal("something of /mcp's own listens on the DoH port")
	}
	f := &core.DNSFrontend{}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`))
	req.RemoteAddr = "127.0.0.1:5000"
	req.Header.Set("Content-Type", "application/json")
	f.ServeDoH(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"serverInfo"`) {
		t.Fatalf("/mcp on the DoH listener: %d %s", rec.Code, rec.Body.String())
	}
	gw.Stop()
	rec = httptest.NewRecorder()
	f.ServeDoH(rec, httptest.NewRequest("POST", "/mcp", strings.NewReader("{}")))
	if rec.Code != 404 {
		t.Fatalf("/mcp on DoH once not shared: %d, want 404", rec.Code)
	}
}

// A real GUI on a bare port answers on 127.0.0.1 and refuses the gateway address 127.0.0.2.
func TestGUIRefusesGatewayAddress(t *testing.T) {
	if !core.PamAvailable {
		t.Skip("the GUI needs PAM (cgo)")
	}
	_, ws, _ := newMCPListenNode(t, func(dc *core.DaemonConfig) {})
	port := mcpFreePort(t)
	wc := core.NewDaemonConfig().Web
	wc.Listen = ":" + strconv.Itoa(port)
	ws.Apply(wc)
	t.Cleanup(ws.Stop)
	var err error
	var res *http.Response
	for i := 0; i < 50; i++ {
		if res, err = mcpTLSClient.Get("https://" + net.JoinHostPort("127.0.0.1", strconv.Itoa(port)) + "/"); err == nil {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("the node's own address: %v", err)
	}
	res.Body.Close()
	if _, err := mcpTLSClient.Get("https://" + net.JoinHostPort("127.0.0.2", strconv.Itoa(port)) + "/"); err == nil {
		t.Fatal("the GUI answered on a gateway address")
	}
}

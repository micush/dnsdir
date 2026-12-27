package core

import (
	"context"
	"net"
	"net/http"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"
)

// The MCP endpoint on the gateways' addresses.  Besides /mcp on the web GUI port (mcp.go), every node answers /mcp on
// every address a gateway carries (the VIPs, the further addresses and the anycast addresses), on dns.mcp_port (443 by
// default).  A client that uses a gateway address keeps working when one node is down.  The same access list and keys
// apply (dns.mcp_acl, dns.mcp_keys).
//
// Normally each address has a listener of its own that serves /mcp and nothing else, bound with IP_FREEBIND, so it exists
// before the address does (an address that moves to this node with the election, or an anycast address put on lo).  The
// set follows the configuration every few seconds; a gateway that is paused here or everywhere, or that this node does not
// serve, has none.
//
// When dns.mcp_port is the DNS-over-HTTPS port (dns.doh_port), there is one listener per address for both: the DoH
// listener of the DNS frontend answers /mcp as well as /dns-query (mcpOnDoH, dnsfront.go).  /mcp is then there exactly
// while DNS over HTTPS is.
//
// The same listeners serve the web GUI to the callers of web.gateway_gui_acl, and to nobody while that is empty
// (web.GatewayGUI; guiOnDoH when the port is DNS over HTTPS's).  The GUI's own listener closes a connection that arrived on a
// gateway address before TLS (noGatewayListener, guiBlocked): its port answers on the node's own addresses only.  That holds
// for every gateway in the configuration, paused or not served here included.
//
// DNS never depends on the MCP listeners: one that cannot be bound is logged and shown on Configure ▸ Settings ▸
// Monitoring ▸ MCP, and the node keeps its VIPs and keeps announcing its anycast addresses.

const DefaultMCPPort = 443

// mcpPort is the port of /mcp on the gateway addresses.
func (d DNSConfig) McpPort() int {
	if d.MCPPort == 0 {
		return DefaultMCPPort
	}
	return d.MCPPort
}

// guiBlocked says whether a is an address the web GUI must not answer on: an address of any gateway of dc (paused and not
// served here included).
func GuiBlocked(dc *DaemonConfig, a netip.Addr) bool {
	if dc == nil {
		return false
	}
	return gatewayAddrs(dc)[a.Unmap()]
}

// noGatewayListener hands the GUI's own port no connection that came in on a gateway address: it is closed at once.
type NoGatewayListener struct {
	net.Listener
	Blocked func(netip.Addr) bool `json:"-"`
}

func (l NoGatewayListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		if ta, ok := c.LocalAddr().(*net.TCPAddr); ok {
			if a, ok := netip.AddrFromSlice(ta.IP); ok && l.Blocked(a.Unmap()) {
				c.Close()
				continue
			}
		}
		return c, nil
	}
}

// ── state, for GET /api/mcp/listeners ────────────────────────────────────────

// mcpListenState is what /mcp on the gateway addresses is doing on this node.
type McpListenState struct {
	Port      int               `json:"port"`
	Listening []string          `json:"listening"`            // addresses, sorted
	SharedDoH bool              `json:"shared_doh,omitempty"` // served by the DNS-over-HTTPS listeners (mcp_port = doh_port)
	Failed    map[string]string `json:"failed,omitempty"`     // address (or "all") → why it is not served
}

var McpListen struct {
	Mu sync.Mutex     `json:"-"`
	St McpListenState `json:"-"`
}

func GetMCPListenState() McpListenState {
	McpListen.Mu.Lock()
	defer McpListen.Mu.Unlock()
	st := McpListen.St
	st.Listening = append([]string{}, st.Listening...)
	if len(st.Failed) > 0 {
		f := make(map[string]string, len(st.Failed))
		for k, v := range st.Failed {
			f[k] = v
		}
		st.Failed = f
	}
	return st
}

// ── sharing the DNS-over-HTTPS listener ──────────────────────────────────────

// mcpOnDoH answers /mcp on the DoH listeners while dns.mcp_port is dns.doh_port (nil otherwise).
var McpOnDoH atomic.Pointer[http.HandlerFunc]

// GuiOnDoH answers every path but /mcp and /dns-query on the DoH listeners meanwhile: the GUI, for those who may have it there.
var GuiOnDoH atomic.Pointer[http.HandlerFunc]

// serveOnDoH answers /mcp or the GUI on a DoH listener: that server's deadlines are a DNS query's, so they are moved to those
// of the MCP listener, which are the GUI's too, first.
func serveOnDoH(h http.HandlerFunc, rw http.ResponseWriter, r *http.Request) {
	rc := http.NewResponseController(rw)
	_ = rc.SetReadDeadline(time.Now().Add(60 * time.Second))
	_ = rc.SetWriteDeadline(time.Now().Add(90 * time.Second))
	h(rw, r)
}

// mcpBeforeReload is run by Supervisor.Reload with the new configuration before the DNS frontends are started again, so
// a port /mcp gives up (to DNS over HTTPS) is free by the time DoH binds it.
var McpBeforeReload atomic.Pointer[func(*DaemonConfig)]

// StopServing lets go of a server's listening sockets, and gives the answers it is still writing a moment to finish: a setting
// saved through an address may restart the very listener the page came by.  It returns at once: the port
// is free when Serve has returned.
func StopServing(srv *http.Server) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), stopServingFor)
		defer cancel()
		if srv.Shutdown(ctx) != nil {
			srv.Close()
		}
	}()
}

const stopServingFor = 10 * time.Second

package mcp

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"sync"
	"syscall"
	"time"

	"dnsdir/internal/core"
	"dnsdir/internal/web"
)

// mcpGatewayAddrs is every address the gateways of dc carry, as plain addresses.  serving limits it to the gateways this
// node serves now (not paused here or everywhere, not excluded).  (gatewayAddrs, locallisten.go, is all of them as a set.)
func mcpGatewayAddrs(dc *core.DaemonConfig, serving bool) []netip.Addr {
	if dc == nil {
		return nil
	}
	seen := map[netip.Addr]bool{}
	var out []netip.Addr
	add := func(s string) {
		if s == "" {
			return
		}
		if p, err := netip.ParsePrefix(s); err == nil {
			s = p.Addr().String()
		}
		a, err := netip.ParseAddr(s)
		if err != nil {
			return
		}
		a = a.Unmap()
		if !seen[a] {
			seen[a] = true
			out = append(out, a)
		}
	}
	self := core.LocalNodeID()
	for i := range dc.Groups {
		g := &dc.Groups[i]
		if serving {
			if g.Paused || g.PausedAll || g.ExcludedHere {
				continue
			}
			out2 := false
			for _, id := range g.ExcludedNodes {
				if id == self {
					out2 = true
				}
			}
			if out2 {
				continue
			}
		}
		add(g.VIP4)
		add(g.VIP6)
		for _, a := range g.MoreVIP4 {
			add(a)
		}
		for _, a := range g.MoreVIP6 {
			add(a)
		}
		for _, a := range g.ExtraVIPs {
			add(a)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Less(out[j]) })
	return out
}

func setMCPListenState(st core.McpListenState) {
	core.McpListen.Mu.Lock()
	core.McpListen.St = st
	core.McpListen.Mu.Unlock()
}

// ── the listeners ────────────────────────────────────────────────────────────

// IP_FREEBIND and IPV6_FREEBIND: ipFreebind and ipv6Freebind (dnsfront.go).

// failAll is the key of a failure that stops every listener (the certificate, or the GUI on the same port).
var failAll = netip.Addr{}

type gwListener struct {
	srv  *http.Server
	ln   net.Listener
	done chan struct{} // closed when it serves no more, so the port is free
}

// stop lets go of the port; answers still being written get a moment to finish.
func (l *gwListener) stop() {
	core.StopServing(l.srv)
	select {
	case <-l.done:
	case <-time.After(time.Second):
	}
}

// mcpGateways keeps one /mcp listener per gateway address.
type McpGateways struct {
	w      *web.WebServer
	Mu     sync.Mutex `json:"-"`
	port   int
	shared bool
	Ls     map[netip.Addr]*gwListener `json:"-"`
	failed map[netip.Addr]string      // an address that could not be bound, with the reason (logged once)
	cancel context.CancelFunc
}

func NewMCPGateways(w *web.WebServer) *McpGateways {
	return &McpGateways{w: w, Ls: map[netip.Addr]*gwListener{}, failed: map[netip.Addr]string{}}
}

// start opens the listeners and keeps them in step with the configuration until stop.
func (g *McpGateways) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	g.Mu.Lock()
	g.cancel = cancel
	g.Mu.Unlock()
	pre := func(nu *core.DaemonConfig) {
		// only a move to sharing the DoH port is done early: the other way round, DoH still holds the port until its
		// frontend restarts, and the next round (a few seconds) binds it
		if p := nu.DNS.McpPort(); nu.DNS.DoHPort != 0 && nu.DNS.DoHPort == p {
			g.reconcileWith(nu)
		}
	}
	core.McpBeforeReload.Store(&pre)
	g.reconcile()
	go func() {
		t := time.NewTicker(3 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				g.reconcile()
			}
		}
	}()
}

func (g *McpGateways) Stop() {
	core.McpBeforeReload.Store(nil)
	g.Mu.Lock()
	if g.cancel != nil {
		g.cancel()
		g.cancel = nil
	}
	g.closeAllLocked()
	g.failed = map[netip.Addr]string{}
	core.McpOnDoH.Store(nil)
	core.GuiOnDoH.Store(nil)
	g.shared = false
	g.publishLocked(nil)
	g.Mu.Unlock()
}

func (g *McpGateways) closeAllLocked() {
	for a, l := range g.Ls {
		l.stop()
		delete(g.Ls, a)
	}
}

func (g *McpGateways) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/mcp", g.w.ServeMCP)
	mux.HandleFunc("/", g.w.GatewayGUI()) // a 404 for whoever is not on web.gateway_gui_acl
	return mux
}

func mcpFreebind(network, address string, c syscall.RawConn) error {
	var serr error
	err := c.Control(func(fd uintptr) {
		if network == "tcp6" {
			serr = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_IPV6, core.Ipv6Freebind, 1)
		} else {
			serr = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_IP, core.IpFreebind, 1)
		}
	})
	if err != nil {
		return err
	}
	return serr
}

// failAllLocked stops every listener for one reason (logged once).
func (g *McpGateways) failAllLocked(why string) {
	if g.failed[failAll] != why {
		core.Errorf("mcp: not listening on the gateway addresses: %s (DNS is not affected)", why)
	}
	g.closeAllLocked()
	g.failed = map[netip.Addr]string{failAll: why}
	g.publishLocked(nil)
}

// reconcile makes the listeners match the running configuration.
func (g *McpGateways) reconcile() { g.reconcileWith(g.w.Status.Sup().Config()) }

// reconcileWith makes the listeners match dc.
func (g *McpGateways) reconcileWith(dc *core.DaemonConfig) {
	if dc == nil {
		return
	}
	port := dc.DNS.McpPort()
	shared := dc.DNS.DoHPort != 0 && dc.DNS.DoHPort == port
	want := mcpGatewayAddrs(dc, true)
	g.Mu.Lock()
	defer g.Mu.Unlock()
	if g.cancel == nil {
		return // stopped
	}
	if port != g.port || shared != g.shared {
		g.closeAllLocked()
		g.failed = map[netip.Addr]string{}
		g.port, g.shared = port, shared
		if shared {
			h := http.HandlerFunc(g.w.ServeMCP)
			core.McpOnDoH.Store(&h)
			gui := g.w.GatewayGUI()
			core.GuiOnDoH.Store(&gui)
			core.Infof("mcp: answering on the DNS-over-HTTPS listeners (port %d) of the gateway addresses", port)
		} else {
			core.McpOnDoH.Store(nil)
			core.GuiOnDoH.Store(nil)
		}
	}
	if shared {
		g.failed = map[netip.Addr]string{}
		g.publishLocked(want)
		return
	}
	// the GUI on the same port holds it on every address: say so once rather than one bind error per address
	if _, wp, err := net.SplitHostPort(dc.Web.Listen); err == nil && wp == strconv.Itoa(port) {
		g.failAllLocked("the web GUI uses port " + wp + " (web.listen); set dns.mcp_port to another port")
		return
	}
	if err := g.w.Certs.Ensure(); err != nil {
		g.failAllLocked("TLS certificate: " + err.Error())
		return
	}
	delete(g.failed, failAll)
	wanted := map[netip.Addr]bool{}
	for _, a := range want {
		wanted[a] = true
	}
	for a, l := range g.Ls {
		if !wanted[a] {
			l.stop()
			delete(g.Ls, a)
			core.Infof("mcp: stopped listening on %s", net.JoinHostPort(a.String(), strconv.Itoa(g.port)))
		}
	}
	for a := range g.failed {
		if !wanted[a] {
			delete(g.failed, a)
		}
	}
	for _, a := range want {
		if g.Ls[a] != nil {
			continue
		}
		l, err := g.listen(a)
		if err != nil {
			if g.failed[a] != err.Error() {
				core.Errorf("mcp: cannot listen on %s: %v (DNS is not affected)", net.JoinHostPort(a.String(), strconv.Itoa(g.port)), err)
			}
			g.failed[a] = err.Error()
			continue
		}
		delete(g.failed, a)
		g.Ls[a] = l
		core.Infof("mcp: listening on https://%s/mcp", net.JoinHostPort(a.String(), strconv.Itoa(g.port)))
	}
	g.publishLocked(nil)
}

// publishLocked records what the listeners are doing; sharedAddrs are the addresses served through DoH (shared mode).
func (g *McpGateways) publishLocked(sharedAddrs []netip.Addr) {
	st := core.McpListenState{Port: g.port, Listening: []string{}, SharedDoH: g.shared}
	if st.Port == 0 {
		st.Port = core.DefaultMCPPort
	}
	addrs := sharedAddrs
	if !g.shared {
		addrs = nil
		for a := range g.Ls {
			addrs = append(addrs, a)
		}
		sort.Slice(addrs, func(i, j int) bool { return addrs[i].Less(addrs[j]) })
	}
	for _, a := range addrs {
		st.Listening = append(st.Listening, a.String())
	}
	for a, why := range g.failed {
		if st.Failed == nil {
			st.Failed = map[string]string{}
		}
		k := "all"
		if a.IsValid() {
			k = a.String()
		}
		st.Failed[k] = why
	}
	setMCPListenState(st)
}

func (g *McpGateways) listen(a netip.Addr) (*gwListener, error) {
	network := "tcp4"
	if a.Is6() {
		network = "tcp6"
	}
	lc := net.ListenConfig{Control: mcpFreebind}
	ln, err := lc.Listen(context.Background(), network, net.JoinHostPort(a.String(), strconv.Itoa(g.port)))
	if err != nil {
		return nil, err
	}
	srv := &http.Server{
		Handler: g.handler(),
		TLSConfig: &tls.Config{
			GetCertificate: g.w.Certs.GetCertificate,
			MinVersion:     tls.VersionTLS12,
			NextProtos:     []string{"h2", "http/1.1"},
		},
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      90 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	done := make(chan struct{})
	go func() {
		err := srv.ServeTLS(ln, "", "")
		close(done)
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			core.Errorf("mcp: listener on %s stopped: %v", ln.Addr(), err)
			g.Mu.Lock()
			if g.Ls[a] != nil && g.Ls[a].srv == srv {
				delete(g.Ls, a) // the next round binds it again
				g.publishLocked(nil)
			}
			g.Mu.Unlock()
		}
	}()
	return &gwListener{srv: srv, ln: ln, done: done}, nil
}

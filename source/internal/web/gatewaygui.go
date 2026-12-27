package web

import (
	"net/http"
	"net/netip"

	"dnsdir/internal/core"
)

// GatewayGUI is the GUI on the gateways' addresses (the VIPs and the anycast addresses), beside /mcp and, when they share the
// port, DNS over HTTPS.  Every DNS client reaches those addresses, so only the callers of web.gateway_gui_acl have it: anyone
// else gets the 404 that any unknown path gets there, for the pages, the scripts, the sign-in and the API alike.  The list is
// looked at for every request, so taking an address off it ends its use at once, signed in or not.  The address is that of the
// connection, never a header's.  The sign-in holds on every node (sessshare.go), whichever one answers the address.
func (w *WebServer) GatewayGUI() http.HandlerFunc {
	gui := w.Handler()
	return func(rw http.ResponseWriter, r *http.Request) {
		if !w.gatewayGUIFor(r) {
			http.NotFound(rw, r)
			return
		}
		gui.ServeHTTP(rw, r)
	}
}

func (w *WebServer) gatewayGUIFor(r *http.Request) bool {
	pol := w.Policy.Load()
	if pol == nil || len(pol.GatewayGUIACL) == 0 {
		return false
	}
	a, err := netip.ParseAddr(core.ClientIP(r))
	return err == nil && w.guiFrom.Has(pol.GatewayGUIACL, a)
}

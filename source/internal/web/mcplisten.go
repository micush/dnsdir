package web

import (
	"net/http"
	"net/netip"

	"dnsdir/internal/core"
)

// isGatewayAddr says whether a is an address the GUI refuses.
func (w *WebServer) isGatewayAddr(a netip.Addr) bool {
	return core.GuiBlocked(w.Status.Sup().Config(), a)
}

// handleMCPListeners answers GET /api/mcp/listeners.
func (w *WebServer) handleMCPListeners(rw http.ResponseWriter, r *http.Request, s *Session) {
	core.WriteJSON(rw, http.StatusOK, map[string]any{"ok": true, "data": core.GetMCPListenState()})
}

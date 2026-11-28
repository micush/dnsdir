package cluster

import (
	"encoding/json"
	"net/http"

	"dnsdir/internal/core"
)

// handleCache answers a peer (never forwarded on).
func (c *Cluster) handleCache(rw http.ResponseWriter, r *http.Request, caller ClusterPeer, body []byte) {
	var a core.CacheAsk
	if json.Unmarshal(body, &a) != nil {
		core.JsonError(rw, http.StatusBadRequest, "bad request")
		return
	}
	core.WriteJSON(rw, http.StatusOK, c.Mg.CacheExport(a.Group))
}

// reachablePeers lists the cluster members that answered the last sync.
func (c *Cluster) ReachablePeers() []ClusterPeer {
	if !c.Enabled() {
		return nil
	}
	snap := c.Node.Snapshot()
	c.Mu.Lock()
	defer c.Mu.Unlock()
	var out []ClusterPeer
	for _, p := range snap.Peers {
		if pi := c.Info[p.Addr]; pi != nil && pi.Reachable {
			out = append(out, p)
		}
	}
	return out
}

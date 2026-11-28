package cluster

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"dnsdir/internal/core"
)

// handleHist answers a peer: this node's own buckets for a gateway, a server or a domain (never forwarded on, so nodes cannot ask each other in circles).
func (c *Cluster) handleHist(rw http.ResponseWriter, r *http.Request, caller ClusterPeer, body []byte) {
	var a core.HistAsk
	if json.Unmarshal(body, &a) != nil || a.Key == "" {
		core.JsonError(rw, http.StatusBadRequest, "bad request")
		return
	}
	raw, err := core.Srvhist.Raw(a.Key, time.Unix(a.From, 0), time.Unix(a.To, 0))
	if err != nil {
		core.JsonError(rw, http.StatusBadRequest, err.Error())
		return
	}
	core.WriteJSON(rw, http.StatusOK, raw)
}

// clusterStats is one gateway's history over [from, to] summed over this node and every peer that answers.
func (c *Cluster) ClusterStats(key string, from, to time.Time) (core.ServerStatsResult, error) {
	mine, err := core.Srvhist.Raw(key, from, to)
	if err != nil {
		return core.ServerStatsResult{}, err
	}
	snap := c.Node.Snapshot()
	var peers []ClusterPeer
	c.Mu.Lock()
	enabled := c.cfg.Enabled
	for _, p := range snap.Peers {
		if pi := c.Info[p.Addr]; pi != nil && pi.Reachable {
			peers = append(peers, p)
		}
	}
	c.Mu.Unlock()
	off := 0
	if enabled {
		off = len(snap.Peers) - len(peers)
	} else {
		peers = nil
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	gw := core.KindOf(key) == "gateway"
	nodes := 1 // a server's or a domain's history is counted only on the nodes that have one
	if !gw && !mine.Known {
		nodes = 0
	}
	ask := core.HistAsk{Key: key, From: mine.From, To: mine.To}
	for _, p := range peers {
		wg.Add(1)
		go func(p ClusterPeer) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			defer cancel()
			var raw core.SrvRaw
			err := c.Call(ctx, p, "POST", "/cluster/hist", ask, &raw, 5*time.Second)
			mu.Lock()
			defer mu.Unlock()
			if err != nil || !mine.Merge(raw) {
				off++ // an older version without this call, or no answer: shown as a node missing, not as an error
				return
			}
			if gw || raw.Known {
				nodes++
			}
		}(p)
	}
	wg.Wait()
	res := mine.Stats()
	res.Nodes, res.NodesOff = nodes, off
	return res, nil
}

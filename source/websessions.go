package main

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
	"dnsdir/internal/web"
)

// The web sign-ins of this node reach the other nodes (internal/web/sessshare.go): POST /cluster/websession on the cluster's
// signed channel.

const webSessionPath = "/cluster/websession"

func (m *Mgmt) sessionPeers() []cluster.ClusterPeer {
	if m.cl == nil || !m.cl.Enabled() {
		return nil
	}
	return m.cl.Node.Snapshot().Peers
}

// PushSession sends a session, or its end, to every other node.
func (m *Mgmt) PushSession(msg web.SessionMsg) {
	if ps := m.sessionPeers(); len(ps) > 0 {
		m.cl.Broadcast(ps, webSessionPath, msg)
	}
}

// FetchSession asks the other nodes at once for a session and takes the first that has it.
func (m *Mgmt) FetchSession(key string) *web.SessionRec {
	ps := m.sessionPeers()
	if len(ps) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	got := make(chan *web.SessionRec, len(ps))
	var wg sync.WaitGroup
	for _, p := range ps {
		wg.Add(1)
		go func(p cluster.ClusterPeer) {
			defer wg.Done()
			var out struct {
				Rec *web.SessionRec `json:"rec"`
			}
			if err := m.cl.Call(ctx, p, "POST", webSessionPath, web.SessionMsg{Op: "get", Key: key}, &out, 3*time.Second); err == nil && out.Rec != nil {
				got <- out.Rec
			}
		}(p)
	}
	go func() { wg.Wait(); close(got) }()
	for r := range got {
		return r
	}
	return nil
}

func (m *Mgmt) peerWebSession(rw http.ResponseWriter, _ *http.Request, _ cluster.ClusterPeer, body []byte) {
	ws := m.web.Load()
	if ws == nil {
		core.JsonError(rw, http.StatusServiceUnavailable, "the web interface is not running on this node")
		return
	}
	out, err := ws.PeerSession(body)
	if err != nil {
		core.JsonError(rw, http.StatusBadRequest, err.Error())
		return
	}
	b, _ := json.Marshal(out)
	rw.Header().Set("Content-Type", "application/json")
	rw.Write(b)
}

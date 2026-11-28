package main

import (
	"context"
	"errors"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

// blockPauseNode pauses (or resumes) the block lists on this node and empties its answer cache.
func (m *Mgmt) blockPauseNode(pause bool, d time.Duration, actor string) (*core.BlockPauseResult, error) {
	bm := core.TheBlocks.Load()
	if bm == nil {
		return nil, errors.New("block lists are not available on this node")
	}
	flush := func() int {
		if m.clearFn == nil {
			return 0
		}
		return m.clearFn()
	}
	r := &core.BlockPauseResult{}
	if pause {
		until := bm.Pause(d, func() {
			n := flush()
			core.Infof("block lists: pause over, blocking again (%d cached answers dropped)", n)
		})
		r.PausedUntil = until.Unix()
		r.Cleared = flush()
		core.Warnf("block lists: %q paused blocking on this node until %s (%d cached answers dropped)", actor, until.Format("15:04:05"), r.Cleared)
		return r, nil
	}
	if bm.Resume() {
		r.Cleared = flush()
		core.Warnf("block lists: %q resumed blocking on this node (%d cached answers dropped)", actor, r.Cleared)
	}
	return r, nil
}

// blockPauseCluster does blockPauseNode on every node: this one asks the others, which are asked on the node route.
func (m *Mgmt) blockPauseCluster(pause bool, sec int, actor string) (any, error) {
	d, err := core.BlockPauseSeconds(sec)
	if err != nil {
		return nil, err
	}
	body := `{"paused":false}`
	if pause {
		body = `{"paused":true,"seconds":` + core.Itoa(int(d/time.Second)) + `}`
	}
	parts, infos := cluster.ClusterGatherReq(context.Background(), m.cl, core.ProxyReq{User: actor, Method: "POST", Path: "/api/blocklists/pause-node", CT: "application/json", Body: []byte(body)}, cluster.ClusterStatsTimeout,
		func() (*core.BlockPauseResult, error) { return m.blockPauseNode(pause, d, actor) })
	if len(parts) == 0 {
		return nil, errors.New("no node answered")
	}
	out := map[string]any{"paused": pause, "nodes": infos}
	total := 0
	var until int64
	for _, p := range parts {
		if p.R != nil {
			total += p.R.Cleared
			if p.R.PausedUntil > until {
				until = p.R.PausedUntil
			}
		}
	}
	out["cleared"] = total
	if pause {
		out["paused_until"] = until
	}
	return out, nil
}

package cluster

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"dnsdir/internal/core"
)

const ClusterStatsTimeout = 12 * time.Second

// clusterPart is one node's answer.
type clusterPart[T any] struct {
	Name, Addr string
	R          *T
}

// clusterTarget is a node a cluster-wide request goes to.
type ClusterTarget struct {
	Name, Addr string
	Self       bool
	Err        string // why it cannot be asked (not reachable)
}

// clusterTargets lists the cluster's nodes, this node first as the cluster view has it, named by host name (or by
// address when two nodes share a name, as the Node menu does).  Not clustered: this node alone.
func ClusterTargets(cl *Cluster) []ClusterTarget { return ClusterTargetsSel(cl, nil) }

// clusterTargetsSel is clusterTargets with only the nodes keep accepts (nil: all).
func ClusterTargetsSel(cl *Cluster, keep func(core.PeerView) bool) []ClusterTarget {
	var peers []core.PeerView
	if cl != nil && cl.Enabled() {
		peers = cl.View().Peers
	}
	if len(peers) == 0 {
		return []ClusterTarget{{Name: "this node", Self: true}}
	}
	same := map[string]int{}
	for _, p := range peers {
		same[p.Hostname]++
	}
	var out []ClusterTarget
	for _, p := range peers {
		if keep != nil && !keep(p) {
			continue
		}
		t := ClusterTarget{Name: p.Hostname, Addr: p.Addr, Self: p.Self}
		if t.Name == "" || same[p.Hostname] > 1 {
			t.Name = p.Addr
		}
		if !p.Self && !p.Reachable {
			t.Err = "not reachable"
		}
		out = append(out, t)
	}
	return out
}

// clusterGather asks every reachable node for path (this one through local, the others through the relay) and decodes
// each answer into a T.  Nodes that could not answer are listed, with the reason, in the second result.
func clusterGather[T any](ctx context.Context, cl *Cluster, actor, path string, local func() *T) ([]clusterPart[T], []core.ClusterNodeInfo) {
	return ClusterGatherReq(ctx, cl, core.ProxyReq{User: actor, Method: "GET", Path: path}, ClusterStatsTimeout,
		func() (*T, error) { return local(), nil })
}

// clusterGatherReq is clusterGather for any request (a POST with a body, say) and a longer time allowed.  Every node,
// this one included, works at the same time, so a request that takes a while (a capture) takes that while for all of them.
func ClusterGatherReq[T any](ctx context.Context, cl *Cluster, req core.ProxyReq, timeout time.Duration, local func() (*T, error)) ([]clusterPart[T], []core.ClusterNodeInfo) {
	return ClusterGatherSel(ctx, cl, req, timeout, local, nil)
}

// clusterGatherSel is clusterGatherReq for the nodes keep accepts (nil: every node).  A cluster of one node is always asked.
func ClusterGatherSel[T any](ctx context.Context, cl *Cluster, req core.ProxyReq, timeout time.Duration, local func() (*T, error), keep func(core.PeerView) bool) ([]clusterPart[T], []core.ClusterNodeInfo) {
	var peers []core.PeerView
	if cl != nil && cl.Enabled() {
		peers = cl.View().Peers
	}
	// the host name, or the address when two nodes share a name (as the Node menu does)
	same := map[string]int{}
	for _, p := range peers {
		same[p.Hostname]++
	}
	label := func(p core.PeerView) string {
		if p.Hostname == "" || same[p.Hostname] > 1 {
			return p.Addr
		}
		return p.Hostname
	}
	type slot struct {
		part *clusterPart[T]
		info core.ClusterNodeInfo
		self bool
	}
	slots := make([]slot, 0, len(peers)+1)
	if len(peers) == 0 {
		slots = append(slots, slot{info: core.ClusterNodeInfo{Name: "this node"}, self: true})
	}
	for _, p := range peers {
		if keep != nil && !keep(p) {
			continue
		}
		sl := slot{info: core.ClusterNodeInfo{Name: label(p), Addr: p.Addr}, self: p.Self}
		if !p.Self && !p.Reachable {
			sl.info.Error = "not reachable"
		}
		slots = append(slots, sl)
	}
	var wg sync.WaitGroup
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for i := range slots {
		s := &slots[i]
		if s.info.Error != "" {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if s.self {
				r, err := local()
				if err != nil {
					s.info.Error = err.Error()
					return
				}
				s.part, s.info.OK = &clusterPart[T]{Name: s.info.Name, Addr: s.info.Addr, R: r}, true
				return
			}
			resp, err := cl.Relay(ctx, s.info.Addr, req)
			if err != nil {
				s.info.Error = err.Error()
				return
			}
			var env struct {
				OK    bool            `json:"ok"`
				Data  json.RawMessage `json:"data"`
				Error string          `json:"error"`
			}
			if json.Unmarshal(resp.Body, &env) != nil || resp.Status != 200 || !env.OK {
				s.info.Error = core.FirstNonEmpty(env.Error, fmt.Sprintf("answered %d", resp.Status))
				return
			}
			r := new(T)
			if err := json.Unmarshal(env.Data, r); err != nil {
				s.info.Error = "unreadable answer"
				return
			}
			s.part, s.info.OK = &clusterPart[T]{Name: s.info.Name, Addr: s.info.Addr, R: r}, true
		}()
	}
	wg.Wait()
	var parts []clusterPart[T]
	infos := make([]core.ClusterNodeInfo, 0, len(slots))
	for _, s := range slots {
		if s.part != nil {
			parts = append(parts, *s.part)
		}
		infos = append(infos, s.info)
	}
	return parts, infos
}

// gatewayNodes accepts the cluster nodes that serve a gateway: every node but the ones removed from it.
func GatewayNodes(g *core.GroupConfig) func(core.PeerView) bool {
	return func(p core.PeerView) bool { return p.NodeID == "" || !core.ContainsStr(g.ExcludedNodes, p.NodeID) }
}

// ── merging ──────────────────────────────────────────────────────────────────

// commonStep is the point spacing most of the answers use (the larger on a tie).  An answer with another spacing cannot be
// added point by point, so it is left out (and said to be).  Each node derives the spacing from the same range, so this
// only matters at a boundary between two spacings and when the clocks differ.
func commonStep(steps []int) int {
	count := map[int]int{}
	best := 0
	for _, s := range steps {
		count[s]++
		if count[s] > count[best] || count[s] == count[best] && s > best {
			best = s
		}
	}
	return best
}

// span of the points of answers sharing a step: the first point's time, and how many points cover them all.
func commonSpan(starts []int64, lens []int, step int) (start int64, n int) {
	if len(starts) == 0 {
		return 0, 0
	}
	start = starts[0]
	end := starts[0] + int64(lens[0]*step)
	for i := range starts {
		if starts[i] < start {
			start = starts[i]
		}
		if e := starts[i] + int64(lens[i]*step); e > end {
			end = e
		}
	}
	n = int((end - start) / int64(step))
	if n > core.QsMaxPoints {
		n = core.QsMaxPoints
	}
	return start, n
}

func markExcluded(infos []core.ClusterNodeInfo, name, why string) {
	for i := range infos {
		if infos[i].Name == name && infos[i].OK {
			infos[i].OK, infos[i].Error = false, why
			return
		}
	}
}

func addGuard(dst *core.MemGuardInfo, g core.MemGuardInfo) {
	dst.Trims += g.Trims
	if g.Limit > dst.Limit {
		dst.Limit = g.Limit
	}
	if g.Last > dst.Last {
		dst.Last, dst.LastNote = g.Last, g.LastNote
	}
}

// addCounts adds every row of src to dst (by name), keeping a client's reverse-DNS names.
func addCounts(dst map[string]*core.NameCount, src []core.NameCount) {
	for _, e := range src {
		d := dst[e.Name]
		if d == nil {
			d = &core.NameCount{Name: e.Name}
			dst[e.Name] = d
		}
		d.Count += e.Count
		if e.Manual && !d.Manual { // a name given by hand wins over a reverse-DNS one another node found first
			d.Host, d.Hosts, d.Manual = e.Host, e.Hosts, true
		}
		if d.Host == "" {
			d.Host = e.Host
		}
		if len(d.Hosts) == 0 {
			d.Hosts = e.Hosts
		}
	}
}

// sortedCounts orders rows like topList (count, then name; "(others)" last) and keeps limit of them (0 keeps all).
func sortedCounts(m map[string]*core.NameCount, limit int) []core.NameCount {
	out := make([]core.NameCount, 0, len(m))
	for _, v := range m {
		out = append(out, *v)
	}
	sort.Slice(out, func(i, j int) bool {
		oi, oj := out[i].Name == core.QsOthers, out[j].Name == core.QsOthers
		if oi != oj {
			return oj
		}
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Name < out[j].Name
	})
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

// mergeQStats adds the statistics of several nodes together: the series point by point (they are aligned to the same
// step), the totals, and the top lists by name.  The distinct client count cannot be added (a client that asked two nodes
// is one client): it is the larger of the busiest node's count and the clients seen in the nodes' lists, a lower bound.
func MergeQStats(parts []clusterPart[core.QStatsResult], infos []core.ClusterNodeInfo) *core.QStatsResult {
	steps := make([]int, len(parts))
	for i, p := range parts {
		steps[i] = p.R.Step
	}
	step := commonStep(steps)
	use := parts[:0:0]
	for _, p := range parts {
		if p.R.Step == step {
			use = append(use, p)
		} else {
			markExcluded(infos, p.Name, "answered with another time resolution")
		}
	}
	starts, lens := make([]int64, len(use)), make([]int, len(use))
	for i, p := range use {
		starts[i], lens[i] = p.R.Start, len(p.R.Total)
	}
	start, n := commonSpan(starts, lens, step)
	r := &core.QStatsResult{Rcode: use[0].R.Rcode, Client: use[0].R.Client, Domain: use[0].R.Domain,
		Start: start, Step: step, From: use[0].R.From, To: use[0].R.To, Since: use[0].R.Since,
		Total: make([]uint64, n), NoError: make([]uint64, n), ServFail: make([]uint64, n), NXDomain: make([]uint64, n),
		Refused: make([]uint64, n), Other: make([]uint64, n), Updates: make([]uint64, n), ClientsN: make([]uint64, n),
		Types: []core.NameCount{}, Protos: []core.NameCount{}, Clients: []core.NameCount{}, Domains: []core.NameCount{}}
	types, protos, clients, domains := map[string]*core.NameCount{}, map[string]*core.NameCount{}, map[string]*core.NameCount{}, map[string]*core.NameCount{}
	maxClients := 0
	// the transports Clients is limited to: a node before v619 does not know the filter and answers with every client,
	// so its clients are left out and the queries of those transports it counted become "(others)"
	proto := ""
	for _, p := range use {
		if p.R.Proto != "" {
			proto = p.R.Proto
		}
	}
	r.Proto = proto
	pset := core.ProtoSet(proto)
	for _, p := range use {
		q := p.R
		if q.From < r.From {
			r.From = q.From
		}
		if q.To > r.To {
			r.To = q.To
		}
		if q.Oldest > 0 && (r.Oldest == 0 || q.Oldest < r.Oldest) {
			r.Oldest = q.Oldest
		}
		if q.Since > r.Since {
			r.Since = q.Since // the cluster has been counting since the last node began
		}
		off := int((q.Start - start) / int64(step))
		add := func(dst, src []uint64) {
			for i, v := range src {
				if j := off + i; j >= 0 && j < len(dst) {
					dst[j] += v
				}
			}
		}
		add(r.Total, q.Total)
		add(r.NoError, q.NoError)
		add(r.ServFail, q.ServFail)
		add(r.NXDomain, q.NXDomain)
		add(r.Refused, q.Refused)
		add(r.Other, q.Other)
		add(r.Updates, q.Updates)
		s := q.Sums
		r.Sums.Total, r.Sums.NoError, r.Sums.ServFail = r.Sums.Total+s.Total, r.Sums.NoError+s.NoError, r.Sums.ServFail+s.ServFail
		r.Sums.NXDomain, r.Sums.Refused, r.Sums.Other = r.Sums.NXDomain+s.NXDomain, r.Sums.Refused+s.Refused, r.Sums.Other+s.Other
		r.Sums.Updates, r.Sums.UpdFail = r.Sums.Updates+s.Updates, r.Sums.UpdFail+s.UpdFail
		r.Sums.CacheHit, r.Sums.CacheMis = r.Sums.CacheHit+s.CacheHit, r.Sums.CacheMis+s.CacheMis
		if s.Clients > maxClients {
			maxClients = s.Clients
		}
		addGuard(&r.Guard, q.Guard)
		addCounts(types, q.Types)
		addCounts(protos, q.Protos)
		if proto != "" && q.Proto != proto {
			var n uint64
			for _, e := range q.Protos {
				for i, on := range pset {
					if on && e.Name == core.ProtoNames[i] {
						n += e.Count
					}
				}
			}
			if n > 0 {
				addCounts(clients, []core.NameCount{{Name: core.QsOthers, Count: n}})
			}
		} else {
			addCounts(clients, q.Clients)
		}
		addCounts(domains, q.Domains)
	}
	r.Types = sortedCounts(types, 0)
	for _, name := range core.ProtoOrder {
		if e := protos[name]; e != nil {
			r.Protos = append(r.Protos, *e)
		}
	}
	nc, nd := core.QsKeepResult, core.QsKeepResult // a picked client or domain lists everything it has
	if parts[0].R.Domain != "" {
		nc = core.QsKeepPicked
	}
	if parts[0].R.Client != "" {
		nd = core.QsKeepPicked
	}
	r.Clients, r.Domains = sortedCounts(clients, nc), sortedCounts(domains, nd)
	seen := len(clients)
	if _, ok := clients[core.QsOthers]; ok {
		seen--
	}
	r.ClientsN = unionPerPoint(use, start, int64(step), n, r.ClientsN)
	if n > 0 && int(r.ClientsN[n-1]) > maxClients {
		maxClients = int(r.ClientsN[n-1])
	}
	r.Sums.Clients = maxClients
	if seen > r.Sums.Clients {
		r.Sums.Clients = seen
	}
	r.Cluster = &core.ClusterInfo{Nodes: infos}
	return r
}

// hostWeight is the weight of a node's percentage in the cluster's: its share of the capacity (cores, memory).
func hostWeight(v float64) float64 {
	if v <= 0 {
		return 1
	}
	return v
}

// mergeHost adds the host load of several nodes together.  Quantities that add (network rates, load averages, memory,
// swap and disk sizes, cores) are summed; percentages are those of the cluster's capacity taken as one machine: CPU
// weighted by cores, memory and filesystems by size, the disk-busy figure averaged.  A peak is the busiest node's (CPU,
// disk) or, for network rates, the sum of the nodes' peaks (an upper bound: they need not have been at the same moment).
func MergeHost(parts []clusterPart[core.HostResult], infos []core.ClusterNodeInfo) *core.HostResult {
	steps := make([]int, len(parts))
	for i, p := range parts {
		steps[i] = p.R.Step
	}
	step := commonStep(steps)
	use := parts[:0:0]
	for _, p := range parts {
		if p.R.Step == step {
			use = append(use, p)
		} else {
			markExcluded(infos, p.Name, "answered with another time resolution")
		}
	}
	starts, lens := make([]int64, len(use)), make([]int, len(use))
	for i, p := range use {
		starts[i], lens[i] = p.R.Start, len(p.R.CPU)
	}
	start, n := commonSpan(starts, lens, step)
	neg := func() []float64 {
		s := make([]float64, n)
		for i := range s {
			s[i] = -1
		}
		return s
	}
	r := &core.HostResult{Start: start, Step: step, From: use[0].R.From, To: use[0].R.To, Since: use[0].R.Since,
		CPU: neg(), CPUMax: neg(), Mem: neg(), IO: neg(), IOMax: neg(), Rx: neg(), RxMax: neg(), Tx: neg(), TxMax: neg(), FS: []core.HostFSSeries{}}

	// per-point accumulators
	type acc struct{ sum, w, max float64 }
	cpu, mem, io := make([]acc, n), make([]acc, n), make([]acc, n)
	rx, tx := make([]acc, n), make([]acc, n)
	fsW := map[string]float64{} // capacity of each mount, summed over the nodes that have it
	var mounts []string
	fsAcc := map[string][]acc{}
	fsTotal := func(p clusterPart[core.HostResult], mount string) float64 {
		for _, f := range p.R.Now.FS {
			if f.Mount == mount {
				return hostWeight(float64(f.Total))
			}
		}
		return 1
	}
	for _, p := range use {
		h := p.R
		if h.From < r.From {
			r.From = h.From
		}
		if h.To > r.To {
			r.To = h.To
		}
		if h.Oldest > 0 && (r.Oldest == 0 || h.Oldest < r.Oldest) {
			r.Oldest = h.Oldest
		}
		if h.Since > r.Since {
			r.Since = h.Since
		}
		addGuard(&r.Guard, h.Guard)
		off := int((h.Start - start) / int64(step))
		cw, mw := hostWeight(float64(h.Now.Cores)), hostWeight(float64(h.Now.MemTotal))
		each := func(src []float64, f func(i int, v float64)) {
			for i, v := range src {
				if j := off + i; v >= 0 && j >= 0 && j < n {
					f(j, v)
				}
			}
		}
		each(h.CPU, func(j int, v float64) { cpu[j].sum += v * cw; cpu[j].w += cw })
		each(h.CPUMax, func(j int, v float64) { cpu[j].max = math.Max(cpu[j].max, v) })
		each(h.Mem, func(j int, v float64) { mem[j].sum += v * mw; mem[j].w += mw })
		each(h.IO, func(j int, v float64) { io[j].sum += v; io[j].w++ })
		each(h.IOMax, func(j int, v float64) { io[j].max = math.Max(io[j].max, v) })
		each(h.Rx, func(j int, v float64) { rx[j].sum += v; rx[j].w++ })
		each(h.RxMax, func(j int, v float64) { rx[j].max += v })
		each(h.Tx, func(j int, v float64) { tx[j].sum += v; tx[j].w++ })
		each(h.TxMax, func(j int, v float64) { tx[j].max += v })
		for _, s := range h.FS {
			w := fsTotal(p, s.Mount)
			if _, ok := fsAcc[s.Mount]; !ok {
				fsAcc[s.Mount] = make([]acc, n)
				mounts = append(mounts, s.Mount)
			}
			fsW[s.Mount] += w
			a := fsAcc[s.Mount]
			each(s.Pct, func(j int, v float64) { a[j].sum += v * w; a[j].w += w })
		}
	}
	for i := 0; i < n; i++ {
		if cpu[i].w > 0 {
			r.CPU[i], r.CPUMax[i] = core.Round2(cpu[i].sum/cpu[i].w), core.Round2(cpu[i].max)
		}
		if mem[i].w > 0 {
			r.Mem[i] = core.Round2(mem[i].sum / mem[i].w)
		}
		if io[i].w > 0 {
			r.IO[i], r.IOMax[i] = core.Round2(io[i].sum/io[i].w), core.Round2(io[i].max)
		}
		if rx[i].w > 0 {
			r.Rx[i], r.RxMax[i] = core.Round2(rx[i].sum), core.Round2(rx[i].max)
		}
		if tx[i].w > 0 {
			r.Tx[i], r.TxMax[i] = core.Round2(tx[i].sum), core.Round2(tx[i].max)
		}
	}
	sort.Strings(mounts)
	for _, m := range mounts {
		s := core.HostFSSeries{Mount: m, Pct: neg()}
		for i, a := range fsAcc[m] {
			if a.w > 0 {
				s.Pct[i] = core.Round2(a.sum / a.w)
			}
		}
		r.FS = append(r.FS, s)
	}

	// the latest sample, for the tiles and tables
	now := core.HostNow{NetUtil: -1, FS: []core.FsUsage{}, Ifaces: []core.IfaceNow{}}
	var cpuW, cpuS, ioS float64
	var ioN int
	for _, p := range use {
		h := p.R.Now
		if h.At == 0 {
			continue // no sample yet on that node
		}
		if h.At > now.At {
			now.At = h.At
		}
		now.Cores += h.Cores
		cw := hostWeight(float64(h.Cores))
		cpuS, cpuW = cpuS+h.CPU*cw, cpuW+cw
		for k := range now.Load {
			now.Load[k] += h.Load[k]
		}
		now.MemTotal, now.MemUsed = now.MemTotal+h.MemTotal, now.MemUsed+h.MemUsed
		now.SwapTotal, now.SwapUsed = now.SwapTotal+h.SwapTotal, now.SwapUsed+h.SwapUsed
		ioS, ioN = ioS+h.IO, ioN+1
		now.Rx, now.Tx = now.Rx+h.Rx, now.Tx+h.Tx
		if h.NetUtil > now.NetUtil {
			now.NetUtil = h.NetUtil
		}
		for _, f := range h.FS { // one row per node, named like the interfaces: the node can then be told from the others
			f.Mount = p.Name + " " + f.Mount
			now.FS = append(now.FS, f)
		}
		for _, i := range h.Ifaces {
			i.Name = p.Name + " " + i.Name
			now.Ifaces = append(now.Ifaces, i)
		}
	}
	if cpuW > 0 {
		now.CPU = cpuS / cpuW
	}
	if now.MemTotal > 0 {
		now.MemPct = 100 * float64(now.MemUsed) / float64(now.MemTotal)
	}
	if ioN > 0 {
		now.IO = ioS / float64(ioN)
	}
	r.Now = now
	r.Cluster = &core.ClusterInfo{Nodes: infos}
	return r
}

// unionPerPoint adds up, for every point, the clients the nodes first saw at or before it, each client once:
// the cluster's distinct clients so far.  A node that does not send its first-seen lists (an older version)
// leaves the point as the busiest single node's count.
func unionPerPoint(use []clusterPart[core.QStatsResult], start, step int64, n int, fallback []uint64) []uint64 {
	out := make([]uint64, n)
	seen := map[string]struct{}{}
	any := false
	for _, p := range use {
		if p.R.ClientsNew != nil {
			any = true
		}
	}
	for j := 0; j < n; j++ {
		for _, p := range use {
			i := j - int((p.R.Start-start)/step)
			if i >= 0 && i < len(p.R.ClientsNew) {
				for _, c := range p.R.ClientsNew[i] {
					seen[c] = struct{}{}
				}
			}
		}
		out[j] = uint64(len(seen))
	}
	if !any {
		return fallback
	}
	return out
}

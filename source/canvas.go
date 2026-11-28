package main

import (
	"errors"
	"fmt"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

// membersOf lists the nodes serving group gid, one entry per node even when
// both address families are running.
func membersOf(rows []core.SnapshotRow, gid int) []core.CanvasMember {
	out := []core.CanvasMember{}
	idx := map[string]int{}
	for _, r := range rows {
		if r.GroupID != gid || r.AfnID == 0 || r.State == "expired" || r.PeerIP == "" {
			continue
		}
		i, ok := idx[r.PeerIP]
		if !ok {
			i = len(out)
			idx[r.PeerIP] = i
			out = append(out, core.CanvasMember{IP: r.PeerIP, Local: r.Local, AfnID: r.AfnID, Weight: r.Weight})
		}
		if out[i].AFs != "" {
			out[i].AFs += "+"
		}
		out[i].AFs += r.AF
		if r.AGCIP == r.PeerIP {
			out[i].AGC = true
			if out[i].AGCAFs != "" {
				out[i].AGCAFs += "+"
			}
			out[i].AGCAFs += r.AF
		}
	}
	sort.Slice(out, func(a, b int) bool { return out[a].IP < out[b].IP })
	return out
}

// mergeMembersByNode folds the entries of one node into one.  membersOf sees one row per (address family, peer
// address), and a node's IPv6 gateway address is a different (link-local) address from its IPv4 one, so on a
// dual-stack gateway every node would otherwise be counted twice.  names maps node addresses to node names (ipNames);
// an address it does not know stays an entry of its own.
func mergeMembersByNode(groups []core.CanvasGateway, names map[string]string) {
	for i := range groups {
		var out []core.CanvasMember
		at := map[string]int{}
		for _, m := range groups[i].Members {
			key := names[core.NormIP(m.IP)]
			if key == "" {
				out = append(out, m)
				continue
			}
			j, ok := at[key]
			if !ok {
				at[key] = len(out)
				out = append(out, m)
				continue
			}
			o := &out[j]
			o.Local = o.Local || m.Local
			o.AGC = o.AGC || m.AGC
			for _, af := range strings.Split(m.AGCAFs, "+") {
				if af != "" && !core.ContainsStr(strings.Split(o.AGCAFs, "+"), af) {
					if o.AGCAFs != "" {
						o.AGCAFs += "+"
					}
					o.AGCAFs += af
				}
			}
			for _, af := range strings.Split(m.AFs, "+") {
				if af != "" && !core.ContainsStr(strings.Split(o.AFs, "+"), af) {
					o.AFs += "+" + af
				}
			}
			if m.Local { // this node's own entry keeps its own address
				o.IP = m.IP
			}
		}
		if out == nil {
			out = []core.CanvasMember{}
		}
		groups[i].Members = out
	}
}

// gatewayProtocols lists what clients can ask a gateway over (CanvasGateway.Protocols).
func gatewayProtocols(c core.DNSConfig) []string {
	out := []string{"DNS " + strconv.Itoa(c.ListenPort)}
	if c.DoTPort > 0 {
		out = append(out, "DoT "+strconv.Itoa(c.DoTPort))
	}
	if c.DoHPort > 0 {
		out = append(out, "DoH "+strconv.Itoa(c.DoHPort))
	}
	return out
}

// buildCanvas combines the running configuration with what the engines and
// the probe pools currently report.
func buildCanvas(dc *core.DaemonConfig, rows []core.SnapshotRow, pools []core.PoolInfo) []core.CanvasGateway {
	out := make([]core.CanvasGateway, 0, len(dc.Groups))
	for i := range dc.Groups {
		g := &dc.Groups[i]
		cg := core.CanvasGateway{Name: g.Name, GroupID: g.GroupID, Interface: g.Interface, VIP4: g.VIP4, VIP6: g.VIP6,
			Servers: []core.CanvasServer{}, Fallback: []string{}, Families: []core.CanvasFamily{}, Members: membersOf(rows, g.GroupID), Paused: g.Paused, NodePaused: dc.NodePausedNow(), ExcludedNodes: append([]string(nil), g.ExcludedNodes...), WeakKey: core.IsWeakKey(g.Key)}

		stats := map[string]core.ServerStat{}
		var cfg core.DNSConfig
		{
			var key int
			key, cfg = dc.PoolFor(g)
			cg.Protocols = gatewayProtocols(cfg)
			for _, p := range pools {
				if p.Key == key {
					for _, s := range p.Pool.Snapshot() {
						stats[s.Addr] = s
					}
				}
			}
			for _, addr := range cfg.Servers {
				cs := core.CanvasServer{Addr: addr, Name: cfg.ServerNames[addr], Tests: []core.CanvasTest{}}
				if t := cfg.TlsFor(addr); core.IsTLSServer(addr) {
					cs.CertName, cs.CertUnchecked = t.Name, t.Insecure
				}
				if f, ok := cfg.ServerForward[addr]; ok && len(f.Lists) > 0 {
					cs.Type, cs.Lists = f.FwdType(), append([]string(nil), f.Lists...)
					if cs.Type == core.FwdPublic {
						cs.Type = ""
					}
				}
				st, probed := stats[addr]
				switch {
				case cfg.IsPaused(addr):
					cs.Paused = cfg.ServerPausedScope(addr)
					cs.Status, cs.Detail = "paused", "paused on "+pausedWhere(cs.Paused)+" — not queried until resumed"
				case cfg.AllQueriesPaused(addr):
					cs.Status, cs.Detail = "bad", "every probe domain is paused, so the server counts as down — not queried until one is resumed"
				case !probed || (st.LastProbeAgo == 0 && len(st.Tests) == 0):
					cs.Status, cs.Detail = "idle", "waiting for the first probe"
					if g.Paused {
						cs.Detail = "gateway paused on this node — not probed"
					}
				case !st.Healthy:
					cs.Status, cs.Detail = "bad", core.OrDefault(st.LastError, "not answering")
				default:
					bad := 0
					for _, t := range st.Tests {
						if !t.OK {
							bad++
						}
					}
					cs.MS, cs.Rank, cs.InBand = st.EWMAMS, st.Rank, st.InBand
					if bad > 0 {
						cs.Status, cs.Detail = "warn", fmt.Sprintf("%d test(s) failing, server still eligible", bad)
						if len(st.ZonesDown) > 0 {
							cs.Detail = fmt.Sprintf("%d test(s) failing; out of service for the zone(s) %s only", bad, strings.Join(st.ZonesDown, ", "))
						}
					} else {
						cs.Status, cs.Detail = "ok", fmt.Sprintf("healthy, %.2f ms", st.EWMAMS)
					}
				}
				if np, nt := cfg.PausedQueryCount(addr); cs.Status == "ok" && nt > 1 && nt-np == 1 {
					cs.Status, cs.Detail = "warn", fmt.Sprintf("only one probe domain is active (%d paused), so a failure elsewhere would not be noticed", np)
				}
				zset := cfg.ServerZones(addr)
				for _, q := range cfg.QueriesFor(addr) {
					ct := core.CanvasTest{Name: q.Name, Type: q.Type, Status: "idle", Detail: "not tested yet", Zone: core.ZoneOfName(zset, q.Name)}
					if cs.Status == "paused" {
						ct.Status, ct.Detail = "paused", "server paused"
						cs.Tests = append(cs.Tests, ct)
						continue
					}
					if sc := cfg.QueryPausedScope(addr, q); sc != "" {
						ct.Paused = sc
						ct.Status, ct.Detail = "paused", "paused on "+pausedWhere(sc)+" — not asked until resumed"
						cs.Tests = append(cs.Tests, ct)
						continue
					}
					for _, t := range st.Tests {
						if t.Name == q.Name && t.Type == q.Type {
							ct.MS = t.MS
							ct.Answer = t.Answer
							if t.OK {
								ct.Status, ct.Detail = "ok", fmt.Sprintf("answered in %.2f ms", t.MS)
							} else {
								ct.Status, ct.Detail = "bad", core.OrDefault(t.Error, "failed")
							}
						}
					}
					cs.Tests = append(cs.Tests, ct)
				}
				cg.Servers = append(cg.Servers, cs)
			}
		}

		cg.Fallback = append(cg.Fallback, cfg.FallbackServers...)
		fbUp := false
		for _, addr := range cfg.FallbackServers {
			if st, ok := stats[addr]; ok && st.Healthy {
				fbUp = true
			}
			if st, ok := stats[addr]; ok && st.Check != nil {
				if cg.FallbackCheck == nil {
					cg.FallbackCheck = map[string]*core.FallbackCheck{}
				}
				cg.FallbackCheck[addr] = st.Check
			}
		}
		// the gateway itself, one state per address family
		anyHealthy, anyDown, nPaused, nUsable := false, false, 0, 0
		generalN, generalUp := 0, 0 // the servers that answer ordinary names (not zones only), and those of them in use
		for _, s := range cg.Servers {
			if s.Type != core.FwdInternal {
				generalN++
				if s.Status == "ok" || s.Status == "warn" {
					generalUp++
				}
			}
			if s.Status == "paused" {
				nPaused++
			}
			if s.Status == "ok" || s.Status == "warn" {
				anyHealthy = true
				nUsable++
			}
			if s.Status == "bad" {
				anyDown = true
			}
		}
		for _, f := range []struct{ af, vip, name string }{{"v4", g.VIP4, "IPv4"}, {"v6", g.VIP6, "IPv6"}} {
			if f.vip == "" {
				continue
			}
			running, active, answering := false, false, false
			state := "starting"
			for _, r := range rows {
				if r.GroupID != g.GroupID || r.AF != f.af {
					continue
				}
				running = true
				if !r.Local {
					continue
				}
				state = r.State
				if r.State == "active" || r.State == "forward" {
					active = true
				}
				if r.DNSUp {
					answering = true
				}
			}
			cf := core.CanvasFamily{AF: f.af, VIP: f.vip}
			switch {
			case !running:
				cf.Status, cf.Detail = "idle", "not running"
			case fbUp && !anyHealthy && (anyDown || nPaused > 0 || len(cg.Servers) == 0):
				cg.UsingFallback = true
				cf.Status, cf.Detail = "warn", "every DNS server is down or paused — answering from the fallback servers"
			case len(cg.Servers) > 0 && !anyHealthy && anyDown:
				cf.Status, cf.Detail = "bad", "no DNS server is healthy, so clients cannot be answered"
			case len(cg.Servers) > 0 && nPaused == len(cg.Servers):
				cf.Status, cf.Detail = "bad", "every DNS server is paused, so clients cannot be answered"
			case !fbUp && generalN > 0 && generalUp == 0 && generalN < len(cg.Servers):
				cf.Status, cf.Detail = "warn", "no DNS server for ordinary names is in use, so only the zones that have a server are answered (the rest get SERVFAIL)"
			case !active:
				cf.Status, cf.Detail = "warn", "this node is not serving the gateway yet (state: "+state+")"
			case !answering:
				cf.Status, cf.Detail = "warn", "the gateway is up but DNS is not answering yet"
			case len(cg.Servers) == 0:
				cf.Status, cf.Detail = "warn", "running, but no DNS server is configured yet, so clients cannot be answered"
			case anyDown:
				cf.Status, cf.Detail = "warn", "running, but some DNS servers are down"
			case nPaused > 0 && nUsable == 1 && len(cg.Servers) >= 3:
				cf.Status, cf.Detail = "warn", "running, but only one of the "+strconv.Itoa(len(cg.Servers))+" DNS servers is left (the rest are paused)"
			default:
				cf.Status, cf.Detail = "ok", "running and answering"
			}
			cg.Families = append(cg.Families, cf)
		}
		cg.Status, cg.Detail = combineFamilies(cg.Families)
		if g.Paused {
			cg.Status, cg.Detail = "paused", "Paused on this node — it is not serving; the other nodes carry on"
			if dc.NodePausedNow() {
				cg.Detail = "This node is paused — it is not serving; the other nodes carry on"
			}
			if g.PausedAll {
				cg.PausedScope = "all"
				cg.Detail = "Paused on all nodes — none of them serves it until it is resumed"
			} else if !dc.NodePausedNow() {
				cg.PausedScope = "node"
			}
			for i := range cg.Families {
				cg.Families[i].Status, cg.Families[i].Detail = "paused", "paused on this node"
			}
			if g.ExcludedHere { // removed from the gateway, which says more than the pause it is carried out as
				cg.Excluded, cg.PausedScope = true, ""
				cg.Detail = "This node was removed from the gateway — it does not serve it; the other nodes carry on"
				for i := range cg.Families {
					cg.Families[i].Detail = "this node was removed from the gateway"
				}
			}
		}
		cg.FwdWarn = core.FwdWarnings(cfg)
		cg.ECS = cfg.ECS
		cg.LB = cfg.LbValues()
		if g.DNS != nil {
			_, cg.LBOwn = g.DNS.OwnLB()
		}
		out = append(out, cg)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].GroupID < out[j].GroupID })
	return out
}

// combineFamilies folds the per-family states into the gateway's own: the worst
// one wins, and a family that is not running while the other is counts as
// degraded.  The detail names the family when there is more than one.
func combineFamilies(fs []core.CanvasFamily) (status, detail string) {
	if len(fs) == 0 {
		return "idle", "no address"
	}
	rank := map[string]int{"ok": 0, "idle": 1, "warn": 2, "bad": 3}
	allIdle := true
	worst := "ok"
	for _, f := range fs {
		if f.Status != "idle" {
			allIdle = false
		}
		if rank[f.Status] > rank[worst] {
			worst = f.Status
		}
	}
	switch {
	case allIdle:
		worst = "idle"
	case worst == "idle":
		worst = "warn" // one family runs, the other does not
	}
	if len(fs) == 1 {
		return worst, fs[0].Detail
	}
	var parts []string
	for _, f := range fs {
		name := "IPv4"
		if f.AF == "v6" {
			name = "IPv6"
		}
		parts = append(parts, name+": "+f.Detail)
	}
	return worst, strings.Join(parts, "; ")
}

// canvasGroups is the picture as the GUI and CLI show it, with the uptimes noted.
func (s *StatusServer) CanvasGroups() []core.CanvasGateway {
	groups := buildCanvas(s.sup.Config(), s.Snapshot(), s.sup.PoolList())
	markWarming(groups, s.sup.WarmingGroups())
	markOffnet(groups, s.sup.OffnetGroups())
	cfg := s.sup.Config()
	real := map[int]bool{}
	for _, g := range cfg.Groups {
		real[g.GroupID] = g.RealMACs
	}
	core.MarkVmac(groups, real)
	s.markAnycast(groups)
	s.markNodes(groups)
	mergeMembersByNode(groups, s.IPNames())
	s.up.Annotate(groups, time.Now())
	cluster.StoreAnycastLocal(groups)
	if s.mg != nil {
		for i := range groups {
			for j := range groups[i].Anycast {
				groups[i].Anycast[j].ClusterUpSec = s.mg.cl.AnyUpSeconds(groups[i].Anycast[j].Addr)
			}
		}
	}
	return groups
}

func (s *StatusServer) canvasView() map[string]any {
	return map[string]any{"ok": true, "data": s.CanvasGroups()}
}

// markAnycast lists each gateway's anycast addresses and whether this node
// announces them now.
func (s *StatusServer) markAnycast(groups []core.CanvasGateway) {
	cfg := s.sup.Config()
	for i := range groups {
		st := s.sup.AnycastStates(groups[i].GroupID)
		if st == nil {
			for _, g := range cfg.Groups {
				if g.GroupID != groups[i].GroupID {
					continue
				}
				why := "gateway not running on this node"
				paused := g.PausedAnycast()
				for _, a := range g.ExtraVIPs {
					st = append(st, core.AnycastState{Addr: a, Reason: why, Paused: paused[a]})
				}
			}
		}
		switch {
		case cfg.BGP.Active() || cfg.OSPF.Active():
			var bp []core.BGPPeer
			var bok bool
			if cfg.BGP.Active() {
				bp, bok = core.LiveBGPPeers()
			}
			var op []core.OSPFPeer
			var ook bool
			if cfg.OSPF.Active() {
				op, ook = core.LiveOSPFPeers()
			}
			for j := range st {
				if st[j].Up && st[j].Paused == "" {
					st[j].Status, st[j].Detail, st[j].BGP = core.AnycastRouteStatus(cfg, st[j].Addr, bp, bok, op, ook)
				}
			}
		case cfg.BGP.Configured() || cfg.OSPF.Configured(): // routing is disabled here (Operate ▸ Anycast): nothing is announced
			what := "BGP"
			if !cfg.BGP.Configured() {
				what = "OSPF"
			}
			for j := range st {
				if st[j].Up && st[j].Paused == "" {
					st[j].Status, st[j].Detail, st[j].BGP = "bad", what+" is disabled on this node (Operate ▸ Anycast): the address is not announced", "disabled"
				}
			}
		}
		groups[i].Anycast = st
	}
}

// markWarming shows the gateways this node is holding back until their DNS
// servers answer, instead of an alarming "not running".
func markWarming(groups []core.CanvasGateway, warming map[int]bool) {
	const why = "starting — waiting for the DNS servers to answer before this node serves; the other nodes carry on"
	for i := range groups {
		if !warming[groups[i].GroupID] {
			continue
		}
		groups[i].Status, groups[i].Detail = "warn", why
		for j := range groups[i].Families {
			groups[i].Families[j].Status, groups[i].Families[j].Detail = "warn", why
		}
	}
}

// markOffnet shows the gateways this node does not run because it has no address
// in their subnet: grey, with the reason.  The other members are unaffected.
func markOffnet(groups []core.CanvasGateway, off map[int]string) {
	for i := range groups {
		why, ok := off[groups[i].GroupID]
		if !ok {
			continue
		}
		detail := "not running here — " + why + "; members on that subnet serve it"
		groups[i].Status, groups[i].Detail = "idle", detail
		for j := range groups[i].Families {
			groups[i].Families[j].Status, groups[i].Families[j].Detail = "idle", detail
		}
	}
}

// errNoChange: the edit asks for what is already so; nothing is saved.
var errNoChange = errors.New("nothing to change")

func shortID(id string) string {
	if len(id) > 8 {
		return id[:8]
	}
	return id
}

// lastServerInService reports whether addr is the only server of d that is not paused (on every node or on this one).
func lastServerInService(d *core.DNSConfig, pausedHere []string, addr string) bool {
	for _, sv := range d.Servers {
		if sv != addr && !core.ContainsStr(d.PausedServers, sv) && !core.ContainsStr(pausedHere, sv) {
			return false
		}
	}
	return true
}

// moveTo returns list with the item at index from moved to index to (both 0-based, to clamped).
func moveTo[T any](list []T, from, to int) []T {
	if to < 0 {
		to = 0
	}
	if to > len(list)-1 {
		to = len(list) - 1
	}
	out := append([]T(nil), list...)
	it := out[from]
	out = append(out[:from], out[from+1:]...)
	out = append(out[:to], append([]T{it}, out[to:]...)...)
	return out
}

// setVIPs assigns the shared addresses: vip may be IPv4 or IPv6, vip6 is IPv6.
// An empty argument leaves that family as it is.
func setVIPs(g *core.GroupConfig, vip, vip6 string) {
	for _, v := range []string{vip, vip6} {
		if v == "" {
			continue
		}
		if p, err := netip.ParsePrefix(v); err == nil && p.Addr().Is6() {
			g.VIP6 = v
		} else {
			g.VIP4 = v
		}
	}
}

// parseAnycastList reads --anycast: addresses separated by commas or spaces,
// "-" for none.
func parseAnycastList(v string) ([]string, error) {
	if strings.TrimSpace(v) == "-" {
		return nil, nil
	}
	var out []string
	for _, f := range strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == ' ' || r == '\n' }) {
		n, err := core.NormalizeAnycast(f)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, nil
}

// setECS applies --ecs on|off and the prefix lengths to the group's own pool.
func setECS(dc *core.DaemonConfig, g *core.GroupConfig, e core.CanvasEdit) (string, error) {
	if e.ECS == "" && e.ECSv4 == 0 && e.ECSv6 == 0 {
		return "", nil
	}
	if e.ECS != "" && e.ECS != "on" && e.ECS != "off" {
		return "", errors.New("--ecs must be on or off")
	}
	d := g.DNS
	if d == nil {
		c := ownPoolFrom(dc.DNS)
		g.DNS = &c
		d = g.DNS
	}
	if d.ServerQueries == nil {
		d.ServerQueries = map[string][]core.DNSQuery{}
	}
	var parts []string
	if e.ECS != "" {
		d.ECS = e.ECS == "on"
		parts = append(parts, "client subnet (ECS) "+e.ECS)
	}
	if e.ECSv4 > 0 {
		d.ECSPrefix4 = e.ECSv4
		parts = append(parts, fmt.Sprintf("ECS IPv4 prefix /%d", e.ECSv4))
	}
	if e.ECSv6 > 0 {
		d.ECSPrefix6 = e.ECSv6
		parts = append(parts, fmt.Sprintf("ECS IPv6 prefix /%d", e.ECSv6))
	}
	return strings.Join(parts, ", "), nil
}

// setLB applies --spread, --spread-band, --down-percent, --fail-threshold, --max-attempts, --latency-alpha (the gateway
// then uses its own values, starting from the ones it uses now) or --lb settings (back to following Settings).
func setLB(dc *core.DaemonConfig, g *core.GroupConfig, e core.CanvasEdit) (string, error) {
	have := e.Spread != "" || e.SpreadBand != 0 || e.DownPercent != 0 || e.FailThreshold != 0 || e.MaxAttempts != 0 || e.LatencyAlpha != 0
	if e.LB != "" && e.LB != "settings" {
		return "", errors.New("--lb must be settings (to follow Settings again); giving any load-balancing value makes the gateway use its own")
	}
	if e.LB == "" && !have {
		return "", nil
	}
	if e.Spread != "" && e.Spread != "on" && e.Spread != "off" {
		return "", errors.New("--spread must be on or off")
	}
	if e.LB == "settings" {
		if have {
			return "", errors.New("--lb settings cannot be combined with load-balancing values")
		}
		if g.DNS != nil {
			g.DNS.LB = nil
			def := core.DefaultDNS()
			g.DNS.SetLBValues(def.LbValues()) // so an old pool at other values does not count as its own
		}
		return "load balancing follows Settings", nil
	}
	d := ownDNS(dc, g)
	cur, own := d.OwnLB()
	if !own {
		cur = dc.DNS.LbValues()
	}
	var parts []string
	if e.Spread != "" {
		cur.Spread = e.Spread == "on"
		parts = append(parts, "spread "+e.Spread)
	}
	if e.SpreadBand != 0 {
		cur.SpreadBand = e.SpreadBand
		parts = append(parts, fmt.Sprintf("spread band %d%%", e.SpreadBand))
	}
	if e.DownPercent != 0 {
		cur.DownPercent = e.DownPercent
		parts = append(parts, fmt.Sprintf("down at %d%%", e.DownPercent))
	}
	if e.FailThreshold != 0 {
		cur.FailThreshold = e.FailThreshold
		parts = append(parts, fmt.Sprintf("%d failures before down", e.FailThreshold))
	}
	if e.MaxAttempts != 0 {
		cur.MaxAttempts = e.MaxAttempts
		parts = append(parts, fmt.Sprintf("%d servers tried at most", e.MaxAttempts))
	}
	if e.LatencyAlpha != 0 {
		cur.LatencyAlpha = e.LatencyAlpha
		parts = append(parts, fmt.Sprintf("latency smoothing %g", e.LatencyAlpha))
	}
	if err := cur.Validate(); err != nil {
		return "", err
	}
	d.LB = &cur
	return "this gateway's own load balancing: " + strings.Join(parts, ", "), nil
}

// ownPoolFrom is the start of a gateway's own pool: a copy of the shared one, with the load-balancing values back at
// their defaults, so the gateway keeps following Settings for them until it is given its own.
func ownPoolFrom(shared core.DNSConfig) core.DNSConfig {
	c := cluster.CloneDNS(shared)
	c.Schedule = nil
	c.LB = nil
	c.SetLBValues(core.DefaultDNS().LbValues())
	return c
}

// ownDNS makes sure the group has its own DNS pool, copying the shared one the
// first time.
func ownDNS(dc *core.DaemonConfig, g *core.GroupConfig) *core.DNSConfig {
	if g.DNS == nil {
		c := ownPoolFrom(dc.DNS)
		g.DNS = &c
	}
	if g.DNS.ServerQueries == nil {
		g.DNS.ServerQueries = map[string][]core.DNSQuery{}
	}
	g.DNSProxy = true
	return g.DNS
}

// defaultTopologyServers are the public resolvers every newly created gateway starts with, as address -> name.  The
// server is the IP address (so nothing has to be resolved before DNS works) and the host name is its label.  The web
// page's "New gateway" form keeps the same list in webui/app/topology.js, DEFAULT_SERVERS.  They can be removed afterwards.
var defaultTopologyServers = []struct{ Addr, Name string }{
	{"8.8.8.8", "dns.google"},
	{"1.1.1.1", "one.one.one.one"},
	{"9.9.9.9", "dns9.quad9.net"},
	{"4.2.2.2", "b.resolvers.level3.net"},
}

// defaultTopologyDomains are the domains each default server is tested with.
var defaultTopologyDomains = []string{"google.com", "amazon.com"}

// addDefaultServers adds defaultTopologyServers to d (each tested with defaultTopologyDomains, type A), skipping any already there,
// and returns the ones it added.
func addDefaultServers(d *core.DNSConfig) []string {
	if d.ServerQueries == nil {
		d.ServerQueries = map[string][]core.DNSQuery{}
	}
	have := map[string]bool{}
	for _, s := range d.Servers {
		if n, err := core.NormalizeServer(s); err == nil {
			have[n] = true
		}
	}
	var added []string
	for _, ds := range defaultTopologyServers {
		n, err := core.NormalizeServer(ds.Addr)
		if err != nil || have[n] {
			continue
		}
		d.Servers = append(d.Servers, n)
		qs := []core.DNSQuery{}
		for _, dom := range defaultTopologyDomains {
			qs = append(qs, core.DNSQuery{Name: dom, Type: "A"})
		}
		d.ServerQueries[n] = qs
		if d.ServerNames[n] == "" {
			setServerName(d, n, ds.Name)
		}
		have[n] = true
		added = append(added, n)
	}
	return added
}

func defaultServerList() string {
	var l []string
	for _, ds := range defaultTopologyServers {
		l = append(l, ds.Name+"="+ds.Addr)
	}
	return strings.Join(l, ", ")
}

// setServerName gives a server a name, or clears it with "".
func setServerName(d *core.DNSConfig, addr, name string) {
	name = strings.TrimSpace(name)
	if name == "" {
		delete(d.ServerNames, addr)
		if len(d.ServerNames) == 0 {
			d.ServerNames = nil
		}
		return
	}
	if d.ServerNames == nil {
		d.ServerNames = map[string]string{}
	}
	d.ServerNames[addr] = name
}

// applyCanvasEdit changes dc as asked.  The caller validates and saves.
func applyCanvasEdit(dc *core.DaemonConfig, e core.CanvasEdit) (string, error) {
	switch e.Kind {
	case "gateway":
		switch e.Action {
		case "set":
			g, err := core.FindGroup(dc, e.Group)
			if err != nil {
				return "", err
			}
			var did []string
			if e.VIP != "" || e.VIP6 != "" {
				setVIPs(g, e.VIP, e.VIP6)
				did = append(did, "address")
			}
			if e.Interface != "" {
				g.Interface = e.Interface
				did = append(did, "interface")
			}
			if e.Label != "" {
				if e.Label == "-" {
					g.Name = ""
				} else {
					g.Name = e.Label
				}
				did = append(did, "name")
			}
			if e.Anycast != "" {
				l, err := parseAnycastList(e.Anycast)
				if err != nil {
					return "", err
				}
				g.ExtraVIPs = l
				did = append(did, "anycast addresses")
			}
			switch e.RealMACs {
			case "":
			case "on", "off":
				g.RealMACs = e.RealMACs == "on"
				did = append(did, "real MAC addresses "+e.RealMACs)
			default:
				return "", errors.New("--real-macs must be on or off")
			}
			if msg, err := setECS(dc, g, e); err != nil {
				return "", err
			} else if msg != "" {
				did = append(did, msg)
			}
			if msg, err := setLB(dc, g, e); err != nil {
				return "", err
			} else if msg != "" {
				did = append(did, msg)
			}
			if len(did) == 0 {
				return "", errors.New("nothing to change: give --vip, --vip6, --interface, --label, --anycast, --ecs, --real-macs or a load-balancing setting")
			}
			return fmt.Sprintf("gateway %d: changed %s", e.Group, strings.Join(did, ", ")), nil
		case "add":
			if e.VIP == "" && e.VIP6 == "" {
				return "", errors.New("--vip is required (the shared address, e.g. 10.0.0.1/24; add --vip6 for an IPv6 address too)")
			}
			id := e.Group
			if id == 0 {
				used := map[int]bool{}
				for _, g := range dc.Groups {
					used[g.GroupID] = true
				}
				for id = 1; used[id] && id < 256; id++ {
				}
			}
			for _, g := range dc.Groups {
				if g.GroupID == id {
					return "", fmt.Errorf("gateway %d already exists", id)
				}
			}
			g := core.NewGatewayGroup()
			g.GroupID = id
			g.VIP4, g.VIP6 = "", ""
			if e.Label != "-" {
				g.Name = e.Label
			}
			setVIPs(&g, e.VIP, e.VIP6)
			if e.Anycast != "" {
				l, err := parseAnycastList(e.Anycast)
				if err != nil {
					return "", err
				}
				g.ExtraVIPs = l
			}
			if e.Interface != "" {
				g.Interface = e.Interface
			} else if len(dc.Groups) > 0 {
				g.Interface = dc.Groups[0].Interface
			}
			d := core.DefaultDNS()
			d.ServerQueries = map[string][]core.DNSQuery{}
			g.DNS = &d
			if e.ECS != "" || e.ECSv4 > 0 || e.ECSv6 > 0 {
				d := core.DefaultDNS()
				d.ServerQueries = map[string][]core.DNSQuery{}
				g.DNS = &d
				if _, err := setECS(dc, &g, e); err != nil {
					return "", err
				}
			}
			dc.Groups = append(dc.Groups, g)
			var first string
			if e.Server != "" { // draw the first server (and its first domain) in the same step
				if _, err := applyCanvasEdit(dc, core.CanvasEdit{Action: "add", Kind: "server", Group: id, Server: e.Server, Name: e.Name, Type: e.Type}); err != nil {
					return "", err
				}
				first = " with DNS server " + e.Server
			}
			// A new gateway starts with the well-known public resolvers; remove any you don't want.
			if len(addDefaultServers(dc.Groups[len(dc.Groups)-1].DNS)) > 0 {
				return fmt.Sprintf("added gateway %d (%s)%s and the default DNS servers (%s); remove any you don't want with --canvas-del server --group %d --server ADDR", id, core.OrDefault(e.VIP, e.VIP6), first, defaultServerList(), id), nil
			}
			if first != "" {
				return fmt.Sprintf("added gateway %d (%s)%s", id, core.OrDefault(e.VIP, e.VIP6), first), nil
			}
			return fmt.Sprintf("added gateway %d (%s); now add a DNS server with --canvas-add server --group %d --server ADDR --name DOMAIN", id, core.OrDefault(e.VIP, e.VIP6), id), nil
		case "pause", "resume":
			g, err := core.FindGroup(dc, e.Group)
			if err != nil {
				return "", err
			}
			scope := core.OrDefault(e.Scope, "node") // this node unless said otherwise
			if scope != "node" && scope != "all" {
				return "", errors.New("--scope must be node (this node only) or all (every node)")
			}
			want := e.Action == "pause"
			flag, where := &g.Paused, "this node"
			if scope == "all" {
				flag, where = &g.PausedAll, "all nodes"
			}
			if *flag == want {
				return fmt.Sprintf("gateway %d is already %s on %s", e.Group, map[bool]string{true: "paused", false: "running"}[want], where), nil
			}
			*flag = want
			if want {
				return fmt.Sprintf("gateway %d paused on %s — it stops serving there; resume it when maintenance is done", e.Group, where), nil
			}
			return fmt.Sprintf("gateway %d resumed on %s", e.Group, where), nil
		case "del":
			g, err := core.FindGroup(dc, e.Group)
			if err != nil {
				return "", err
			}
			kept := dc.Groups[:0]
			for _, x := range dc.Groups {
				if x.GroupID != g.GroupID {
					kept = append(kept, x)
				}
			}
			dc.Groups = kept
			return fmt.Sprintf("deleted gateway %d with all its DNS servers and domains", e.Group), nil
		}
	case "node":
		if e.Action == "prune" { // the entries of nodes that have left the cluster, from one gateway (group) or all (0)
			if e.Members == "" {
				return "", errors.New("the cluster's nodes are not known here, so nothing is taken as having left")
			}
			members := strings.Split(e.Members, ",")
			var did []string
			for i := range dc.Groups {
				g := &dc.Groups[i]
				if e.Group != 0 && g.GroupID != e.Group {
					continue
				}
				var kept []string
				for _, id := range g.ExcludedNodes {
					if core.ContainsStr(members, id) {
						kept = append(kept, id)
					} else {
						did = append(did, fmt.Sprintf("%s from gateway %d", shortID(id), g.GroupID))
					}
				}
				g.ExcludedNodes = kept
			}
			if e.Group != 0 {
				if _, err := core.FindGroup(dc, e.Group); err != nil {
					return "", err
				}
			}
			if len(did) == 0 {
				return "", errNoChange
			}
			return "cleared the entries of nodes that left the cluster: " + strings.Join(did, ", "), nil
		}
		g, err := core.FindGroup(dc, e.Group)
		if err != nil {
			return "", err
		}
		if e.NodeID == "" {
			return "", errors.New("--node is required: the node's address, host name or node ID (see --cluster)")
		}
		who := core.OrDefault(e.Node, e.NodeID)
		out := core.ContainsStr(g.ExcludedNodes, e.NodeID)
		switch e.Action {
		case "del": // removed from the gateway
			if out {
				return fmt.Sprintf("node %s is already removed from gateway %d", who, e.Group), nil
			}
			if e.Members != "" {
				left := 0
				for _, id := range strings.Split(e.Members, ",") {
					if id != e.NodeID && !core.ContainsStr(g.ExcludedNodes, id) {
						left++
					}
				}
				if left == 0 {
					return "", fmt.Errorf("that would leave no node serving gateway %d — pause it on all nodes instead (--canvas-pause gateway --group %d --scope all)", e.Group, e.Group)
				}
			}
			g.ExcludedNodes = append(g.ExcludedNodes, e.NodeID)
			return fmt.Sprintf("node %s removed from gateway %d — it stops serving it and the other nodes carry on", who, e.Group), nil
		case "add": // back in the gateway
			if !out {
				return fmt.Sprintf("node %s is already serving gateway %d", who, e.Group), nil
			}
			kept := g.ExcludedNodes[:0:0]
			for _, id := range g.ExcludedNodes {
				if id != e.NodeID {
					kept = append(kept, id)
				}
			}
			g.ExcludedNodes = kept
			return fmt.Sprintf("node %s added back to gateway %d — it serves it again once its DNS servers answer", who, e.Group), nil
		}
		return "", fmt.Errorf("a node can be added to or removed from a gateway: --canvas-add|--canvas-del node --group N --node NODE")
	case "server":
		g, err := core.FindGroup(dc, e.Group)
		if err != nil {
			return "", err
		}
		if e.Server == "" {
			return "", errors.New("--server is required")
		}
		addr, err := core.NormalizeServer(e.Server)
		if err != nil {
			return "", err
		}
		d := ownDNS(dc, g)
		idx := -1
		for i, s := range d.Servers {
			if n, _ := core.NormalizeServer(s); n == addr {
				idx = i
			}
		}
		switch e.Action {
		case "add":
			if idx >= 0 {
				return "", fmt.Errorf("server %s is already on gateway %d", addr, e.Group)
			}
			d.Servers = append(d.Servers, addr)
			d.ServerQueries[addr] = []core.DNSQuery{}
			if e.Name != "" {
				d.ServerQueries[addr] = []core.DNSQuery{{Name: e.Name, Type: strings.ToUpper(core.OrDefault(e.Type, "A"))}}
			}
			if e.Label != "" && e.Label != "-" {
				setServerName(d, addr, e.Label)
			}
			if e.ServerType != "" || e.Lists != "" {
				if _, err := core.SetServerForward(dc, d, addr, e.ServerType, e.Lists); err != nil {
					d.Servers = d.Servers[:len(d.Servers)-1]
					delete(d.ServerQueries, addr)
					setServerName(d, addr, "")
					return "", err
				}
			}
			if e.Cert != "" {
				if _, err := core.SetServerCert(d, addr, e.Cert); err != nil {
					return "", err // the whole edit is dropped, nothing above is kept
				}
			}
			return fmt.Sprintf("added server %s to gateway %d", addr, e.Group), nil
		case "move":
			if idx < 0 {
				return "", fmt.Errorf("server %s is not on gateway %d", addr, e.Group)
			}
			if e.Pos < 1 {
				return "", errors.New("--to is required: the new place in the row, 1 = leftmost")
			}
			d.Servers = moveTo(d.Servers, idx, e.Pos-1)
			return fmt.Sprintf("moved server %s to place %d of %d", addr, min(e.Pos, len(d.Servers)), len(d.Servers)), nil
		case "set":
			if idx < 0 {
				return "", fmt.Errorf("server %s is not on gateway %d", addr, e.Group)
			}
			if e.Cert != "" {
				msg, err := core.SetServerCert(d, addr, e.Cert)
				if err != nil {
					return "", err
				}
				if e.ServerType == "" && e.Lists == "" && e.Label == "" {
					return msg, nil
				}
			}
			if e.ServerType != "" || e.Lists != "" {
				msg, err := core.SetServerForward(dc, d, addr, e.ServerType, e.Lists)
				if err != nil {
					return "", err
				}
				if e.Label != "" {
					if e.Label == "-" {
						setServerName(d, addr, "")
					} else {
						setServerName(d, addr, e.Label)
					}
					msg += "; name " + map[bool]string{true: "cleared", false: "set"}[e.Label == "-"]
				}
				return msg, nil
			}
			if e.Label == "" {
				return "", errors.New("nothing to change: give --label (a name, or - to clear it), --server-type / --lists, or --cert")
			}
			if e.Label == "-" {
				setServerName(d, addr, "")
				return fmt.Sprintf("server %s: name cleared", addr), nil
			}
			setServerName(d, addr, e.Label)
			return fmt.Sprintf("server %s: now named %q", addr, strings.TrimSpace(e.Label)), nil
		case "pause", "resume":
			if idx < 0 {
				return "", fmt.Errorf("server %s is not on gateway %d", addr, e.Group)
			}
			scope := core.OrDefault(e.Scope, "all") // every node unless said otherwise (what pausing a server always did)
			if scope != "node" && scope != "all" {
				return "", errors.New("--scope must be node (this node only) or all (every node)")
			}
			list, where := &dc.PausedServersHere, "this node"
			if scope == "all" {
				list, where = &d.PausedServers, "all nodes"
			}
			have := core.ContainsStr(*list, addr)
			if e.Action == "pause" {
				if !have && lastServerInService(d, dc.PausedServersHere, addr) && len(d.FallbackServers) == 0 {
					return "", fmt.Errorf("server %s is the last one in service on gateway %d and the gateway has no fallback servers, so pausing it would leave clients unanswered — add a fallback server first", addr, e.Group)
				}
				if !have {
					*list = append(*list, addr)
				}
				return fmt.Sprintf("server %s paused on %s — no queries or probes there until you resume it", addr, where), nil
			}
			kept := []string{}
			for _, p := range *list {
				if p != addr {
					kept = append(kept, p)
				}
			}
			if len(kept) == 0 {
				kept = nil
			}
			*list = kept
			return fmt.Sprintf("server %s resumed on %s", addr, where), nil
		case "del":
			if idx < 0 {
				return "", fmt.Errorf("server %s is not on gateway %d", addr, e.Group)
			}
			n := len(d.QueriesFor(d.Servers[idx]))
			d.Servers = append(d.Servers[:idx], d.Servers[idx+1:]...)
			delete(d.ServerQueries, addr)
			delete(d.ServerForward, addr)
			if len(d.ServerForward) == 0 {
				d.ServerForward = nil
			}
			setServerName(d, addr, "")
			return fmt.Sprintf("deleted server %s and its %d domain(s)", addr, n), nil
		}
	case "fallback":
		g, err := core.FindGroup(dc, e.Group)
		if err != nil {
			return "", err
		}
		if e.Server == "" {
			return "", errors.New("--server is required")
		}
		addr, err := core.NormalizeServer(e.Server)
		if err != nil {
			return "", err
		}
		d := ownDNS(dc, g)
		idx := -1
		for i, s := range d.FallbackServers {
			if n, _ := core.NormalizeServer(s); n == addr {
				idx = i
			}
		}
		switch e.Action {
		case "add":
			if idx >= 0 {
				return "", fmt.Errorf("%s is already a fallback server of gateway %d", addr, e.Group)
			}
			for _, s := range d.Servers {
				if n, _ := core.NormalizeServer(s); n == addr {
					return "", fmt.Errorf("%s is already a normal server of gateway %d", addr, e.Group)
				}
			}
			d.FallbackServers = append(d.FallbackServers, addr)
			if e.Cert != "" {
				if _, err := core.SetServerCert(d, addr, e.Cert); err != nil {
					return "", err
				}
			}
			return fmt.Sprintf("added fallback server %s to gateway %d (used only while every other server is down)", addr, e.Group), nil
		case "set":
			if idx < 0 {
				return "", fmt.Errorf("%s is not a fallback server of gateway %d", addr, e.Group)
			}
			if e.Cert == "" {
				return "", errors.New("nothing to change: a fallback server has only --cert check|none|NAME")
			}
			return core.SetServerCert(d, addr, e.Cert)
		case "del":
			if idx < 0 {
				return "", fmt.Errorf("%s is not a fallback server of gateway %d", addr, e.Group)
			}
			d.FallbackServers = append(d.FallbackServers[:idx], d.FallbackServers[idx+1:]...)
			if len(d.FallbackServers) == 0 {
				d.FallbackServers = nil
			}
			return fmt.Sprintf("removed fallback server %s", addr), nil
		}
	case "anycast":
		g, err := core.FindGroup(dc, e.Group)
		if err != nil {
			return "", err
		}
		if e.Address == "" {
			return "", errors.New("--address is required")
		}
		addr, err := core.NormalizeAnycast(e.Address)
		if err != nil {
			return "", err
		}
		idx := -1
		for i, a := range g.ExtraVIPs {
			if n, _ := core.NormalizeAnycast(a); n == addr {
				idx = i
			}
		}
		switch e.Action {
		case "add":
			if idx >= 0 {
				return "", fmt.Errorf("anycast address %s is already on gateway %d", addr, e.Group)
			}
			g.ExtraVIPs = append(g.ExtraVIPs, addr)
			return fmt.Sprintf("added anycast address %s to gateway %d", addr, e.Group), nil
		case "move":
			if idx < 0 {
				return "", fmt.Errorf("anycast address %s is not on gateway %d", addr, e.Group)
			}
			if e.Pos < 1 {
				return "", errors.New("--to is required: the new place in the list, 1 = top")
			}
			g.ExtraVIPs = moveTo(g.ExtraVIPs, idx, e.Pos-1)
			return fmt.Sprintf("moved anycast address %s to place %d of %d", addr, min(e.Pos, len(g.ExtraVIPs)), len(g.ExtraVIPs)), nil
		case "pause", "resume":
			if idx < 0 {
				return "", fmt.Errorf("anycast address %s is not on gateway %d", addr, e.Group)
			}
			if e.Scope != "node" && e.Scope != "all" {
				return "", errors.New("--scope node|all is required: pause on this node only, or on every node")
			}
			list, where := &g.PausedVIPsHere, "this node"
			if e.Scope == "all" {
				list, where = &g.PausedVIPs, "all nodes"
			}
			have := core.ContainsStr(*list, addr)
			if e.Action == "pause" {
				if have {
					return fmt.Sprintf("anycast address %s is already paused on %s", addr, where), nil
				}
				*list = append(*list, addr)
				return fmt.Sprintf("anycast address %s paused on %s — it is withdrawn there until you resume it", addr, where), nil
			}
			if !have {
				return fmt.Sprintf("anycast address %s is not paused on %s", addr, where), nil
			}
			kept := []string{}
			for _, p := range *list {
				if p != addr {
					kept = append(kept, p)
				}
			}
			if len(kept) == 0 {
				kept = nil
			}
			*list = kept
			return fmt.Sprintf("anycast address %s resumed on %s", addr, where), nil
		case "del":
			if idx < 0 {
				return "", fmt.Errorf("anycast address %s is not on gateway %d", addr, e.Group)
			}
			g.ExtraVIPs = append(g.ExtraVIPs[:idx], g.ExtraVIPs[idx+1:]...)
			return fmt.Sprintf("removed anycast address %s from gateway %d", addr, e.Group), nil
		}
	case "domain":
		g, err := core.FindGroup(dc, e.Group)
		if err != nil {
			return "", err
		}
		addr, err := core.NormalizeServer(e.Server)
		if err != nil || e.Server == "" {
			return "", errors.New("--server is required (the server the domain belongs to)")
		}
		if e.Name == "" {
			return "", errors.New("--name is required (the domain, e.g. google.com)")
		}
		d := ownDNS(dc, g)
		found := false
		for _, s := range d.Servers {
			if n, _ := core.NormalizeServer(s); n == addr {
				found = true
			}
		}
		if !found {
			return "", fmt.Errorf("server %s is not on gateway %d", addr, e.Group)
		}
		typ := strings.ToUpper(core.OrDefault(e.Type, "A"))
		list, ok := d.ServerQueries[addr]
		if !ok {
			list = append([]core.DNSQuery{}, d.Queries...)
		}
		switch e.Action {
		case "pause", "resume":
			if e.Scope != "node" && e.Scope != "all" {
				return "", errors.New("--scope is required: node (this node only) or all (every node)")
			}
			var q *core.DNSQuery
			for i := range list {
				if strings.EqualFold(list[i].Name, e.Name) && (e.Type == "" || list[i].Type == typ) {
					q = &list[i]
					break
				}
			}
			if q == nil {
				return "", fmt.Errorf("%s is not tested on %s", e.Name, addr)
			}
			key := core.QueryKey(addr, q.Name, q.Type)
			pl, where := &dc.PausedQueriesHere, "this node"
			if e.Scope == "all" {
				pl, where = &d.PausedQueries, "all nodes"
			}
			if e.Action == "pause" {
				if core.ContainsStr(*pl, key) {
					return "", fmt.Errorf("%s is already paused on %s", e.Name, where)
				}
				*pl = append(*pl, key)
				return fmt.Sprintf("%s paused on %s for server %s — not asked until resumed", q.Name, where, addr), nil
			}
			if !core.ContainsStr(*pl, key) {
				return "", fmt.Errorf("%s is not paused on %s", e.Name, where)
			}
			kept := []string{}
			for _, p := range *pl {
				if p != key {
					kept = append(kept, p)
				}
			}
			if len(kept) == 0 {
				kept = nil
			}
			*pl = kept
			return fmt.Sprintf("%s resumed on %s for server %s", q.Name, where, addr), nil
		case "set": // a test renamed or given another record type, in its place; its pauses follow it
			at := -1
			for i, q := range list {
				if strings.EqualFold(q.Name, e.Name) && (e.Type == "" || q.Type == typ) {
					at = i
					break
				}
			}
			if at < 0 {
				return "", fmt.Errorf("%s is not tested on %s", e.Name, addr)
			}
			old := list[at]
			nu := core.DNSQuery{Name: core.OrDefault(strings.TrimSpace(e.NewName), old.Name), Type: strings.ToUpper(core.OrDefault(strings.TrimSpace(e.NewType), old.Type))}
			if _, ok := core.Qtypes[nu.Type]; !ok {
				return "", fmt.Errorf("record type %q: use A, AAAA, NS, MX, TXT, SOA, CNAME, PTR or SRV", nu.Type)
			}
			if nu == old {
				return "", errNoChange
			}
			for i, q := range list {
				if i != at && strings.EqualFold(q.Name, nu.Name) && q.Type == nu.Type {
					return "", fmt.Errorf("%s/%s is already tested on %s", nu.Name, nu.Type, addr)
				}
			}
			list = append([]core.DNSQuery(nil), list...)
			list[at] = nu
			d.ServerQueries[addr] = list
			ok, nk := core.QueryKey(addr, old.Name, old.Type), core.QueryKey(addr, nu.Name, nu.Type)
			for _, pl := range []*[]string{&d.PausedQueries, &dc.PausedQueriesHere} {
				for i, k := range *pl {
					if k == ok {
						(*pl)[i] = nk
					}
				}
			}
			return fmt.Sprintf("server %s: the %s/%s test is now %s/%s", addr, old.Name, old.Type, nu.Name, nu.Type), nil
		case "add":
			for _, q := range list {
				if strings.EqualFold(q.Name, e.Name) && q.Type == typ {
					return "", fmt.Errorf("%s/%s is already tested on %s", e.Name, typ, addr)
				}
			}
			d.ServerQueries[addr] = append(list, core.DNSQuery{Name: e.Name, Type: typ})
			return fmt.Sprintf("server %s will now also be tested with %s/%s", addr, e.Name, typ), nil
		case "move":
			if e.Pos < 1 {
				return "", errors.New("--to is required: the new place under the server, 1 = top")
			}
			at := -1
			for i, q := range list {
				if strings.EqualFold(q.Name, e.Name) && (e.Type == "" || q.Type == typ) {
					at = i
					break
				}
			}
			if at < 0 {
				return "", fmt.Errorf("%s is not tested on %s", e.Name, addr)
			}
			d.ServerQueries[addr] = moveTo(list, at, e.Pos-1)
			return fmt.Sprintf("moved the %s test to place %d of %d under server %s", e.Name, min(e.Pos, len(list)), len(list), addr), nil
		case "del":
			var kept []core.DNSQuery
			for _, q := range list {
				if !(strings.EqualFold(q.Name, e.Name) && (e.Type == "" || q.Type == typ)) {
					kept = append(kept, q)
				}
			}
			if len(kept) == len(list) {
				return "", fmt.Errorf("%s is not tested on %s", e.Name, addr)
			}
			if kept == nil {
				kept = []core.DNSQuery{}
			}
			d.ServerQueries[addr] = kept
			return fmt.Sprintf("deleted the %s test from server %s", e.Name, addr), nil
		}
	}
	return "", fmt.Errorf("unknown canvas edit %q %q (use add, del or move with gateway, server, domain or anycast)", e.Action, e.Kind)
}

// CanvasEdit applies one edit to the saved configuration.
func (m *Mgmt) CanvasEdit(e core.CanvasEdit, actor string) (string, error) {
	dc, _, err := m.LiveConfig()
	if err != nil {
		return "", err
	}
	if e.Action == "add" && e.Kind == "server" && e.Name == "" {
		return "", errors.New("a DNS server needs at least one domain to test it with: add --name example.com")
	}
	if e.Kind == "node" && e.Action == "prune" {
		var ids []string
		if m.cl != nil {
			for _, p := range m.cl.View().Peers {
				if p.NodeID != "" {
					ids = append(ids, p.NodeID)
				}
			}
		}
		e.Members = strings.Join(ids, ",")
	} else if e.Kind == "node" {
		if err := m.resolveNode(dc, &e); err != nil {
			return "", err
		}
	}
	reg := core.PlanServerRegistration(dc, e)
	known := cluster.GroupIDSet(dc)
	msg, err := applyCanvasEdit(dc, e)
	if errors.Is(err, errNoChange) {
		return "nothing to change", nil
	}
	if err != nil {
		return "", err
	}
	m.HoldBackFromNewGateways(dc, known)
	if err := m.PutConfig(dc, actor, "canvas: "+e.Action+" "+e.Kind); err != nil {
		return "", err
	}
	if reg != nil {
		note, _ := m.registerServerName(reg, actor)
		msg += "; " + note
	}
	return msg, nil
}

// pausedWhere words a pause scope: "all nodes" or "this node".
func pausedWhere(scope string) string {
	if scope == "all" {
		return "all nodes"
	}
	return "this node"
}

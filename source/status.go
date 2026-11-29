package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"dnsdir/internal/core"
)

// StatusServer answers JSON-line commands on a Unix socket:
//
//	{"cmd":"snapshot"}   neighbor/gateway table
//	{"cmd":"assert-agc"} directed failover onto this node
//	{"cmd":"dns"}        upstream pool state (latency ranking)
//
// Anything that changes state or exposes configuration (assert-agc and every
// management command such as versions.restore or tls.install) is accepted
// only from root (SO_PEERCRED); the read-only snapshot/dns views stay open to
// local users as before.
type StatusServer struct {
	path   string
	sup    *core.Supervisor
	mg     *Mgmt
	alerts *AlertEngine // /metrics counts the open alerts
	l      net.Listener
	up     *core.UpTracker
	stop   chan struct{}
}

func NewStatusServer(path string, sup *core.Supervisor) *StatusServer {
	return &StatusServer{path: path, sup: sup, up: core.NewUpTracker()}
}

// peerCred returns the uid and a printable name of the process on the other
// end of a unix connection.
func peerCred(c net.Conn) (uint32, string, error) {
	uc, ok := c.(*net.UnixConn)
	if !ok {
		return 0, "", errors.New("not a unix connection")
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return 0, "", err
	}
	var cred *syscall.Ucred
	var serr error
	if err := raw.Control(func(fd uintptr) {
		cred, serr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil {
		return 0, "", err
	}
	if serr != nil {
		return 0, "", serr
	}
	name := "uid " + strconv.Itoa(int(cred.Uid))
	if u, err := user.LookupId(name[4:]); err == nil {
		name = u.Username
	}
	return cred.Uid, "cli:" + name, nil
}

// privileged reports whether the connection may run state-changing commands.
func privileged(uid uint32) bool { return uid == 0 || int(uid) == os.Geteuid() }

func (s *StatusServer) Start() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	os.Remove(s.path)
	l, err := net.Listen("unix", s.path)
	if err != nil {
		return err
	}
	s.l = l
	s.stop = make(chan struct{})
	go s.sampleUptime(s.stop)
	go core.Hoststats.Run(s.stop)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go s.handle(c)
		}
	}()
	core.Debugf("Status socket listening at %s", s.path)
	return nil
}

// sampleUptime looks at the topology picture every few seconds so the uptimes notice an
// outage even when nobody has the page open.
func (s *StatusServer) sampleUptime(stop chan struct{}) {
	t := time.NewTicker(core.UpSampleEvery)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			// every pass is also one availability sample for the gateways' history (idle and paused say nothing)
			for _, g := range s.CanvasGroups() {
				switch g.Status {
				case "ok", "warn":
					core.Srvhist.Series(core.GwKey(g.GroupID)).Avail(true)
				case "bad":
					core.Srvhist.Series(core.GwKey(g.GroupID)).Avail(false)
				}
			}
		}
	}
}

func (s *StatusServer) Stop() {
	if s.stop != nil {
		close(s.stop)
		s.stop = nil
	}
	if s.l != nil {
		s.l.Close()
		os.Remove(s.path)
	}
}

func (s *StatusServer) handle(c net.Conn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(60 * time.Second)) // uploads can be large
	line, err := bufio.NewReaderSize(c, 1<<20).ReadBytes('\n')
	if err != nil && len(line) == 0 {
		return
	}
	c.SetDeadline(time.Now().Add(150 * time.Second)) // joins/syncs talk to peers
	var req struct {
		Cmd  string          `json:"cmd"`
		Args json.RawMessage `json:"args"`
	}
	if json.Unmarshal(line, &req) != nil || req.Cmd == "" {
		req.Cmd = "snapshot"
	}
	uid, actor, credErr := peerCred(c)
	allowed := credErr == nil && privileged(uid)
	var res map[string]any
	switch req.Cmd {
	case "snapshot":
		res = map[string]any{"ok": true, "data": s.Snapshot(), "names": s.IPNames()}
	case "dns":
		res = s.DNSStatus()
	case "canvas":
		res = s.canvasView()
	case "assert-agc":
		if !allowed {
			res = denied()
		} else {
			res = s.AssertAGC()
		}
	default:
		switch {
		case !strings.Contains(req.Cmd, "."):
			res = map[string]any{"ok": false, "error": "Unknown command: " + req.Cmd}
		case !allowed:
			res = denied()
		case s.mg == nil:
			res = map[string]any{"ok": false, "error": "management is not available"}
		default:
			data, err := s.mg.Op(req.Cmd, req.Args, actor)
			if err != nil {
				res = map[string]any{"ok": false, "error": err.Error(), "data": data}
			} else {
				res = map[string]any{"ok": true, "data": data}
			}
		}
	}
	b, _ := json.Marshal(res)
	c.Write(append(b, '\n'))
}

// Sup is the supervisor of the engines (StatusHost).
func (s *StatusServer) Sup() *core.Supervisor { return s.sup }

func (s *StatusServer) Snapshot() []core.SnapshotRow {
	rows := []core.SnapshotRow{}
	for _, e := range s.sup.EngineList() {
		rows = append(rows, e.Snapshot()...)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.GroupID != b.GroupID {
			return a.GroupID < b.GroupID
		}
		if a.AF != b.AF {
			return a.AF < b.AF
		}
		return a.PeerIP < b.PeerIP
	})
	return rows
}

func (s *StatusServer) AssertAGC() map[string]any {
	var msgs []string
	for _, e := range s.sup.EngineList() {
		e.Mu.Lock()
		msgs = append(msgs, e.AssertAGCLocked())
		e.Mu.Unlock()
	}
	if len(msgs) == 0 {
		return map[string]any{"ok": false, "error": "No engines running"}
	}
	return map[string]any{"ok": true, "messages": msgs}
}

// ipNames maps the addresses of the cluster's nodes (as the Gateways page lists them) to the nodes' names.
func (s *StatusServer) IPNames() map[string]string {
	if s.mg == nil || s.mg.cl == nil {
		host, _ := os.Hostname()
		out := map[string]string{}
		for _, r := range s.Snapshot() {
			if r.Local && r.PeerIP != "" {
				out[core.NormIP(r.PeerIP)] = host
			}
		}
		return out
	}
	return core.NodeNamesByIP(s.mg.cl.View().Peers)
}

func (s *StatusServer) DNSStatus() map[string]any {
	pools := s.sup.PoolList()
	if len(pools) == 0 {
		return map[string]any{"ok": false, "error": "there is no gateway, so there is no DNS proxy (draw one on the Topology page)"}
	}
	listeners := []string{}
	for _, r := range s.Snapshot() {
		if r.Local && r.DNSUp {
			vip := r.VIP4
			if r.AF == "v6" {
				vip = r.VIP6
			}
			listeners = append(listeners, "group "+core.Itoa(r.GroupID)+" "+
				strings.SplitN(vip, "/", 2)[0]+":"+core.Itoa(s.sup.DnsFor(r.GroupID).ListenPort))
		}
	}
	listeners = append(listeners, s.sup.LocalListenerNames()...)
	var total, answered, servfail uint64
	var list []map[string]any
	for _, pi := range pools {
		total += pi.Pool.Queries.Load()
		answered += pi.Pool.Answered.Load()
		servfail += pi.Pool.Failed.Load()
		probes := 0
		for _, sv := range pi.Cfg.Servers {
			probes += len(pi.Cfg.QueriesFor(sv))
		}
		name := ""
		if pi.Key != 0 {
			name = s.sup.GroupName(pi.Key)
		}
		list = append(list, map[string]any{
			"key": pi.Key, "name": name, "groups": pi.Groups, "servers": s.namedServers(pi), "using_fallback": pi.Pool.UsingFallback(),
			"down_percent": pi.Cfg.DownPercent, "probes": probes,
			"queries": pi.Pool.Queries.Load(), "answered": pi.Pool.Answered.Load(),
			"servfail": pi.Pool.Failed.Load(),
			"ecs":      pi.Cfg.ECS, "ecs_sent": pi.Pool.ECSSent.Load(),
			"allowed_clients": len(pi.Cfg.AllowedClients), "client_limits": len(pi.Cfg.ClientLimits), "client_rate": pi.Cfg.ClientRate, "client_burst": int(core.EffectiveBurst(pi.Cfg.ClientRate, pi.Cfg.ClientBurst)),
			"client_action": core.OrDefault(pi.Cfg.ClientAction, core.ActDrop), "denied": pi.Pool.Denied.Load(), "limited": pi.Pool.Limited.Load(),
			"domain_limits": pi.Pool.Dlim.Rows(), "domain_limited": pi.Pool.DomainLimited.Load(),
			"any_action": core.OrDefault(pi.Cfg.AnyAction, core.AnyHINFO), "any_answered": pi.Pool.AnyAnswered.Load(),
			"max_udp_size": pi.Cfg.MaxUDP(), "udp_truncated": pi.Pool.UDPTruncated.Load(),
			"client_byte_rate": pi.Cfg.ClientByteRate, "byte_limited": pi.Pool.ByteLimited.Load(),
			"udp_global_qps": pi.Cfg.UDPGlobalQPS, "udp_global_bytes": pi.Cfg.UDPGlobalBytes, "global_limited": pi.Pool.GlobalLimited.Load(),
			"cache":    pi.Pool.Cache.Stats(),
			"fastlane": pi.Pool.Fl.Stats(),
			"dot_port": pi.Cfg.DoTPort, "doh_port": pi.Cfg.DoHPort, "spread": pi.Cfg.Spread, "spread_band": pi.Cfg.SpreadBand,
		})
	}
	first := list[0]
	return map[string]any{"ok": true, "data": map[string]any{
		"servers":      first["servers"],
		"pools":        list,
		"listeners":    listeners,
		"queries":      total,
		"answered":     answered,
		"servfail":     servfail,
		"down_percent": first["down_percent"],
		"probes":       first["probes"],
	}}
}

// namedServers is the pool's servers with the names given on the Topology page (Configure ▸ DNS ▸ server names).  The pool
// itself runs without them (a rename must not restart it), so they come from the full configuration.
func (s *StatusServer) namedServers(pi core.PoolInfo) []core.ServerStat {
	sv := pi.Pool.Snapshot()
	names := s.sup.ServerNames(pi.Key)
	for i := range sv {
		sv[i].Name = names[sv[i].Addr]
	}
	return sv
}

func denied() map[string]any {
	return map[string]any{"ok": false, "error": "permission denied: this command must be run as root (try sudo)"}
}

// statusRequest is the CLI side.
func statusRequest(path string, cmd map[string]any) (map[string]any, error) {
	return core.StatusRequestTimeout(path, cmd, 5*time.Second)
}

package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

// Op is the single entry point the CLI uses (through the status socket) for
// everything in the management layer.  The web GUI calls the same Mgmt
// methods directly, so both front ends behave identically.
func (m *Mgmt) Op(cmd string, raw json.RawMessage, actor string) (any, error) {
	if strings.HasPrefix(cmd, "backup.") {
		return m.backupOp(cmd, raw, actor)
	}
	if strings.HasPrefix(cmd, "alerts.") {
		return m.alertsOp(cmd, raw, actor)
	}
	var a struct {
		ID       string                     `json:"id"`
		A        string                     `json:"a"`
		B        string                     `json:"b"`
		Note     string                     `json:"note"`
		Config   string                     `json:"config"`
		CertPEM  string                     `json:"cert_pem"`
		KeyPEM   string                     `json:"key_pem"`
		CN       string                     `json:"cn"`
		DNS      []string                   `json:"dns"`
		IPs      []string                   `json:"ips"`
		Code     string                     `json:"code"`
		Addr     string                     `json:"addr"`
		Nodes    []string                   `json:"nodes"`
		Force    bool                       `json:"force"`
		Enabled  bool                       `json:"enabled"`
		Repo     string                     `json:"repo"`
		DataB64  string                     `json:"data"`
		Limit    int                        `json:"limit"`
		CPool    string                     `json:"pool"` // cache.list, cache.entry: which pool (text: it arrives in a URL)
		CDir     string                     `json:"dir"`
		CID      string                     `json:"id_key"`
		CFind    string                     `json:"find"`
		CLimit   string                     `json:"max"`
		Items    []core.CacheTarget         `json:"items"`
		CType    string                     `json:"type"` // cache.add: the record type
		Hostname string                     `json:"hostname"`
		LogLevel string                     `json:"level"`
		LogText  string                     `json:"q"`
		LogSince string                     `json:"since"`
		LogN     string                     `json:"n"`
		QFrom    string                     `json:"from"`
		QTo      string                     `json:"to"`
		QRcode   string                     `json:"rcode"`
		QClient  string                     `json:"client"`
		NetKind  string                     `json:"kind"`
		QDomain  string                     `json:"domain"`
		QName    string                     `json:"name"`
		QOld     string                     `json:"old"`
		QCMatch  string                     `json:"cmatch"`
		QGW      string                     `json:"gw"` // qstats.cluster: only the nodes of this gateway (group number)
		QDMatch  string                     `json:"dmatch"`
		QProto   string                     `json:"proto"`
		Lookup   string                     `json:"lookup"`
		Paused   bool                       `json:"paused"`
		User     string                     `json:"username"`
		Password string                     `json:"password"`
		Expires  int64                      `json:"expires"`
		ReadOnly bool                       `json:"read_only"`
		Iface    string                     `json:"iface"`
		Filter   string                     `json:"filter"`
		Seconds  int                        `json:"seconds"`
		Group    int                        `json:"group"`
		Task     *core.SchedTask            `json:"task"`
		ACME     *core.ACMESettings         `json:"acme"`
		ACMERegs map[string]core.AcmeDNSReg `json:"regs"`
		All      bool                       `json:"all"`       // schedule.run: on every node of the task
		Queue    bool                       `json:"queue"`     // schedule.run: wait for the running job instead of refusing
		DelaySec int                        `json:"delay_sec"` // schedule.run with queue: not before this many seconds
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &a); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
	}
	switch cmd {
	case "tshoot.node":
		b, err := m.TshootNode(a.Enabled, actor)
		return map[string]any{"tgz": b}, err
	case "tshoot.cluster":
		b, err := m.TshootCluster(a.Enabled, actor)
		return map[string]any{"tgz": b}, err
	case "vmac.test":
		return m.VmacTest(a.Group)
	case "canvas.edit":
		var e core.CanvasEdit
		if err := json.Unmarshal(raw, &e); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		msg, err := m.CanvasEdit(e, actor)
		if err != nil {
			return nil, err
		}
		return map[string]string{"message": msg}, nil
	// configuration history
	case "versions.list":
		return m.VersionsList(), nil
	case "versions.get":
		meta, cfg, err := m.VersionGet(a.ID)
		return map[string]any{"meta": meta, "config": cfg}, err
	case "versions.diff":
		return m.VersionDiff(a.A, a.B)
	case "versions.snapshot":
		return m.VersionSnapshot(a.Note, actor)
	case "versions.restore":
		dc, err := m.VersionRestore(a.ID, actor)
		return map[string]any{"config": dc}, err
	case "versions.export":
		_, cfg, err := m.VersionGet(a.ID)
		return map[string]any{"config": cfg}, err
	case "config.import":
		dc, err := m.ConfigImport([]byte(a.Config), actor, a.Note)
		return map[string]any{"config": dc}, err

	// certificate
	case "tls.status":
		return m.certs.Status(), nil
	case "tls.install":
		info, warns, err := m.TLSInstall(a.CertPEM, a.KeyPEM, actor)
		return map[string]any{"info": info, "warnings": warns}, err
	case "tls.csr":
		csr, err := m.certs.GenerateCSR(a.CN, a.DNS, a.IPs)
		return map[string]any{"csr": csr}, err
	case "tls.revert":
		info, err := m.TLSRevert(actor)
		return info, err
	case "tls.regenerate":
		return m.certs.Regenerate(actor)
	case "dnstls.status":
		return m.dnscerts.Status(), nil
	case "dnstls.install":
		info, warns, err := m.DNSTLSInstall(a.CertPEM, a.KeyPEM, actor)
		return map[string]any{"info": info, "warnings": warns}, err
	case "dnstls.csr":
		csr, err := m.dnscerts.GenerateCSR(a.CN, a.DNS, a.IPs)
		return map[string]any{"csr": csr}, err
	case "dnstls.revert":
		return m.DNSTLSRevert(actor)
	case "acme.status":
		return m.acme.Status(), nil
	case "acme.set":
		if a.ACME == nil {
			return nil, errors.New("no settings given")
		}
		return m.ACMESet(*a.ACME, actor)
	case "acme.export":
		return m.acme.ExportRegs(), nil
	case "acme.import":
		if a.ACMERegs == nil {
			return nil, errors.New("no credentials given")
		}
		return m.ACMEImport(a.ACMERegs, actor)
	case "acme.go":
		if a.ACME == nil {
			return nil, errors.New("no settings given")
		}
		return m.ACMEGo(*a.ACME, actor)
	case "acme.register":
		return m.ACMERegister(actor)
	case "acme.check":
		return m.ACMECheck(actor)
	case "acme.request":
		return m.ACMERequest(actor)

	// cluster
	case "cluster.status":
		return m.cl.View(), nil
	case "cluster.token":
		code, exp, err := m.cl.MintJoinCode(actor)
		return map[string]any{"code": code, "expires": exp}, err
	case "cluster.join":
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		err := m.cl.Join(ctx, a.Code, actor)
		return m.cl.View(), err
	case "cluster.promote":
		snap, err := m.cl.Promote(actor)
		return map[string]any{"epoch": snap.Epoch, "primary": snap.PrimaryAddr}, err
	case "cluster.remove":
		err := m.cl.RemovePeer(a.Addr, actor)
		return m.cl.View(), err
	case "cluster.delete":
		err := m.cl.DeletePeer(a.Addr, actor)
		return m.cl.View(), err
	case "cluster.unremove":
		err := m.cl.UnremovePeer(a.Addr, actor)
		return m.cl.View(), err
	case "cluster.leave":
		err := m.cl.Leave(actor)
		return m.cl.View(), err
	case "cluster.sync":
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		err := m.cl.SyncOnce(ctx)
		return m.cl.View(), err

	// SNMP
	case "snmp.status":
		dc, _, err := m.LiveConfig()
		if err != nil {
			return nil, err
		}
		return core.SnmpStatus(dc.SnmpSettings()), nil

	// LLDP (Configure ▸ Settings ▸ General ▸ Neighbor discovery)
	case "lldp.status":
		dc, _, err := m.LiveConfig()
		if err != nil {
			return nil, err
		}
		return core.LldpStatus(dc.DNS.LLDP), nil
	case "lldp.set":
		if err := m.LLDPSet(a.Enabled, actor); err != nil {
			return nil, err
		}
		return map[string]any{"enabled": a.Enabled}, nil

	// bgp
	case "bgp.status":
		return m.BGPStatus()
	case "bgp.set":
		var c core.BGPConfig
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		if err := m.BGPSet(c, actor); err != nil {
			return nil, err
		}
		return m.BGPStatus()
	case "bgp.operate":
		var o core.BGPOperateArgs
		if err := json.Unmarshal(raw, &o); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		if err := m.BGPOperate(o, actor); err != nil {
			return nil, err
		}
		return m.BGPStatus()
	// ospf
	case "ospf.status":
		return m.OSPFStatus()
	case "ospf.set":
		var c core.OSPFConfig
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		if err := m.OSPFSet(c, actor); err != nil {
			return nil, err
		}
		return m.OSPFStatus()
	case "ospf.operate":
		var o core.OSPFOperateArgs
		if err := json.Unmarshal(raw, &o); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		if err := m.OSPFOperate(o, actor); err != nil {
			return nil, err
		}
		return m.OSPFStatus()
	// syslog forwarding
	case "syslog.status":
		return m.SyslogStatus()
	case "syslog.set":
		var c core.SyslogConfig
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		if err := m.SyslogSet(c, actor); err != nil {
			return nil, err
		}
		return m.SyslogStatus()
	case "syslog.test":
		st, err := core.SysSink.SendTest(actor)
		if err != nil {
			return nil, err
		}
		return st, nil
	// DNS registration
	case "dnsreg.status":
		return m.DNSRegState()
	case "dnsreg.set":
		var c core.DNSRegConfig
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		if err := m.DNSRegSet(c, actor); err != nil {
			return nil, err
		}
		return m.DNSRegState()
	case "dnsreg.now", "dnsreg.remove":
		return m.DNSRegRun(cmd == "dnsreg.remove", actor)
	// log
	case "log.read", "log.view":
		q, err := core.LogQueryFromArgs(a.LogLevel, a.LogText, a.LogSince, a.LogN)
		if err != nil {
			return nil, err
		}
		if cmd == "log.view" && (q.Limit == 0 || q.Limit > core.LogReadMax) {
			q.Limit = core.LogReadMax // the GUI never gets more than this in one reply
		}
		return core.ReadLog(q)
	// query statistics
	case "qstats.get":
		from, to, err := core.QstatsRange(a.QFrom, a.QTo)
		if err != nil {
			return nil, err
		}
		f, err := core.QstatsFilter(a.QRcode, a.QClient, a.QDomain)
		if err != nil {
			return nil, err
		}
		f = f.WithMatch(a.QCMatch, a.QDMatch)
		if f, err = f.WithProto(a.QProto); err != nil {
			return nil, err
		}
		return core.Qstats.Query(from, to, f), nil
	// the same for the whole cluster: every node's numbers added together (Node menu ▸ Cluster, --stats --all-nodes)
	// packet capture: this node's Capture page, a timed capture (also what each node runs for the cluster-wide one), and
	// the capture on every node at once
	case "capture.interfaces":
		return m.captureInterfaces(), nil
	case "capture.start":
		return map[string]any{"started": true}, m.CaptureStart(a.Iface, a.Filter, actor)
	case "capture.stop":
		m.CaptureStop()
		return map[string]any{"stopped": true}, nil
	case "capture.clear":
		m.CaptureClear()
		return map[string]any{"cleared": true}, nil
	case "capture.packets":
		since, _ := strconv.ParseInt(a.LogSince, 10, 64)
		return m.capture.Since(since, 3000), nil
	case "capture.run":
		return m.CaptureRun(context.Background(), a.Iface, a.Filter, a.Seconds, actor)
	case "capture.job.start":
		return m.CaptureJobStart(a.ID, a.Iface, a.Filter, a.Seconds, actor)
	case "capture.job.get":
		return m.CaptureJobGet(a.ID)
	case "capture.cluster.start":
		gid := 0
		if strings.TrimSpace(a.QGW) != "" {
			var err error
			if gid, err = strconv.Atoi(strings.TrimSpace(a.QGW)); err != nil || gid < 1 {
				return nil, errors.New("bad gateway number")
			}
		}
		return m.CaptureClusterStart(a.Iface, a.Filter, a.Seconds, gid, actor)
	case "capture.cluster.bundle":
		b, err := m.CaptureClusterBundle()
		return map[string]any{"tgz": b}, err
	case "capture.cluster.status":
		if j := m.CaptureClusterStatus(); j != nil {
			return j, nil
		}
		return map[string]any{"none": true}, nil
	// clear this node's statistics, and the file they were saved to
	case "qstats.clear":
		core.Qstats.Clear()
		if err := core.SavePersisted(m.stateDir); err != nil {
			core.Warnf("statistics: saving after clear: %v", err)
		}
		core.Warnf("statistics: %q cleared the statistics of this node", actor)
		return map[string]any{"cleared": true}, nil
	// the same on every node of the cluster
	case "qstats.clear.cluster":
		parts, infos := cluster.ClusterGatherReq(context.Background(), m.cl, core.ProxyReq{User: actor, Method: "POST", Path: "/api/qstats/clear", CT: "application/json", Body: []byte("{}")}, cluster.ClusterStatsTimeout,
			func() (*struct{ Cleared bool }, error) {
				core.Qstats.Clear()
				if err := core.SavePersisted(m.stateDir); err != nil {
					core.Warnf("statistics: saving after clear: %v", err)
				}
				core.Warnf("statistics: %q cleared the statistics of this node", actor)
				return &struct{ Cleared bool }{true}, nil
			})
		if len(parts) == 0 {
			return nil, errors.New("no node answered")
		}
		return map[string]any{"cleared": true, "nodes": infos}, nil
	// nmap of a client
	case "scan.start":
		return core.ScanStart(a.QClient, actor)
	case "schedule.status":
		return m.sched.Status(), nil
	case "schedule.set":
		if a.Task == nil {
			return nil, errors.New("no task given")
		}
		return m.SchedSet(*a.Task, actor)
	case "schedule.del":
		return map[string]any{"deleted": true}, m.SchedDel(a.ID, actor)
	case "schedule.run":
		if a.All {
			return m.SchedRunAll(a.ID, actor)
		}
		if a.Queue {
			if a.DelaySec < 0 || a.DelaySec > 3600 {
				return nil, errors.New("delay_sec must be 0 to 3600")
			}
			if err := m.sched.RunQueued(a.ID, actor, time.Duration(a.DelaySec)*time.Second); err != nil {
				return nil, err
			}
			return map[string]any{"queued": true}, nil
		}
		if err := m.sched.RunNow(a.ID, actor); err != nil {
			return nil, err
		}
		return map[string]any{"started": true}, nil
	case "dns.lookup.full":
		return core.QueryFull(a.Lookup)
	// looking into the answer cache (Operate ▸ DNS Cache, --cache-show) and deleting from it
	case "cache.list", "cache.entry":
		if m.cacheSrc == nil {
			return nil, errors.New("the cache is not available on this node")
		}
		if a.CPool == "" {
			return map[string]any{"pools": m.cacheSrc.CachePools()}, nil
		}
		pool, err := strconv.Atoi(a.CPool)
		if err != nil {
			return nil, errors.New("pool must be a number")
		}
		if cmd == "cache.entry" {
			return m.cacheSrc.CacheEntry(pool, a.CID)
		}
		limit, _ := strconv.Atoi(a.CLimit)
		return m.cacheSrc.CacheList(pool, a.CDir, a.CFind, limit)
	case "cache.add":
		return m.cacheAdd(a.CPool, a.QName, a.CType, actor)
	case "cache.add.cluster":
		if _, _, err := core.CacheQuestion(a.QName, a.CType); err != nil {
			return nil, err
		}
		body, _ := json.Marshal(map[string]string{"pool": a.CPool, "name": a.QName, "type": a.CType})
		parts, infos := cluster.ClusterGatherReq(context.Background(), m.cl, core.ProxyReq{User: actor, Method: "POST", Path: "/api/cache/add-node", CT: "application/json", Body: body}, cluster.ClusterStatsTimeout,
			func() (*core.CacheAdded, error) {
				r, err := m.cacheAdd(a.CPool, a.QName, a.CType, actor)
				return &r, err
			})
		added := 0
		for _, p := range parts {
			if p.R != nil {
				added++
			}
		}
		// a node that does not serve this pool has nothing to add it to: that is not a failure
		skipped := false
		for i := range infos {
			if strings.Contains(infos[i].Error, core.ErrNoCachePool.Error()) {
				infos[i].Error, skipped = "", true
			}
		}
		if added == 0 {
			for _, i := range infos {
				if i.Error != "" {
					return nil, errors.New(i.Error)
				}
			}
			if skipped {
				return nil, core.ErrNoCachePool
			}
			return nil, errors.New("no node answered")
		}
		return map[string]any{"added": added, "nodes": infos}, nil
	case "cache.delete":
		n, err := m.cacheDelete(a.Items, actor)
		return map[string]any{"deleted": n}, err
	case "cache.delete.cluster":
		if err := core.CheckCacheTargets(a.Items); err != nil {
			return nil, err
		}
		body, _ := json.Marshal(map[string]any{"items": a.Items})
		parts, infos := cluster.ClusterGatherReq(context.Background(), m.cl, core.ProxyReq{User: actor, Method: "POST", Path: "/api/cache/delete-node", CT: "application/json", Body: body}, cluster.ClusterStatsTimeout,
			func() (*struct{ Deleted int }, error) {
				n, err := m.cacheDelete(a.Items, actor)
				return &struct{ Deleted int }{n}, err
			})
		if len(parts) == 0 {
			return nil, errors.New("no node answered")
		}
		total := 0
		for _, p := range parts {
			if p.R != nil {
				total += p.R.Deleted
			}
		}
		return map[string]any{"deleted": total, "nodes": infos}, nil
	case "cache.flush":
		name, err := core.CacheFlushName(a.QDomain)
		if err != nil {
			return nil, err
		}
		if m.flushFn == nil {
			return nil, errors.New("the cache is not available on this node")
		}
		n := m.flushFn(name)
		core.Warnf("cache: %q flushed %s from the answer cache of this node (%d answers)", actor, name, n)
		return map[string]any{"name": name, "flushed": n}, nil
	case "cache.flush.cluster":
		name, err := core.CacheFlushName(a.QDomain)
		if err != nil {
			return nil, err
		}
		body, _ := json.Marshal(map[string]string{"domain": name})
		parts, infos := cluster.ClusterGatherReq(context.Background(), m.cl, core.ProxyReq{User: actor, Method: "POST", Path: "/api/cache/flush-node", CT: "application/json", Body: body}, cluster.ClusterStatsTimeout,
			func() (*struct {
				Name    string
				Flushed int
			}, error) {
				if m.flushFn == nil {
					return nil, errors.New("the cache is not available on this node")
				}
				n := m.flushFn(name)
				core.Warnf("cache: %q flushed %s from the answer cache of this node (%d answers)", actor, name, n)
				return &struct {
					Name    string
					Flushed int
				}{name, n}, nil
			})
		if len(parts) == 0 {
			return nil, errors.New("no node answered")
		}
		total := 0
		for _, p := range parts {
			if p.R != nil {
				total += p.R.Flushed
			}
		}
		return map[string]any{"name": name, "flushed": total, "nodes": infos}, nil
	case "cache.clear":
		if m.clearFn == nil {
			return nil, errors.New("the cache is not available on this node")
		}
		n := m.clearFn()
		core.Warnf("cache: %q emptied the answer cache of this node (%d answers)", actor, n)
		return map[string]any{"cleared": n}, nil
	case "cache.clear.cluster":
		parts, infos := cluster.ClusterGatherReq(context.Background(), m.cl, core.ProxyReq{User: actor, Method: "POST", Path: "/api/cache/clear-node", CT: "application/json", Body: []byte("{}")}, cluster.ClusterStatsTimeout,
			func() (*struct{ Cleared int }, error) {
				if m.clearFn == nil {
					return nil, errors.New("the cache is not available on this node")
				}
				n := m.clearFn()
				core.Warnf("cache: %q emptied the answer cache of this node (%d answers)", actor, n)
				return &struct{ Cleared int }{n}, nil
			})
		if len(parts) == 0 {
			return nil, errors.New("no node answered")
		}
		total := 0
		for _, p := range parts {
			if p.R != nil {
				total += p.R.Cleared
			}
		}
		return map[string]any{"cleared": total, "nodes": infos}, nil
	case "nettool.start":
		return core.NetToolStart(a.NetKind, a.QClient, actor)
	case "clientname.register":
		if m.regNameFn == nil {
			return nil, errors.New("registration is not available on this node")
		}
		ad, err := netip.ParseAddr(a.QClient)
		if err != nil {
			return nil, errors.New("not an IP address: " + a.QClient)
		}
		name, err := core.ValidHostName(a.QName)
		if err != nil {
			return nil, err
		}
		old := ""
		if strings.TrimSpace(a.QOld) != "" {
			if old, err = core.ValidHostName(a.QOld); err != nil {
				old = "" // a name that was not a host name has nothing in DNS to remove
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		lines, err := m.regNameFn(ctx, name, old, ad)
		core.Warnf("web: %q registered %s as %s in DNS: %s", actor, a.QClient, name, strings.Join(lines, "; "))
		if err != nil {
			return map[string]any{"ok": false, "lines": lines, "error": err.Error()}, nil
		}
		return map[string]any{"ok": true, "lines": lines}, nil
	case "scan.get":
		return core.ScanGet(a.QClient)
	case "nettool.get":
		return core.NetToolGet(a.NetKind, a.QClient)
	case "qstats.cluster":
		from, to, err := core.QstatsRange(a.QFrom, a.QTo)
		if err != nil {
			return nil, err
		}
		f, err := core.QstatsFilter(a.QRcode, a.QClient, a.QDomain)
		if err != nil {
			return nil, err
		}
		f = f.WithMatch(a.QCMatch, a.QDMatch)
		if f, err = f.WithProto(a.QProto); err != nil {
			return nil, err
		}
		gid := 0
		if a.QGW != "" {
			if gid, err = strconv.Atoi(a.QGW); err != nil || gid < 1 {
				return nil, errors.New("bad gateway number")
			}
		}
		return m.clusterQStatsGW(context.Background(), actor, from, to, f, gid)
	case "host.cluster":
		from, to, err := core.HostRange(a.QFrom, a.QTo)
		if err != nil {
			return nil, err
		}
		gid := 0
		if a.QGW != "" {
			if gid, err = strconv.Atoi(a.QGW); err != nil || gid < 1 {
				return nil, errors.New("bad gateway number")
			}
		}
		return m.clusterHostGW(context.Background(), actor, from, to, gid)
	// host statistics: CPU, memory, disk, network
	case "host.get":
		from, to, err := core.HostRange(a.QFrom, a.QTo)
		if err != nil {
			return nil, err
		}
		return core.Hoststats.Query(from, to), nil
	// how one upstream server has answered, per minute for up to 7 days (Topology ▸ server ▸ Statistics…, --server-stats)
	case "dns.serverstats":
		from, to, err := core.HostRange(a.QFrom, a.QTo)
		if err != nil {
			return nil, err
		}
		addr := strings.TrimSpace(a.Addr)
		if addr == "" {
			return nil, errors.New("which server? give its address")
		}
		// a gateway ("gw:7") or a domain on a server ("dom:ADDR|name|TYPE") is named by its history key
		if core.KindOf(addr) == "server" {
			if n, err := core.NormalizeServer(addr); err == nil {
				addr = n
			}
		}
		if core.KindOf(addr) == "domain" {
			if p := strings.SplitN(addr[4:], "|", 3); len(p) == 3 {
				if n, err := core.NormalizeServer(p[0]); err == nil {
					p[0] = n
				}
				addr = core.DomKey(p[0], p[1], p[2])
			}
		}
		if core.KindOf(addr) == "gateway" && m.cl != nil {
			return m.cl.ClusterStats(addr, from, to) // every node's history of the gateway, not just this one's
		}
		res, err := core.Srvhist.Query(addr, from, to)
		if err == nil && !res.Known && m.cl != nil && m.cl.Enabled() {
			// this node has nothing for it: a node probes only the servers of the gateways it serves, so the history of a
			// server of another gateway is on the nodes that serve that one
			if cr, cerr := m.cl.ClusterStats(addr, from, to); cerr == nil && cr.Known {
				cr.ViaCluster = true
				return cr, nil
			}
		}
		return res, err
	// the recent dynamic DNS updates, newest first
	case "dnsupdates.get":
		return struct {
			Updates []core.UpdateLog `json:"updates"`
		}{core.Updlog.Recent()}, nil
	// whois of a domain (asked of the registry from this node, only when requested)
	case "whois.get":
		return core.WhoisAnswer(a.QDomain)
	// a name for an address (reverse DNS) or an address for a name, for the Add DNS server form
	case "dns.lookup":
		return core.HostLookup(a.Lookup)
	// block lists (Configure ▸ DNS ▸ Resolution ▸ Block Lists, --block-status, --block-update, --block-test)
	case "blocklists.status":
		if bm := core.TheBlocks.Load(); bm != nil {
			return bm.Report(), nil
		}
		return core.BlockReport{Catalog: core.BlockCatalog, Lists: []core.BlockStatus{}}, nil
	case "blocklists.update":
		bm := core.TheBlocks.Load()
		if bm == nil {
			return nil, errors.New("block lists are not available on this node")
		}
		if err := bm.UpdateNow(strings.TrimSpace(a.QName)); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true}, nil
	// pause blocking for a while (an hour unless "seconds" says otherwise) or put it back; empties the answer cache; every node (pause-node: this one only)
	case "blocklists.pause.cluster":
		return m.blockPauseCluster(a.Paused, a.Seconds, actor)
	case "blocklists.pause":
		d, err := core.BlockPauseSeconds(a.Seconds)
		if err != nil {
			return nil, err
		}
		return m.blockPauseNode(a.Paused, d, actor)
	case "blocklists.test":
		n := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(a.QName), "."))
		if n == "" {
			return nil, errors.New("which name? give a domain name")
		}
		dc, _, err := m.LiveConfig()
		if err != nil {
			return nil, err
		}
		return dc.DNS.BlockTest(n), nil
	// where a name would go with conditional forwarding: its zone, lists and servers (Configure ▸ DNS ▸ Conditional Forwarding, --fwd-route)
	case "fwd.route":
		gid, err := strconv.Atoi(strings.TrimSpace(a.QGW))
		if err != nil {
			gid = a.Group
		}
		if m.poolOf == nil {
			return nil, errors.New("the DNS pools are not available on this node")
		}
		p := m.poolOf(gid)
		if p == nil {
			return nil, fmt.Errorf("this node is not serving gateway %d, so it has no pool for it", gid)
		}
		if strings.TrimSpace(a.QName) == "" {
			return nil, errors.New("which name? give a domain name")
		}
		return p.Route(a.QName), nil
	// pause the whole node
	case "node.status":
		return m.NodePauseStatus()
	case "node.pause":
		msg, err := m.NodePause(a.Paused, actor)
		if err != nil {
			return nil, err
		}
		return map[string]any{"message": msg, "paused": a.Paused}, nil
	// rename the host (its operating-system name and its /etc/hosts entry)
	case "host.rename":
		msg, dnsErr, err := m.RenameHost(a.Hostname, actor)
		if err != nil {
			return nil, err
		}
		return map[string]any{"message": msg, "hostname": core.HostnameNow(), "dns_error": dnsErr}, nil
	// console users
	case "users.list":
		return m.UsersList(), nil
	case "users.add", "users.password", "users.expiry", "users.delete", "users.grant", "users.revoke", "users.access":
		var msg string
		var partial bool
		var err error
		switch cmd {
		case "users.add":
			msg, partial, err = m.UserAdd(a.User, a.Password, a.Expires, a.ReadOnly, actor)
		case "users.password":
			msg, partial, err = m.UserPassword(a.User, a.Password, actor)
		case "users.expiry":
			msg, partial, err = m.UserExpiry(a.User, a.Expires, actor)
		case "users.grant":
			msg, partial, err = m.UserGrant(a.User, a.ReadOnly, actor)
		case "users.access":
			msg, partial, err = m.UserAccess(a.User, a.ReadOnly, actor)
		case "users.revoke":
			msg, partial, err = m.UserRevoke(a.User, actor)
		default:
			msg, partial, err = m.UserDelete(a.User, actor)
		}
		if err != nil {
			return nil, err
		}
		return map[string]any{"message": msg, "partial": partial}, nil
	// power
	case "power.status":
		return m.PowerStatus(), nil
	case "power.do":
		var r core.PowerReq
		if err := json.Unmarshal(raw, &r); err != nil {
			return nil, fmt.Errorf("bad arguments: %w", err)
		}
		return m.Power(r, actor)

	// updates
	case "update.status":
		return m.UpdateStatus(), nil
	case "update.history":
		return m.upd.History(a.Limit), nil
	case "update.upload":
		body, err := base64.StdEncoding.DecodeString(a.DataB64)
		if err != nil {
			return nil, errors.New("upload is not valid base64")
		}
		ver, err := m.UpdateUpload(body, actor)
		return map[string]any{"version": ver}, err
	case "update.apply":
		ver, err := m.UpdateApplyLocal(actor, a.Force)
		return map[string]any{"target": ver, "started": err == nil}, err
	case "update.push":
		return m.UpdateStatus(), m.UpdatePush(resolveNodes(m, a.Nodes), actor)
	case "update.cancel":
		return m.UpdateStatus(), m.UpdateCancel(resolveNodes(m, a.Nodes), actor)
	case "update.auto":
		return m.UpdateStatus(), m.UpdateAuto(a.Enabled, actor)
	case "update.repo":
		return m.UpdateStatus(), m.UpdateRepo(a.Repo, actor)
	}
	return nil, fmt.Errorf("unknown command: %s", cmd)
}

// resolveNodes expands "all" and "self" to member addresses.
func resolveNodes(m *Mgmt, in []string) []string {
	var out []string
	for _, n := range in {
		switch strings.ToLower(strings.TrimSpace(n)) {
		case "all":
			for _, p := range m.cl.View().Peers {
				out = append(out, p.Addr)
			}
		case "self", "this":
			out = append(out, m.cl.SelfAddrForEvents())
		default:
			if n = strings.TrimSpace(n); n != "" {
				out = append(out, n)
			}
		}
	}
	return out
}

// cacheAdd fetches name and type and puts the answer into this node's cache.
func (m *Mgmt) cacheAdd(pool, name, typ, actor string) (core.CacheAdded, error) {
	n, err := strconv.Atoi(pool)
	if err != nil {
		return core.CacheAdded{}, errors.New("pool must be a number")
	}
	if m.cacheSrc == nil {
		return core.CacheAdded{}, errors.New("the cache is not available on this node")
	}
	r, err := m.cacheSrc.CacheAdd(n, name, typ)
	if err == nil {
		core.Warnf("cache: %q added %s %s (%s) to the answer cache of this node", actor, r.Name, r.Type, r.Rcode)
	}
	return r, err
}

// cacheDelete removes the named answers from this node's caches.
func (m *Mgmt) cacheDelete(items []core.CacheTarget, actor string) (int, error) {
	if err := core.CheckCacheTargets(items); err != nil {
		return 0, err
	}
	if m.cacheSrc == nil {
		return 0, errors.New("the cache is not available on this node")
	}
	n := m.cacheSrc.CacheRemove(items)
	core.Warnf("cache: %q deleted %d item(s) from the answer cache of this node (%d answers)", actor, len(items), n)
	return n, nil
}

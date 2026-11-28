package core

import (
	"fmt"
)

// The canvas is a picture of the configuration: one circle per gateway group
// (its shared address), a square under it per DNS server, and a trapezoid under
// each square per domain that server must answer.  Both the web GUI and the
// CLI (--canvas) show the same view built here, with the same colours:
//
//	ok    green   working
//	warn  yellow  degraded (works, but something underneath it does not)
//	bad   red     down
//	idle  grey    not known yet (not applied, or not probed yet)
//
// A blue line from the gateway to a server (in_band) means spread is on and the server is within the
// band of the fastest one of its own group (with conditional forwarding: the servers for ordinary names, or
// the servers of a zone), so queries take turns across the blue ones.

type CanvasTest struct {
	Name   string  `json:"name"`
	Type   string  `json:"type"`
	Status string  `json:"status"`
	Detail string  `json:"detail"`
	MS     float64 `json:"ms"`
	Answer string  `json:"answer,omitempty"` // what the server returned, in short
	Uptime *UpInfo `json:"uptime,omitempty"`
	Paused string  `json:"paused,omitempty"` // "node" or "all" when this probe domain is paused
	// Zone is the zone of a list the server serves that this probe domain is in ("" for a probe of ordinary names): it
	// then says whether the server answers that zone, and a failure takes the server out of that zone only.
	Zone string `json:"zone,omitempty"`
}

type CanvasServer struct {
	Addr   string       `json:"addr"`
	Name   string       `json:"name,omitempty"` // optional label shown instead of the address
	Status string       `json:"status"`
	Detail string       `json:"detail"`
	MS     float64      `json:"ms"`
	Rank   int          `json:"rank"`
	InBand bool         `json:"in_band"` // takes its turn at the front under spread (a blue line)
	Tests  []CanvasTest `json:"tests"`
	Uptime *UpInfo      `json:"uptime,omitempty"`
	Paused string       `json:"paused,omitempty"` // "node" or "all" when the server is paused
	// Type is "internal" (serves only the zones of its Lists) or "both" (those zones and everything else); empty is a public
	// server.  Lists are the zone lists it serves (see fwdzones.go).
	Type  string   `json:"type,omitempty"`
	Lists []string `json:"lists,omitempty"`
	// CertName and CertUnchecked: how a tls:// or https:// server's certificate is checked (see ServerStat)
	CertName      string `json:"cert_name,omitempty"`
	CertUnchecked bool   `json:"cert_unchecked,omitempty"`
}

// CanvasFamily is the state of one address family of a gateway (a gateway with
// both an IPv4 and an IPv6 address runs one engine per family).
type CanvasFamily struct {
	AF     string `json:"af"` // v4 | v6
	VIP    string `json:"vip"`
	Status string `json:"status"`
	Detail string `json:"detail"`
}

type CanvasGateway struct {
	Name      string         `json:"name"`
	GroupID   int            `json:"group_id"`
	Interface string         `json:"interface"`
	WeakKey   bool           `json:"weak_key,omitempty"` // the gateway's HMAC key is well known or short (gkey.go)
	VIP4      string         `json:"vip4"`
	VIP6      string         `json:"vip6"`
	Anycast   []AnycastState `json:"anycast,omitempty"`
	Status    string         `json:"status"`
	Detail    string         `json:"detail"`
	Families  []CanvasFamily `json:"families"`
	// Vmac is the last virtual-MAC test on this node (see vmactest.go); absent until one has run.
	Vmac *VmacResult `json:"vmac,omitempty"`
	ECS  bool        `json:"ecs"`
	// LB is the load-balancing settings this gateway runs with; LBOwn says they are its own rather than Settings'.
	LB      LBConfig       `json:"lb"`
	LBOwn   bool           `json:"lb_own"`
	Servers []CanvasServer `json:"servers"`
	// Fallback are the servers used only while every one of Servers is down; UsingFallback says they are in use now.
	Fallback      []string `json:"fallback"`
	UsingFallback bool     `json:"using_fallback,omitempty"`
	// FallbackCheck is each fallback server's latest check, by address (fallbackcheck.go); one not checked yet is missing.
	FallbackCheck map[string]*FallbackCheck `json:"fallback_check,omitempty"`
	Members       []CanvasMember            `json:"members"`
	Paused        bool                      `json:"paused"`
	// NodePaused says the pause comes from the whole node being paused, not from this gateway.
	NodePaused bool `json:"node_paused,omitempty"`
	// PausedScope says where this gateway is paused by its own setting: "all" (every node) or "node" (this one).
	PausedScope string `json:"paused_scope,omitempty"`
	// Excluded says this node has been removed from the gateway (shared setting); ExcludedNodes lists the node IDs removed.
	// ClusterStatus / ClusterDetail are the gateway's state for the whole cluster, from its nodes (the sidebar's dot): the same
	// whichever node is asked.  Absent without a cluster, where Status is it.
	ClusterStatus string `json:"cluster_status,omitempty"`
	ClusterDetail string `json:"cluster_detail,omitempty"`
	// ClusterUpSec is how long the gateway has been served without a break by the cluster as a whole (see clusterUpSec).
	ClusterUpSec int64 `json:"cluster_up_sec,omitempty"`
	// Via names the node whose picture of the gateway this is, when this node does not serve it itself (see viaServing).
	Via           string   `json:"via,omitempty"`
	ViaAddr       string   `json:"via_addr,omitempty"`
	Excluded      bool     `json:"excluded,omitempty"`
	ExcludedNodes []string `json:"excluded_nodes,omitempty"`
	Uptime        *UpInfo  `json:"uptime,omitempty"`
	// Nodes are the cluster's nodes and how each stands for this gateway (empty without a cluster); this node first.
	Nodes []CanvasNode `json:"nodes,omitempty"`
	// FwdWarn are the problems with conditional forwarding on this gateway: zone lists no server here serves, so their zones
	// go to the general servers.
	FwdWarn []string `json:"fwd_warn,omitempty"`
	// Protocols are what clients can ask this gateway over, with the port: "DNS 53" always (UDP and TCP), "DoT 853"
	// and "DoH 443" when those ports are set.
	Protocols []string `json:"protocols"`
}

// CanvasMember is one cluster node currently serving the gateway: it holds an
// address-forwarding slot (AFN) and is still sending hellos.
type CanvasMember struct {
	// ViaLocal marks the entry of the node whose picture this is, in a gateway the signed-in node does not serve (Local is
	// cleared there, as it would point at the signed-in node)
	ViaLocal bool   `json:"via_local,omitempty"`
	IP       string `json:"ip"`
	Local    bool   `json:"local"`
	AGC      bool   `json:"agc"`
	// AGCAFs is the address families this node is the controller for ("v4", "v6" or "v4+v6"), empty when it is not.  A
	// dual-stack gateway elects its controllers separately, so they may be two nodes.
	AGCAFs string `json:"agc_afs,omitempty"`
	AfnID  int    `json:"afn_id"`
	Weight int    `json:"weight"`
	AFs    string `json:"afs"`
}

// config returns the supervisor's current configuration.
func (s *Supervisor) Config() *DaemonConfig {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	return s.Dc
}

// ── editing (CLI: --canvas-add / --canvas-del) ───────────────────────────────

type CanvasEdit struct {
	Action string `json:"action"` // add | del | set | pause | resume | move
	Kind   string `json:"kind"`   // gateway | server | domain
	Group  int    `json:"group"`
	VIP    string `json:"vip"`  // IPv4 (or IPv6) address/prefix
	VIP6   string `json:"vip6"` // IPv6 address/prefix
	ECS    string `json:"ecs"`  // on | off | "" (unchanged)
	// RealMACs on | off | "" (unchanged): the gateway runs without virtual MACs on every node (a shared setting)
	RealMACs string `json:"real_macs"`
	ECSv4    int    `json:"ecs_v4"`
	ECSv6    int    `json:"ecs_v6"`
	// load balancing of the gateway's own pool: any of these makes the gateway use its own values (starting from what
	// it uses now); LB "settings" goes back to following Settings
	LB            string  `json:"lb"`
	Spread        string  `json:"spread"` // on | off | "" (unchanged)
	SpreadBand    int     `json:"spread_band"`
	DownPercent   int     `json:"down_percent"`
	FailThreshold int     `json:"fail_threshold"`
	MaxAttempts   int     `json:"max_attempts"`
	LatencyAlpha  float64 `json:"latency_alpha"`
	Interface     string  `json:"interface"`
	Label         string  `json:"label"`   // gateway or server name; "-" clears it
	Anycast       string  `json:"anycast"` // anycast addresses, comma separated; "-" clears them
	Address       string  `json:"address"` // one anycast address (--canvas-add|del|pause|resume anycast)
	Scope         string  `json:"scope"`   // pausing an anycast address: node (this one) or all (every node)
	Server        string  `json:"server"`
	Name          string  `json:"name"`
	Type          string  `json:"type"`
	Pos           int     `json:"pos"` // --canvas-move: the new place in the list, 1 = first
	// ServerType (public | internal | both) and Lists (zone list names, comma separated, "-" for none) set what a server
	// serves in conditional forwarding (see fwdzones.go); empty leaves it as it is.
	ServerType string `json:"server_type"`
	Lists      string `json:"lists"`
	// Cert is how a tls:// or https:// server's certificate is checked: "check" (the normal check), "none" (not
	// checked), or a host name to check it against; empty leaves it as it is (servertls.go).
	Cert string `json:"cert"`
	// Node names a cluster node for --canvas-add|del node: its address, host name or node ID.  CanvasEdit turns it into
	// nodeID and lists the cluster's node IDs in members, so the last member cannot be removed.
	Node string `json:"node"`
	// NewName and NewType are what a domain test becomes ("set domain"): the name, the record type, or both.
	NewName string `json:"new_name"`
	NewType string `json:"new_type"`
	NodeID  string `json:"-"`
	Members string `json:"-"` // the cluster's node IDs, comma separated (a slice would make canvasEdit incomparable)
}

func FindGroup(dc *DaemonConfig, id int) (*GroupConfig, error) {
	for i := range dc.Groups {
		if dc.Groups[i].GroupID == id {
			return &dc.Groups[i], nil
		}
	}
	return nil, fmt.Errorf("there is no gateway with group number %d (see --canvas)", id)
}

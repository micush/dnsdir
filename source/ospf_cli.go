package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"dnsdir/internal/core"
)

// decodeAnew replaces the status with the answer.  Decoding into the old one would keep every setting the answer leaves out
// because it went back to its default, and print what was there before.
func decodeAnew[T any](r json.RawMessage, st *T) {
	var fresh T
	core.Decode(r, &fresh)
	*st = fresh
}

// runOSPF is the --ospf family:
//
//	--ospf                                       show the settings, the neighbors' OSPF state, the announced addresses
//	--ospf-router-id A.B.C.D                     set the router id
//	--ospf-interface-add NAME [--ospf-area A] [--ospf-network point-to-point|broadcast] [--ospf-key K]
//	--ospf-interface-del NAME
//	--ospf-hello S | --ospf-dead S | --ospf-metric N     timers and the cost of the announced addresses ("-" = default)
//	--ospf-bfd ipv4|ipv6|both|none              which of OSPFv2 and OSPFv3 run BFD
//	--ospf-disable | --ospf-enable               stop / restart OSPF on this node, keeping the settings
//	--ospf-interface-disable NAME | --ospf-interface-enable NAME
func runOSPF(sock string, f *cliFlags) {
	var st core.OSPFStatus
	core.Decode(core.Op(sock, "ospf.status", nil), &st)
	changed := false
	c := st.Config

	if *f.ospfRouterID != "" {
		if *f.ospfRouterID == "-" {
			c.RouterID = ""
		} else {
			c.RouterID = *f.ospfRouterID
		}
		changed = true
	}
	for _, t := range []struct {
		flag, name string
		dst        *int
	}{{*f.ospfHello, "ospf-hello", &c.Hello}, {*f.ospfDead, "ospf-dead", &c.Dead}, {*f.ospfMetric, "ospf-metric", &c.Metric}} {
		if t.flag == "" {
			continue
		}
		if t.flag == "-" {
			*t.dst = 0
		} else if v, err := strconv.Atoi(t.flag); err != nil || v < 1 {
			core.Fatalf("--%s must be a number, or - for the default", t.name)
		} else {
			*t.dst = v
		}
		changed = true
	}
	if *f.ospfBFD != "" {
		if !c.SetBFD(strings.ToLower(*f.ospfBFD)) {
			core.Fatalf("--ospf-bfd takes ipv4, ipv6, both or none")
		}
		changed = true
	}
	if *f.ospfIfAdd != "" {
		nf := core.OSPFInterface{Name: *f.ospfIfAdd, Area: *f.ospfArea, Network: *f.ospfNetwork, Password: *f.ospfKey}
		c.Interfaces = append(c.Interfaces, nf)
		changed = true
	}
	if *f.ospfIfDel != "" {
		kept := c.Interfaces[:0:0]
		found := false
		for _, i := range c.Interfaces {
			if i.Name == strings.TrimSpace(*f.ospfIfDel) {
				found = true
				continue
			}
			kept = append(kept, i)
		}
		if !found {
			core.Fatalf("there is no OSPF interface %s (see --ospf)", *f.ospfIfDel)
		}
		c.Interfaces, changed = kept, true
	}
	if changed {
		decodeAnew(core.Op(sock, "ospf.set", c), &st)
	}
	switch {
	case *f.ospfDisable && *f.ospfEnable:
		core.Fatalf("--ospf-disable and --ospf-enable cannot be used together")
	case *f.ospfDisable:
		decodeAnew(core.Op(sock, "ospf.operate", core.OSPFOperateArgs{Enabled: false}), &st)
	case *f.ospfEnable:
		decodeAnew(core.Op(sock, "ospf.operate", core.OSPFOperateArgs{Enabled: true}), &st)
	}
	if *f.ospfIfDisable != "" && *f.ospfIfEnable != "" {
		core.Fatalf("--ospf-interface-disable and --ospf-interface-enable cannot be used together")
	}
	if *f.ospfIfDisable != "" {
		decodeAnew(core.Op(sock, "ospf.operate", core.OSPFOperateArgs{Interface: *f.ospfIfDisable, Enabled: false}), &st)
	}
	if *f.ospfIfEnable != "" {
		decodeAnew(core.Op(sock, "ospf.operate", core.OSPFOperateArgs{Interface: *f.ospfIfEnable, Enabled: true}), &st)
	}
	printOSPF(st)
}

func printOSPF(st core.OSPFStatus) {
	c := st.Config
	if st.Blocked != "" {
		fmt.Println("OSPF is not available on this host:", st.Blocked)
		return
	}
	if c.Configured() && c.Disabled {
		fmt.Printf("OSPF is disabled on this node (%d interface(s) kept); enable it with --ospf-enable\n", len(c.Interfaces))
		return
	}
	if !c.Active() {
		fmt.Println("OSPF is off on this node (no interface set).")
		fmt.Println("  Set it up with: dnsdir --ospf-router-id 192.0.2.10 --ospf-interface-add eth0")
		return
	}
	h, d := c.Timers()
	fmt.Printf("OSPF is on: router id %s, hello %d s, dead %d s, %s\n", c.RouterID, h, d,
		map[string]string{"both": "BFD on every interface (OSPFv2 for IPv4, OSPFv3 for IPv6)", "ipv4": "BFD for OSPFv2 (IPv4) only", "ipv6": "BFD for OSPFv3 (IPv6) only", "none": "BFD off"}[c.BFDChoice()])
	if c.Metric > 0 {
		fmt.Printf("  Metric of the announced addresses: %d\n", c.Metric)
	}
	fmt.Printf("  FRR: %s", map[bool]string{true: "installed", false: "NOT installed"}[st.Installed])
	if st.Installed {
		fmt.Printf(", ospfd %s", map[bool]string{true: "answering", false: "not answering"}[st.Running])
	}
	fmt.Printf(" — %s\n", st.Applied.Detail)
	if len(st.Addresses) == 0 {
		fmt.Println("  Announces: nothing (add anycast addresses to a gateway)")
	}
	for _, a := range st.Addresses {
		if a.Up {
			fmt.Printf("  announced  %s\n", a.Addr)
		} else {
			fmt.Printf("  withdrawn  %s  (%s)\n", a.Addr, core.OrDefault(a.Reason, "not held"))
		}
	}
	for _, i := range c.Interfaces {
		line := fmt.Sprintf("  interface %-15s area %-9s", i.Name, i.Area)
		if i.Network != "" {
			line += " " + i.Network
		}
		if i.Disabled {
			line += " disabled"
		}
		fmt.Println(line)
		for _, p := range st.Peers {
			if p.Interface != i.Name {
				continue
			}
			ver := map[string]string{"ipv4": "OSPFv2", "ipv6": "OSPFv3"}[p.AF]
			l := fmt.Sprintf("    neighbor %-15s %s  %-9s", p.Neighbor, ver, p.State)
			if p.Uptime != "" {
				l += " up " + p.Uptime
			}
			if p.BFD != "" {
				l += " bfd " + p.BFD
			}
			fmt.Println(l)
		}
	}
	for _, note := range st.Notes {
		fmt.Println("  note:", note)
	}
}

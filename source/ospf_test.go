package main

import (
	"os"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func TestOSPFSetOperateAndKeyOmitted(t *testing.T) {
	e := bgpEnv(t)
	if err := e.mg.OSPFSet(core.OSPFConfig{RouterID: "192.0.2.10"}, "t"); err == nil {
		t.Error("router id without interface accepted")
	}
	if err := e.mg.OSPFSet(core.OSPFConfig{RouterID: "192.0.2.10", Interfaces: []core.OSPFInterface{{Name: "eth0"}, {Name: "eth1"}}}, "t"); err != nil {
		t.Fatal(err)
	}
	dc, _, _ := e.mg.LiveConfig()
	if !dc.OSPF.Active() || len(dc.OSPF.Interfaces) != 2 {
		t.Fatalf("%+v", dc.OSPF)
	}
	if err := e.mg.OSPFOperate(core.OSPFOperateArgs{Interface: "eth1", Enabled: false}, "t"); err != nil {
		t.Fatal(err)
	}
	if err := e.mg.OSPFOperate(core.OSPFOperateArgs{Interface: "nope", Enabled: false}, "t"); err == nil {
		t.Error("unknown interface accepted")
	}
	// saving the settings again keeps the disabled flag
	if err := e.mg.OSPFSet(core.OSPFConfig{RouterID: "192.0.2.11", Interfaces: []core.OSPFInterface{{Name: "eth0"}, {Name: "eth1"}}}, "t"); err != nil {
		t.Fatal(err)
	}
	dc, _, _ = e.mg.LiveConfig()
	if !dc.OSPF.Interfaces[1].Disabled || dc.OSPF.Interfaces[0].Disabled || dc.OSPF.RouterID != "192.0.2.11" {
		t.Fatalf("flags not carried: %+v", dc.OSPF)
	}
	if err := e.mg.OSPFOperate(core.OSPFOperateArgs{Enabled: false}, "t"); err != nil {
		t.Fatal(err)
	}
	if st, _ := e.mg.OSPFStatus(); !st.Config.Disabled || st.Config.Active() {
		t.Errorf("not disabled: %+v", st.Config)
	}
	// clearing the interfaces removes the block (and the disabled flag with it)
	if err := e.mg.OSPFSet(core.OSPFConfig{}, "t"); err != nil {
		t.Fatal(err)
	}
	dc, _, _ = e.mg.LiveConfig()
	if dc.OSPF != nil {
		t.Errorf("block kept: %+v", dc.OSPF)
	}
	if err := e.mg.OSPFOperate(core.OSPFOperateArgs{Enabled: true}, "t"); err == nil {
		t.Error("operate without interfaces accepted")
	}
	raw, _ := os.ReadFile(e.mg.confPath)
	if strings.Contains(string(raw), `"ospf"`) {
		t.Error("ospf key written while unused")
	}
}

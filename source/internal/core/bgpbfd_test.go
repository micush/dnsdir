package core

import (
	"strings"
	"testing"
)

// BFD goes to the neighbors of the chosen address family; a config written before there was a choice keeps what it did.
func TestBFDByFamily(t *testing.T) {
	for choice, want := range map[string][2]bool{"both": {true, true}, "ipv4": {true, false}, "ipv6": {false, true}, "none": {false, false}} {
		b := &BGPConfig{ASN: 64512, Neighbors: []BGPNeighbor{{Peer: "192.0.2.1", RemoteAS: 64500}, {Peer: "2001:db8::1", RemoteAS: 64500}}}
		if !b.SetBFD(choice) || b.Validate() != nil || b.BFDChoice() != choice {
			t.Fatalf("%s: %+v", choice, b)
		}
		conf := renderFRR(b, []string{"198.51.100.1"}, []string{"2001:db8:f::1"}, "n")
		got := [2]bool{strings.Contains(conf, "neighbor 192.0.2.1 bfd\n"), strings.Contains(conf, "neighbor 2001:db8::1 bfd\n")}
		if got != want {
			t.Errorf("%s: BFD to IPv4, IPv6 = %v", choice, got)
		}
	}
	if old := (&BGPConfig{BFDSetting: BFDSetting{BFDOff: true}}); old.BFDChoice() != "none" || (&BGPConfig{}).BFDChoice() != "both" {
		t.Error("an older config changed its meaning")
	}
	if (&BGPConfig{BFDSetting: BFDSetting{BFDFamily: "v4"}}).Validate() == nil || (&BGPConfig{}).SetBFD("yes") {
		t.Error("an unknown word was taken")
	}
}

// OSPF's choice: OSPFv2 is IPv4, OSPFv3 is IPv6.
func TestOSPFBFDByFamily(t *testing.T) {
	for choice, want := range map[string][2]bool{"both": {true, true}, "ipv4": {true, false}, "ipv6": {false, true}, "none": {false, false}} {
		o := &OSPFConfig{RouterID: "192.0.2.1", Interfaces: []OSPFInterface{{Name: "eth0"}}}
		if !o.SetBFD(choice) || o.Validate() != nil {
			t.Fatalf("%s: %+v", choice, o)
		}
		conf := renderOSPF(o)
		if got := [2]bool{strings.Contains(conf, " ip ospf bfd\n"), strings.Contains(conf, " ipv6 ospf6 bfd\n")}; got != want {
			t.Errorf("%s: BFD for OSPFv2, OSPFv3 = %v", choice, got)
		}
	}
}

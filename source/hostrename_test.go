package main

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func hostRenameSandbox(t *testing.T, name, hosts string) (ran *[]string, current *string) {
	t.Helper()
	dir := t.TempDir()
	o1, o2, o3, o4, o5 := core.HostsPath, core.HostnamePath, core.HostRenameRun, core.HostnameNow, ""
	_ = o5
	t.Cleanup(func() { core.HostsPath, core.HostnamePath, core.HostRenameRun, core.HostnameNow = o1, o2, o3, o4 })
	core.HostsPath, core.HostnamePath = filepath.Join(dir, "hosts"), filepath.Join(dir, "hostname")
	if err := os.WriteFile(core.HostsPath, []byte(hosts), 0o640); err != nil {
		t.Fatal(err)
	}
	cur, log := name, []string{}
	core.HostnameNow = func() string { return cur }
	core.HostRenameRun = func(n string, a ...string) error {
		log = append(log, n+" "+strings.Join(a, " "))
		if n == "hostnamectl" {
			cur = a[len(a)-1]
		}
		return nil
	}
	return &log, &cur
}

func TestRenameHost(t *testing.T) {
	ran, cur := hostRenameSandbox(t, "ns1", "127.0.0.1 localhost\n127.0.1.1 ns1\n")
	m := &Mgmt{}
	if _, _, err := m.RenameHost("NS7", "test"); err != nil {
		t.Fatal(err)
	}
	if *cur != "ns7" || len(*ran) != 1 || (*ran)[0] != "hostnamectl set-hostname ns7" {
		t.Fatalf("name %q, ran %v", *cur, *ran)
	}
	b, _ := os.ReadFile(core.HostsPath)
	if string(b) != "127.0.0.1 localhost\n127.0.1.1 ns7\n" {
		t.Fatalf("hosts: %q", b)
	}
	if st, _ := os.Stat(core.HostsPath); st.Mode().Perm() != 0o640 {
		t.Fatalf("the file's mode changed: %v", st.Mode().Perm())
	}
	if msg, _, err := m.RenameHost("ns7", "test"); err != nil || !strings.Contains(msg, "already") || len(*ran) != 1 {
		t.Fatalf("same name: %q %v %v", msg, err, *ran)
	}
	for _, bad := range []string{"", "a b", "x;y"} {
		if _, _, err := m.RenameHost(bad, "test"); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if len(*ran) != 1 {
		t.Fatalf("a refused name reached the system: %v", *ran)
	}
}

// A host with no line for its name keeps /etc/hosts as it is; a failing hostnamectl falls back to hostname + /etc/hostname,
// and a failure of both changes nothing.
func TestRenameHostFallbacksAndFailures(t *testing.T) {
	ran, _ := hostRenameSandbox(t, "ns1", "127.0.0.1 localhost\n")
	m := &Mgmt{}
	if _, _, err := m.RenameHost("ns2", "test"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(core.HostsPath); string(b) != "127.0.0.1 localhost\n" {
		t.Fatalf("hosts changed without an entry: %q", b)
	}
	_ = ran

	ran2, cur := hostRenameSandbox(t, "ns1", "127.0.1.1 ns1\n")
	core.HostRenameRun = func(n string, a ...string) error {
		*ran2 = append(*ran2, n+" "+strings.Join(a, " "))
		if n == "hostnamectl" {
			return errors.New("no systemd")
		}
		*cur = a[0]
		return nil
	}
	if _, _, err := m.RenameHost("ns3", "test"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(core.HostnamePath); string(b) != "ns3\n" || *cur != "ns3" {
		t.Fatalf("fallback: file %q name %q", b, *cur)
	}

	hostRenameSandbox(t, "ns1", "127.0.1.1 ns1\n")
	core.HostRenameRun = func(string, ...string) error { return errors.New("denied") }
	if _, _, err := m.RenameHost("ns4", "test"); err == nil {
		t.Fatal("a failed rename was reported as done")
	}
	if b, _ := os.ReadFile(core.HostsPath); string(b) != "127.0.1.1 ns1\n" {
		t.Fatalf("hosts changed although the name did not: %q", b)
	}
}

// If /etc/hosts cannot be written the old host name is put back.
func TestRenameHostRollsBack(t *testing.T) {
	ran, cur := hostRenameSandbox(t, "ns1", "127.0.1.1 ns1\n")
	old := core.HostsWrite
	defer func() { core.HostsWrite = old }()
	core.HostsWrite = func(string, []byte) error { return errors.New("read-only file system") }
	if _, _, err := (&Mgmt{}).RenameHost("ns5", "test"); err == nil {
		t.Fatal("no error")
	}
	if *cur != "ns1" || len(*ran) != 2 {
		t.Fatalf("not rolled back: name %q ran %v", *cur, *ran)
	}
}

type regCall struct{ name, old, addr string }

func regSandbox(t *testing.T, fail bool) (*Mgmt, *[]regCall) {
	t.Helper()
	ipn := func(s string) net.Addr { ip, n, _ := net.ParseCIDR(s); n.IP = ip; return n }
	o := core.NodeIfacesFn
	t.Cleanup(func() { core.NodeIfacesFn = o })
	core.NodeIfacesFn = func() []core.NodeIfaceRaw {
		return []core.NodeIfaceRaw{{Name: "eth0", Ethernet: true, Addrs: []net.Addr{ipn("fe80::1/64"), ipn("2001:db8::5/64"), ipn("10.0.0.5/24"), ipn("10.0.0.6/24")}}}
	}
	var calls []regCall
	m := &Mgmt{regNameFn: func(_ context.Context, name, old string, a netip.Addr) ([]string, error) {
		calls = append(calls, regCall{name, old, a.String()})
		if fail {
			return []string{"A of " + name + ": no zone found"}, errors.New("no zone found for the name")
		}
		return []string{"ok"}, nil
	}}
	return m, &calls
}

func TestRenameHostRegistersAFullNameInDNS(t *testing.T) {
	hostRenameSandbox(t, "ns1", "127.0.1.1 ns1\n")
	m, calls := regSandbox(t, false)
	msg, err := renameOK(t, m, "NS7.Corp.Example")
	if err != nil || !strings.Contains(msg, "registered ns7.corp.example in DNS") {
		t.Fatalf("%q %v", msg, err)
	}
	want := []regCall{{"ns7.corp.example", "ns1.corp.example", "10.0.0.5"}, {"ns7.corp.example", "ns1.corp.example", "2001:db8::5"}}
	if len(*calls) != 2 || (*calls)[0] != want[0] || (*calls)[1] != want[1] {
		t.Fatalf("one update for the first v4 and the first global v6, the old short name removed in the new domain: %+v", *calls)
	}
	// the old name was a full name too: that one is removed
	*calls = nil
	hostRenameSandbox(t, "ns7.corp.example", "")
	if _, err := renameOK(t, m, "ns8.other.example"); err != nil || (*calls)[0].name != "ns8.other.example" || (*calls)[0].old != "ns7.corp.example" {
		t.Fatalf("%+v %v", *calls, err)
	}
}

func renameOK(t *testing.T, m *Mgmt, name string) (string, error) {
	t.Helper()
	msg, _, err := m.RenameHost(name, "test")
	return msg, err
}

func TestRenameHostShortNameSendsNothing(t *testing.T) {
	hostRenameSandbox(t, "ns1", "")
	m, calls := regSandbox(t, false)
	if msg, err := renameOK(t, m, "ns2"); err != nil || len(*calls) != 0 || strings.Contains(msg, "DNS") {
		t.Fatalf("%q %+v %v", msg, *calls, err)
	}
}

func TestRenameHostDNSFailureKeepsTheRename(t *testing.T) {
	_, cur := hostRenameSandbox(t, "ns1", "127.0.1.1 ns1\n")
	m, _ := regSandbox(t, true)
	msg, bad, err := m.RenameHost("ns2.corp.example", "test")
	if err != nil || *cur != "ns2.corp.example" || bad == "" || !strings.Contains(msg, "DNS was not fully updated") {
		t.Fatalf("%q %q %v cur=%s", msg, bad, err, *cur)
	}
	// the same full name again only registers, without touching the host
	m2, calls := regSandbox(t, false)
	if msg, err := renameOK(t, m2, "ns2.corp.example"); err != nil || len(*calls) != 2 || !strings.Contains(msg, "already called ns2.corp.example") {
		t.Fatalf("%q %v %+v", msg, err, *calls)
	}
}

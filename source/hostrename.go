package main

import (
	"context"
	"fmt"
	"net/netip"
	"os"
	"strings"
	"time"

	"dnsdir/internal/core"
)

// RenameHost changes this host's name and its /etc/hosts entry.  If the entry cannot be written the old host name is put
// back, so the two never disagree.  The old name must be on a line of /etc/hosts for that line to change; a host with no
// entry gets none added.  A full name (it has a dot) is then also registered in DNS (RFC 2136, like a client name) and the
// old name's address record is removed; a short name is only a local rename.  A DNS failure is reported but does not undo
// the rename.
func (m *Mgmt) RenameHost(name, actor string) (msg, dnsErr string, err error) {
	name, err = core.CleanHostname(name)
	if err != nil {
		return "", "", err
	}
	old := core.HostnameNow()
	if name == old {
		if !strings.Contains(name, ".") {
			return "the host is already called " + name, "", nil
		}
		reg, bad := m.registerHost(name, old, actor)
		return "the host is already called " + name + "; " + reg, bad, nil
	}
	hosts, herr := os.ReadFile(core.HostsPath)
	newHosts, hasEntry := core.RewriteHosts(string(hosts), old, name)
	if herr != nil && !os.IsNotExist(herr) {
		return "", "", fmt.Errorf("cannot read %s: %v", core.HostsPath, herr)
	}
	setName := func(n string) error {
		if err := core.HostRenameRun("hostnamectl", "set-hostname", n); err == nil {
			return nil
		}
		// no systemd-hostnamed: the kernel name and the file that sets it at boot
		if err := core.HostRenameRun("hostname", n); err != nil {
			return err
		}
		return os.WriteFile(core.HostnamePath, []byte(n+"\n"), 0o644)
	}
	if err := setName(name); err != nil {
		return "", "", fmt.Errorf("could not change the host name: %v", err)
	}
	if hasEntry {
		if err := core.HostsWrite(core.HostsPath, []byte(newHosts)); err != nil {
			_ = setName(old)
			return "", "", fmt.Errorf("could not update %s (the host name was put back): %v", core.HostsPath, err)
		}
	}
	core.Warnf("host: %q renamed the host from %s to %s", actor, old, name)
	msg = "the host is now called " + name
	if strings.Contains(name, ".") {
		reg, bad := m.registerHost(name, old, actor)
		msg, dnsErr = msg+"; "+reg, bad
	}
	return msg, dnsErr, nil
}

// registerHost puts this host's full name into DNS: the first IPv4 and the first IPv6 address of the node (the
// address and PTR records), and removes the old name's records.  It returns one sentence saying how that went and, when something failed, the reason alone.
func (m *Mgmt) registerHost(fqdn, old, actor string) (msg, failure string) {
	if m.regNameFn == nil {
		f := "registration is not available on this node"
		return "DNS was not updated: " + f, f
	}
	// the old record: the old host name when it was a full name, else its short name in the new name's domain
	oldFqdn := ""
	switch {
	case old == fqdn:
	case strings.Contains(old, "."):
		oldFqdn = old
	case old != "" && old != strings.SplitN(fqdn, ".", 2)[0]:
		oldFqdn = old + "." + strings.SplitN(fqdn, ".", 2)[1]
	}
	var addrs []netip.Addr
	var have4, have6 bool
	for _, s := range core.AddrList(core.EthernetAddrs()) {
		a, err := netip.ParseAddr(s)
		if err != nil {
			continue
		}
		a = a.Unmap()
		if a.Is4() && !have4 {
			have4 = true
			addrs = append(addrs, a)
		} else if a.Is6() && !a.IsLinkLocalUnicast() && !have6 {
			have6 = true
			addrs = append(addrs, a)
		}
	}
	if len(addrs) == 0 {
		f := "this node has no address to register"
		return "DNS was not updated: " + f, f
	}
	var fails []string
	for _, a := range addrs {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		lines, err := m.regNameFn(ctx, fqdn, oldFqdn, a)
		cancel()
		core.Warnf("host: %q registered %s as %s in DNS: %s", actor, a, fqdn, strings.Join(lines, "; "))
		if err != nil {
			fails = append(fails, err.Error())
		}
	}
	if len(fails) > 0 {
		f := strings.Join(fails, "; ")
		return "DNS was not fully updated for " + fqdn + ": " + f, f
	}
	return "registered " + fqdn + " in DNS", ""
}

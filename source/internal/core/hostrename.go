package core

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

// Renaming the host (the node menu's Rename, `dnsdir --hostname NAME`): the operating system's host name and its entry in
// /etc/hosts.  The name the Topology drawing shows for a node is the host name the node reports, so it follows within a
// few seconds.

var (
	HostsPath    = "/etc/hosts"
	HostnamePath = "/etc/hostname"
	// hostRenameRun runs a command (replaceable in tests)
	HostRenameRun = func(name string, args ...string) error {
		out, err := exec.Command(name, args...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("%s: %v: %s", name, err, strings.TrimSpace(string(out)))
		}
		return nil
	}
	HostsWrite  = WriteFileAtomic
	HostnameNow = func() string { h, _ := os.Hostname(); return h }
	hostLabelRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
)

// cleanHostname lowercases and checks a host name: letters, digits and hyphens in labels of 1–63 characters separated by
// dots, at most 253 characters in all (RFC 1123).
func CleanHostname(s string) (string, error) {
	s = strings.ToLower(strings.TrimSpace(s))
	if s == "" {
		return "", errors.New("give a host name")
	}
	if len(s) > 253 {
		return "", errors.New("a host name can be at most 253 characters")
	}
	for _, l := range strings.Split(s, ".") {
		if !hostLabelRe.MatchString(l) {
			return "", errors.New("a host name uses letters, digits and - in parts of up to 63 characters (no leading or trailing -), separated by dots")
		}
	}
	return s, nil
}

// rewriteHosts replaces the old host name by the new one on every address line of an /etc/hosts body: the full name, and the
// short name (the part before the first dot) when the old name had one.  Comments, spacing and every other name stay.  ok says
// whether any line named the old host.
func RewriteHosts(body, old, name string) (out string, ok bool) {
	short := func(s string) string { return strings.SplitN(s, ".", 2)[0] }
	tok := regexp.MustCompile(`\S+|\s+`)
	lines := strings.Split(body, "\n")
	for i, ln := range lines {
		code, comment := ln, ""
		if k := strings.Index(ln, "#"); k >= 0 {
			code, comment = ln[:k], ln[k:]
		}
		parts := tok.FindAllString(code, -1)
		n := 0 // index of the non-blank field: the first is the address
		for j, p := range parts {
			if strings.TrimSpace(p) == "" {
				continue
			}
			if n > 0 {
				switch {
				case p == old:
					parts[j], ok = name, true
				case strings.Contains(old, ".") && p == short(old):
					parts[j], ok = short(name), true
				}
			}
			n++
		}
		lines[i] = strings.Join(parts, "") + comment
	}
	return strings.Join(lines, "\n"), ok
}

// writeFileAtomic replaces path with data through a temporary file next to it, keeping the file's mode.
func WriteFileAtomic(path string, data []byte) error {
	mode := os.FileMode(0o644)
	if st, err := os.Stat(path); err == nil {
		mode = st.Mode().Perm()
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".dnsdir-hosts-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

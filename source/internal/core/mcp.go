package core

import (
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"sync"
	"time"
)

// normMCPACL checks the access list and writes each entry the same way: "10.1.0.0/24", "host.example.com", "10.1.1.50 rw".
func normMCPACL(list []string) ([]string, error) {
	if len(list) > 64 {
		return nil, errors.New("mcp: at most 64 entries in the access list")
	}
	mode := map[string]string{}
	var order []string
	for _, s := range list {
		f := strings.Fields(s)
		if len(f) == 0 {
			continue
		}
		if len(f) > 2 {
			return nil, fmt.Errorf("mcp: access list: %q: an address or network, then ro or rw", s)
		}
		rw := false
		if len(f) == 2 {
			switch strings.ToLower(f[1]) {
			case "rw", "read-write", "readwrite":
				rw = true
			case "ro", "read-only", "readonly":
			default:
				return nil, fmt.Errorf("mcp: access list: %q: the access is ro or rw", s)
			}
		}
		n, err := normACL("mcp", f[:1])
		if err != nil {
			return nil, err
		}
		t := n[0]
		if rw {
			if _, err := netip.ParseAddr(t); err != nil {
				return nil, fmt.Errorf("mcp: access list: %q: read-write is for a single address, not a network or a host name", s)
			}
		}
		if _, ok := mode[t]; !ok {
			order = append(order, t)
		}
		if rw || mode[t] == "" {
			mode[t] = map[bool]string{true: "rw", false: "ro"}[rw || mode[t] == "rw"]
		}
	}
	out := make([]string, 0, len(order))
	for _, t := range order {
		if mode[t] == "rw" {
			t += " rw"
		}
		out = append(out, t)
	}
	return out, nil
}

var mcpACLCache struct {
	sync.Mutex
	key    string
	at     time.Time
	ro, rw []netip.Prefix
}

// mcpKeys is the keys that may use the endpoint from any address (mcpkeys.go).
func (s *Supervisor) McpKeys() []MCPKey {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	if s.Dc == nil {
		return nil
	}
	return s.Dc.DNS.MCPKeys
}

// mcpAccess says what a caller from this address may do: "rw", "ro" or "" (nothing).  Host names are looked up again
// after a minute, not for every request.
func (s *Supervisor) McpAccess(from netip.Addr) string {
	s.Mu.Lock()
	var acl []string
	if s.Dc != nil {
		acl = s.Dc.DNS.MCPACL
	}
	s.Mu.Unlock()
	if len(acl) == 0 {
		return ""
	}
	c := &mcpACLCache
	c.Lock()
	key := strings.Join(acl, ",")
	if c.key != key || time.Since(c.at) >= time.Minute {
		var ro, rw []string
		for _, e := range acl {
			f := strings.Fields(e)
			if len(f) == 2 && f[1] == "rw" {
				rw = append(rw, f[0])
			} else {
				ro = append(ro, f[0])
			}
		}
		c.key, c.at, c.ro, c.rw = key, time.Now(), expandACL(ro), expandACL(rw)
	}
	ro, rw := c.ro, c.rw
	c.Unlock()
	from = from.Unmap()
	switch {
	case inNets(rw, from):
		return "rw"
	case inNets(ro, from):
		return "ro"
	}
	return ""
}

// apiRoute is one route of the GUI's API (apiroutes.go).
type ApiRoute struct {
	Method string   `json:"method"`
	Path   string   `json:"path"`
	Query  []string `json:"query,omitempty"`
}

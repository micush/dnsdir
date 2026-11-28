package core

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"
)

// MCP keys: besides the address list (mcp_acl), a caller may present a key, so an assistant on a laptop whose address
// changes (DHCP, VPN, Wi-Fi) can still connect.  The key goes in the request header "Authorization: Bearer KEY".  A
// valid key gives its access (ro or rw) from any address; the address list still applies too, and the caller gets the
// higher of the two.  A key that is sent but matches none is refused outright (401), never quietly ignored, so a typo
// shows at once.
//
// The key is kept in the configuration beside its SHA-256 hash, as the gateway keys and the device logins are (so it
// is in the cluster and the configuration history too, is never shown to an MCP caller or a read-only account, and
// can be shown again from Configure ▸ Monitoring ▸ MCP ▸ Keys, where the Key box has an eye).  The hash is what a
// request is checked against.  A key made before the key was kept has only a hash and cannot be shown: Replace key
// makes it a new one.  A new key may be given in "key" (the GUI does this, as may edit_config or a hand-edited file);
// the check works out "hash" from it.

const (
	mcpKeysMax    = 32
	mcpKeyMinLen  = 32 // a key given by hand must be at least this long
	mcpKeyNameMax = 40
)

// MCPKey is one key that may use the MCP endpoint.
type MCPKey struct {
	Name    string `json:"name"`              // who or what holds it ("laptop", "claude-ops"); the caller is logged as mcp:NAME@ADDRESS
	Access  string `json:"access"`            // "ro" or "rw"
	Hash    string `json:"hash,omitempty"`    // "sha256:" and the hex hash of the key (worked out from Key when there is one)
	Key     string `json:"key,omitempty"`     // the key itself; empty for a key made before it was kept
	Created int64  `json:"created,omitempty"` // unix time the key was added
}

func McpKeyHash(key string) string {
	h := sha256.Sum256([]byte(key))
	return "sha256:" + hex.EncodeToString(h[:])
}

// normMCPKeys checks the keys, turns a new key into its hash, and writes the access the same way ("ro" when not given).
func NormMCPKeys(list []MCPKey) ([]MCPKey, error) {
	if len(list) == 0 {
		return nil, nil
	}
	if len(list) > mcpKeysMax {
		return nil, fmt.Errorf("mcp: at most %d keys", mcpKeysMax)
	}
	out := make([]MCPKey, 0, len(list))
	names, hashes := map[string]bool{}, map[string]bool{}
	for _, k := range list {
		k.Name = strings.TrimSpace(k.Name)
		if k.Name == "" {
			return nil, errors.New("mcp: every key needs a name (who or what holds it)")
		}
		if len(k.Name) > mcpKeyNameMax || strings.IndexFunc(k.Name, func(r rune) bool {
			return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("._-", r))
		}) >= 0 {
			return nil, fmt.Errorf("mcp: key name %q: up to %d letters, digits, dots, dashes and underscores", k.Name, mcpKeyNameMax)
		}
		if names[strings.ToLower(k.Name)] {
			return nil, fmt.Errorf("mcp: two keys are named %q", k.Name)
		}
		names[strings.ToLower(k.Name)] = true
		switch strings.ToLower(strings.TrimSpace(k.Access)) {
		case "", "ro", "read-only", "readonly":
			k.Access = "ro"
		case "rw", "read-write", "readwrite":
			k.Access = "rw"
		default:
			return nil, fmt.Errorf("mcp: key %q: the access is ro or rw", k.Name)
		}
		if k.Key != "" {
			if strings.TrimSpace(k.Key) != k.Key || len(k.Key) < mcpKeyMinLen {
				return nil, fmt.Errorf("mcp: key %q: a key is at least %d characters, without spaces (Add key makes one)", k.Name, mcpKeyMinLen)
			}
			k.Hash = McpKeyHash(k.Key)
			if k.Created == 0 {
				k.Created = time.Now().Unix()
			}
		}
		h, ok := strings.CutPrefix(strings.ToLower(k.Hash), "sha256:")
		if b, err := hex.DecodeString(h); !ok || err != nil || len(b) != sha256.Size {
			return nil, fmt.Errorf("mcp: key %q has no key or hash: add it again", k.Name)
		}
		k.Hash = "sha256:" + h
		if hashes[k.Hash] {
			return nil, fmt.Errorf("mcp: key %q is the same key as another one", k.Name)
		}
		hashes[k.Hash] = true
		out = append(out, k)
	}
	return out, nil
}

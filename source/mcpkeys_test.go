package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"dnsdir/internal/core"
)

func testMCPKey() string {
	b := make([]byte, 32)
	rand.Read(b)
	return "dnsdir_" + base64.RawURLEncoding.EncodeToString(b)
}

func TestMCPKeyOpensFromAnyAddress(t *testing.T) {
	roKey, rwKey := testMCPKey(), testMCPKey()
	e, post := mcpEnv(t) // no address may use it
	keys, err := core.NormMCPKeys([]core.MCPKey{{Name: "reader", Key: roKey}, {Name: "laptop", Access: "rw", Key: rwKey}})
	if err != nil {
		t.Fatal(err)
	}
	sup := e.ws.Status.Sup()
	sup.Mu.Lock()
	sup.Dc.DNS.MCPKeys = keys
	sup.Mu.Unlock()
	init := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`
	list := `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`

	if code, _ := post(init); code != 403 {
		t.Fatalf("no key, no address: %d", code)
	}
	if code, _ := post(init, "Authorization", "Bearer "+testMCPKey()); code != 401 {
		t.Fatalf("wrong key: %d", code)
	}
	if code, _ := post(init, "Authorization", "Basic "+roKey); code != 401 {
		t.Fatalf("not Bearer: %d", code)
	}
	// read-only key: the read tools only, and a write is refused
	code, m := post(list, "Authorization", "Bearer "+roKey)
	if code != 200 || core.ContainsStr(toolNames(t, m), "edit_config") || !core.ContainsStr(toolNames(t, m), "get_config") {
		t.Fatalf("ro key: %d %v", code, m)
	}
	_, m = post(mcpCall("edit_config", `{"set":{"log_level":"debug"}}`), "Authorization", "Bearer "+roKey)
	if txt, isErr := toolResult(t, m); !isErr || !strings.Contains(txt, "read-only") {
		t.Fatalf("ro key wrote: %s", txt)
	}
	// read-write key: a change, saved under the key's name
	_, m = post(mcpCall("edit_config", `{"set":{"log_level":"debug"}}`), "Authorization", "bearer "+rwKey)
	if txt, isErr := toolResult(t, m); isErr {
		t.Fatalf("rw key: %s", txt)
	}
	found := false
	for _, v := range e.mg.VersionsList() {
		if strings.Contains(v.Actor+" "+v.Note, "mcp:laptop@127.0.0.1") {
			found = true
		}
	}
	if !found {
		t.Fatalf("not saved as the key's name: %+v", e.mg.VersionsList())
	}
	// the address list still counts, and the higher access wins
	sup.Mu.Lock()
	sup.Dc.DNS.MCPACL = []string{"127.0.0.1"}
	sup.Mu.Unlock()
	if code, m := post(list); code != 200 || core.ContainsStr(toolNames(t, m), "edit_config") {
		t.Fatalf("address only: %d", code)
	}
	if _, m := post(list, "Authorization", "Bearer "+rwKey); !core.ContainsStr(toolNames(t, m), "edit_config") {
		t.Fatal("ro address + rw key is not rw")
	}
	if code, _ := post(list, "Authorization", "Bearer "+testMCPKey()); code != 401 {
		t.Fatalf("a wrong key from an allowed address: %d", code)
	}
}

// A key added through the configuration is kept (to be shown again in the GUI) with its hash, and is in no MCP answer.
func TestMCPKeyIsKeptAndHidden(t *testing.T) {
	e, post := mcpEnv(t, "127.0.0.1 rw")
	k := testMCPKey()
	set, _ := json.Marshal(map[string]any{"dns": map[string]any{"mcp_keys": []any{map[string]any{"name": "laptop", "access": "rw", "key": k}}}})
	_, m := post(mcpCall("edit_config", `{"set":`+string(set)+`}`))
	if txt, isErr := toolResult(t, m); isErr || strings.Contains(txt, k) {
		t.Fatalf("set: %s", txt)
	}
	dc, err := core.LoadConfig(e.conf)
	if err != nil || len(dc.DNS.MCPKeys) != 1 || dc.DNS.MCPKeys[0].Hash != core.McpKeyHash(k) || dc.DNS.MCPKeys[0].Key != k {
		t.Fatalf("saved: %v %+v", err, dc.DNS.MCPKeys)
	}
	if b, _ := os.ReadFile(e.conf); !strings.Contains(string(b), k) {
		t.Error("the key is not kept in the configuration, so it could not be shown again")
	}
	// but no MCP caller is shown it, and neither is a read-only account
	_, m = post(mcpCall("get_config", `{}`))
	if txt, _ := toolResult(t, m); strings.Contains(txt, k) {
		t.Fatalf("get_config shows the key: %s", txt)
	}
	// and it opens the endpoint, once the daemon has the configuration
	sup := e.ws.Status.Sup()
	sup.Mu.Lock()
	sup.Dc.DNS.MCPACL, sup.Dc.DNS.MCPKeys = nil, dc.DNS.MCPKeys
	sup.Mu.Unlock()
	if code, _ := post(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`, "Authorization", "Bearer "+k); code != 200 {
		t.Fatalf("the saved key: %d", code)
	}
}

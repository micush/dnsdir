package web

import (
	"testing"
)

// The rename is aimed at another node through the relay like the other node actions.
func TestHostRenameIsRelayable(t *testing.T) {
	if err := ProxyAllowed("POST", "/api/host/rename"); err != nil {
		t.Fatal(err)
	}
}

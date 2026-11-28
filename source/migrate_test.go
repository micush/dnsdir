package main

import (
	"path/filepath"
	"testing"

	"dnsdir/internal/core"
)

func TestDefaultLocations(t *testing.T) {
	if core.ConfPath != "/var/lib/dnsdir/dnsdir.conf" || filepath.Dir(core.ConfPath) != defaultStateDir {
		t.Fatalf("the config lives in the state directory: %s vs %s", core.ConfPath, defaultStateDir)
	}
	if core.StatusSocket != "/run/dnsdir/dnsdir.sock" {
		t.Fatalf("socket: %s", core.StatusSocket)
	}
}

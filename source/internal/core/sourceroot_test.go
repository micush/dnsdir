package core

import (
	"os"
	"path/filepath"
	"testing"
)

// sourceRoot is the source directory (the one with go.mod), from wherever the test runs.
func sourceRoot(t *testing.T) string {
	t.Helper()
	root, _ := os.Getwd()
	for {
		if _, err := os.Stat(filepath.Join(root, "go.mod")); err == nil {
			return root
		}
		up := filepath.Dir(root)
		if up == root {
			t.Fatal("no go.mod above the test's directory")
		}
		root = up
	}
}

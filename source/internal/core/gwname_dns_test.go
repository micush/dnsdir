package core

import (
	"testing"
)

func TestGroupNameForDNSPage(t *testing.T) {
	s := &Supervisor{Dc: &DaemonConfig{Groups: []GroupConfig{{GroupID: 2, Name: "Office DNS"}, {GroupID: 3}}}}
	if got := s.GroupName(2); got != "Office DNS" {
		t.Fatalf("groupName(2) = %q", got)
	}
	if got := s.GroupName(3); got != "" {
		t.Fatalf("an unnamed gateway must give an empty name, got %q", got)
	}
	if got := s.GroupName(9); got != "" {
		t.Fatalf("an unknown gateway must give an empty name, got %q", got)
	}
	if got := (&Supervisor{}).GroupName(1); got != "" {
		t.Fatalf("no config must give an empty name, got %q", got)
	}
}

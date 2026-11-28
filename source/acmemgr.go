package main

import (
	"dnsdir/internal/cluster"
	"dnsdir/internal/core"
)

// CertFor is the certificate of a target: "gui" or "dns" (ACMEHost).
func (m *Mgmt) CertFor(target string) *core.CertManager {
	if target == "gui" {
		return m.certs
	}
	return m.dnscerts
}

// IsPrimary says whether this node orders certificates: the primary, or a node outside a cluster (ACMEHost).
func (m *Mgmt) IsPrimary() bool {
	return m.cl == nil || !m.cl.Enabled() || m.cl.Snapshot().Role == cluster.RolePrimary
}

// HasSchedTask says whether the Scheduler has a task with this action (ACMEHost).
func (m *Mgmt) HasSchedTask(action string) bool {
	if m.sched == nil {
		return false
	}
	for _, t := range m.sched.Status().Tasks {
		if t.Action == action {
			return true
		}
	}
	return false
}

// AddSchedTask adds a task to the Scheduler (ACMEHost).
func (m *Mgmt) AddSchedTask(t core.SchedTask, by string) error {
	_, err := m.SchedSet(t, by)
	return err
}

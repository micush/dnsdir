package core

// The rules of the alerts (see alerts.go) and what they read.

var AlertDefs = []alertDef{
	{ID: "upstream_down", Title: "Upstream server down", Subject: "upstream server", Kind: "updown", Sev: "warning", On: true, Fix: []string{"recheck"}, Go: "dns"},
	{ID: "fallback_down", Title: "Fallback server not answering", Subject: "fallback server", Kind: "updown", Sev: "warning", On: true, Fix: []string{"recheck"}, Go: "dns"},
	{ID: "fallback_in_use", Title: "Only fallback servers in use", Subject: "pool", Kind: "updown", Sev: "warning", On: true, Fix: []string{"recheck"}, Go: "dns"},
	{ID: "listener_down", Title: "DNS listener down", Subject: "gateway", Kind: "updown", Sev: "critical", On: true, Fix: []string{"restart_dns"}, Go: "gateways"},
	{ID: "no_active_gateway", Title: "No active gateway", Subject: "gateway", Kind: "updown", Sev: "critical", On: true, Go: "gateways"},
	{ID: "servfail_high", Title: "Many queries fail", Subject: "pool", Kind: "value", Sev: "warning", On: true, Unit: "% SERVFAIL", Thresh: 5, ForMin: 10, Fix: []string{"recheck", "flush_cache"}, Go: "stats"},
	{ID: "no_queries", Title: "No queries received", Subject: "pool", Kind: "updown", Sev: "info", On: false, DefMode: "minutes", DefAfter: 15, Go: "stats"},
	{ID: "certificate_expiring", Title: "Certificate about to expire", Subject: "certificate", Kind: "value", Sev: "warning", On: true, Unit: "days left", Below: true, Thresh: 14, ForMin: 0, Fix: []string{"renew_certificate"}, Go: "cfg_web"},
	{ID: "backup_failed", Title: "Backup failed", Subject: "", Kind: "updown", Sev: "warning", On: true, DefMode: "minutes", DefAfter: 30, Go: "cfg_backup"},
	{ID: "cpu_high", Title: "CPU busy", Subject: "", Kind: "value", Sev: "warning", On: true, Unit: "% CPU", Thresh: 90, ForMin: 15, Go: "host"},
	{ID: "memory_high", Title: "Memory nearly full", Subject: "", Kind: "value", Sev: "warning", On: true, Unit: "% memory", Thresh: 90, ForMin: 15, Go: "host"},
	{ID: "disk_full", Title: "Disk nearly full", Subject: "filesystem", Kind: "value", Sev: "warning", On: true, Unit: "% full", Thresh: 90, ForMin: 10, Go: "host"},
}

func AlertDefByID(id string) (alertDef, bool) {
	for _, d := range AlertDefs {
		if d.ID == id {
			return d, true
		}
	}
	return alertDef{}, false
}

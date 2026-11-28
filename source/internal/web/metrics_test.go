package web

import (
	"encoding/json"
	"io/fs"
	"os"
	"regexp"
	"strings"
	"testing"
)

func TestMetricsExampleFilesUseOnlyExportedMetrics(t *testing.T) {
	// the metrics are written by the status server (metrics.go in source/); this package's metrics.go serves them
	var src []byte
	for _, f := range []string{"../../metrics.go", "metrics.go"} {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		src = append(append(src, b...), '\n')
	}
	dash, err := fs.ReadFile(WebFS, "webui/grafana-dashboard.json")
	if err != nil || !json.Valid(dash) {
		t.Fatalf("the dashboard is missing or not JSON: %v", err)
	}
	rules, err := fs.ReadFile(WebFS, "webui/prometheus-alerts.yml")
	if err != nil || len(rules) == 0 {
		t.Fatalf("the alert rules are missing: %v", err)
	}
	re := regexp.MustCompile(`dnsdir_[a-z_]+`)
	for _, f := range [][]byte{dash, rules} {
		for _, n := range re.FindAll(f, -1) {
			if !strings.Contains(string(src), `"`+string(n)+`"`) {
				t.Errorf("%s is used in an example file but metrics.go does not write it", n)
			}
		}
	}
}

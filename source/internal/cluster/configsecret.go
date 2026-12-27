package cluster

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
)

// The one-line summary of a configuration change is printed in the log and listed on Operate ▸ History.  It says that a secret changed,
// never what it is or was.

var secretName = regexp.MustCompile(`(?i)(^|_)(pass|passwd|password|secret|token|key|keys|psk|cookie|code|auth|community|communities)($|_)`)

// secretSetting says whether what a setting holds is a secret: its name says so, and it is a text, a list or an object (a number such
// as min_password_length is none, nor is the name of a file).
func secretSetting(name string, vals ...any) bool {
	if !secretName.MatchString(name) || strings.HasSuffix(name, "_file") {
		return false
	}
	for _, v := range vals {
		switch v.(type) {
		case string, []any, map[string]any:
			return true
		}
	}
	return false
}

// withoutSecrets is a copy of a value with the secrets in it hidden, however deep.  Of a web address the host stays: a webhook has its
// token in the path or behind the question mark.
func withoutSecrets(v any) any {
	b, err := json.Marshal(v)
	var c any
	if err != nil || json.Unmarshal(b, &c) != nil {
		return nil
	}
	var walk func(any) any
	walk = func(x any) any {
		switch t := x.(type) {
		case map[string]any:
			for k, e := range t {
				if secretSetting(k, e) && e != any("") {
					t[k] = "(hidden)"
				} else {
					t[k] = walk(e)
				}
			}
		case []any:
			for i := range t {
				t[i] = walk(t[i])
			}
		case string:
			if strings.Contains(t, "://") {
				u, err := url.Parse(t)
				if err != nil || u.Host == "" {
					return "(hidden)"
				}
				return u.Scheme + "://" + u.Host
			}
		}
		return x
	}
	return walk(c)
}

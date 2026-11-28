package web

import (
	"encoding/json"
	"net/http"
	"os"
	"os/user"
	"strings"

	"dnsdir/internal/core"
)

// Read-only accounts.  A member of web.read_group who is in none of the web.group groups signs in and sees
// everything the GUI shows, but cannot change anything: the one gate every request passes (authedCT) refuses
// every method but GET and HEAD, and keeps three things back that a GET would hand over whole: the
// configuration versions (the whole file, keys and passwords included), the keys and passwords inside the
// configuration the Configure pages read and the BGP and OSPF passwords of their own pages.  Logging out stays possible.

const readOnlyMsg = "This account is read-only: it can look at everything but cannot change anything."

// access says whether user may sign in and whether only to look: a member of a login group has full access,
// otherwise a member of a read-only group is let in read-only.  err is the lookup error of the login groups.
func (w *WebServer) access(user string, pol *core.WebConfig) (ok, readOnly bool, err error) {
	ok, err = w.Auth.InGroup(user, pol.Group)
	if ok {
		return true, false, nil
	}
	if pol.ReadGroup != "" {
		if ro, _ := w.Auth.InGroup(user, pol.ReadGroup); ro {
			return true, true, nil
		}
		err = nil // not in either: the plain "not a member" answer, whether or not the login groups exist here
	}
	return false, false, err
}

// ro reports whether s is a read-only account.
func (w *WebServer) ro(s *Session) bool {
	if s == nil {
		return false
	}
	w.Mu.Lock()
	defer w.Mu.Unlock()
	return s.ReadOnly
}

// readOnlyDenied is the rule: anything but a plain read is refused (logout excepted), and so are the pages
// that return a whole configuration file.
func readOnlyDenied(r *http.Request) bool {
	p := r.URL.Path
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return p != "/api/logout"
	}
	return p == "/api/versions/get" || p == "/api/versions/diff" || p == "/api/versions/download"
}

// redactRouting is what a read-only account is shown of the BGP and OSPF pages (bgp.* and ospf.*): the status with the
// neighbors' and interfaces' passwords hidden, as in the configuration the Configure pages read, and the secrets that
// FRR's own output can echo in the result of the last apply taken out.
func redactRouting(v any) any {
	out := redactSecrets(v)
	if m, ok := out.(map[string]any); ok {
		if ap, ok := m["applied"].(map[string]any); ok {
			if s, ok := ap["detail"].(string); ok {
				ap["detail"], _ = core.RedactText(s)
			}
		}
	}
	return out
}

// secretKeys are the configuration keys whose values a read-only account is not shown.
var SecretKeys = map[string]bool{"key": true, "password": true, "register_key": true, "secret": true, "sso_google_client_secret": true, "sso_entra_client_secret": true, "sso_oidc_client_secret": true, "ldap_bind_password": true}

// redactSecrets returns v (a configuration) as generic JSON with the values of secretKeys replaced.
func redactSecrets(v any) any {
	b, err := json.Marshal(v)
	if err != nil {
		return map[string]any{}
	}
	var out any
	if json.Unmarshal(b, &out) != nil {
		return map[string]any{}
	}
	var walk func(x any)
	walk = func(x any) {
		switch t := x.(type) {
		case map[string]any:
			for k, e := range t {
				if s, ok := e.(string); ok && SecretKeys[strings.ToLower(k)] && s != "" {
					t[k] = "(hidden)"
					continue
				}
				walk(e)
			}
		case []any:
			for _, e := range t {
				walk(e)
			}
		}
	}
	walk(out)
	return out
}

// ensureReadGroup makes the default read-only group (the one the installer creates) when it is in the setting and
// missing, so a daemon updated from the web page or by hand, which never ran install.sh, has it too and the Users
// page has a group to put people in.  Only the default name is ever created, and only by root; a directory group
// is never made here.
func EnsureReadGroup(cfg core.WebConfig) {
	def := core.DefaultWeb().ReadGroup
	if os.Geteuid() != 0 || def == "" {
		return
	}
	found := false
	for _, g := range SplitGroups(cfg.ReadGroup) {
		if g == def {
			found = true
		}
	}
	if !found {
		return
	}
	if _, err := user.LookupGroup(def); err == nil {
		return
	}
	if out, err := core.UsersRun("", "groupadd", "--system", def); err != nil {
		core.Warnf("web: could not create the read-only group %q: %s", def, core.FirstNonEmpty(out, err.Error()))
		return
	}
	core.Infof("web: created the read-only group %q (add people on the Users page)", def)
}

// hiddenRepo is what a read-only account gets for the online repository; the page shows only "https://github.com".
const hiddenRepo = "(hidden)"

// redactUpdate takes the online repository out of the upgrade status or history: a read-only account sees the host
// name of the repository, not the owner and name after it.  The "repo" events of the history name the repository, so
// their text goes too.  The value given in is not changed.
func redactUpdate(v any) any {
	hide := func(evs []core.UpdateEvent) []core.UpdateEvent {
		if evs == nil {
			return nil
		}
		out := append([]core.UpdateEvent(nil), evs...)
		for i := range out {
			if out[i].Kind == "repo" {
				out[i].Detail = ""
			}
		}
		return out
	}
	switch t := v.(type) {
	case core.UpdateView:
		t.Intent.Repo = hiddenRepo
		t.History = hide(t.History)
		if t.Last != nil && t.Last.Kind == "repo" {
			l := *t.Last
			l.Detail = ""
			t.Last = &l
		}
		return t
	case []core.UpdateEvent:
		return hide(t)
	}
	return v
}

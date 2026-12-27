package web

import (
	"encoding/json"
	"errors"
	"time"

	"dnsdir/internal/core"
)

// A sign-in holds on every node of the cluster.  The browser keeps talking to an address (a node's own, a gateway's VIP, an
// anycast address); when that address moves to another node, or another node answers it, the cookie must still be good there.
// So a node tells the others when someone signs in, signs out, or keeps using a session (at most every shareTouch), over the
// cluster's signed channel, and a node that is handed a cookie it does not know asks the others once before it shows the
// login page.  Only the session's key (the hash of the cookie, as on disk) travels, never the cookie.  The node that takes a
// session over checks the account again (group, directory) with its first request, as it does after a restart.

// SessionShare is the node's side: it reaches the other nodes (mgmt.go).
type SessionShare interface {
	PushSession(msg SessionMsg)          // to every other node, in the background
	FetchSession(key string) *SessionRec // the first other node that has it, or nil
}

// SessionMsg is what a node sends: a session to keep (put), to drop (gone), or a question for one (get).
type SessionMsg struct {
	Op  string      `json:"op"`
	Key string      `json:"key,omitempty"`
	Rec *SessionRec `json:"rec,omitempty"`
}

type shareBox struct{ s SessionShare }

const (
	shareTouch = time.Minute      // a session in use is told to the others at most this often
	missFor    = 30 * time.Second // a cookie no node knew is not asked about again for this long
	missMax    = 1000
)

// SetSessionShare connects the web server to the other nodes (nil: this node alone).
func (w *WebServer) SetSessionShare(s SessionShare) {
	if s == nil {
		w.share.Store(nil)
		return
	}
	w.share.Store(&shareBox{s})
}

func recOf(key string, s *Session) SessionRec {
	return SessionRec{Key: key, User: s.User, CSRF: s.Csrf, Created: s.Created.Unix(), Last: s.Last.Unix(), RO: s.ReadOnly, IP: s.Ip, SSO: s.sso, SSOProv: s.ssoProv, LDAP: s.ldap}
}

// live is a record that has not run out; its session has Checked at zero, so the account is looked at with its first request.
func (w *WebServer) live(r *SessionRec) *Session {
	now := time.Now()
	created, last := time.Unix(r.Created, 0), time.Unix(r.Last, 0)
	if r.Key == "" || r.User == "" || r.CSRF == "" || now.Sub(created) > sessionMaxAge || now.Sub(last) > w.Policy.Load().SessionIdle() {
		return nil
	}
	return &Session{User: r.User, Csrf: r.CSRF, Created: created, Last: last, ReadOnly: r.RO, Ip: r.IP, sso: r.SSO, ssoProv: r.SSOProv, ldap: r.LDAP}
}

// pushSession tells the other nodes of a session (s) or of its end (gone).  It does not wait for them.  The caller does not
// hold w.Mu.
func (w *WebServer) pushSession(key string, s *Session, gone bool) {
	m := SessionMsg{Op: "gone", Key: key}
	if !gone {
		w.Mu.Lock()
		r := recOf(key, s)
		w.Mu.Unlock()
		m = SessionMsg{Op: "put", Key: key, Rec: &r}
	}
	w.pushRec(m)
}

func (w *WebServer) pushRec(m SessionMsg) {
	if b := w.share.Load(); b != nil {
		go b.s.PushSession(m)
	}
}

// adoptShared asks the other nodes for a session this node does not have, and keeps it when one does.
func (w *WebServer) adoptShared(key string) *Session {
	b := w.share.Load()
	if b == nil {
		return nil
	}
	now := time.Now()
	w.missMu.Lock()
	if t, ok := w.missed[key]; ok && now.Sub(t) < missFor {
		w.missMu.Unlock()
		return nil
	}
	w.missMu.Unlock()
	r := b.s.FetchSession(key)
	var s *Session
	if r != nil && r.Key == key {
		s = w.live(r)
	}
	if s == nil {
		w.missMu.Lock()
		if w.missed == nil || len(w.missed) >= missMax {
			w.missed = map[string]time.Time{}
		}
		w.missed[key] = now
		w.missMu.Unlock()
		return nil
	}
	s.pushed = now
	w.Mu.Lock()
	if o := w.Sessions[key]; o != nil { // pushed meanwhile
		s = o
	} else {
		w.Sessions[key] = s
	}
	w.Mu.Unlock()
	w.saveSessions()
	core.Infof("web: session of %q taken over from another node (signed in from %s)", s.User, core.FirstNonEmpty(s.Ip, "an unknown address"))
	return s
}

// PeerSession answers another node (POST /cluster/websession): keeps or drops a session it signed in, or says whether this
// node has one.
func (w *WebServer) PeerSession(body []byte) (any, error) {
	var m SessionMsg
	if err := json.Unmarshal(body, &m); err != nil {
		return nil, err
	}
	switch m.Op {
	case "put":
		if m.Rec == nil || m.Rec.Key != m.Key {
			return nil, errors.New("put: no session")
		}
		s := w.live(m.Rec)
		if s == nil {
			return map[string]any{"ok": true}, nil
		}
		w.Mu.Lock()
		if o := w.Sessions[m.Key]; o != nil {
			if s.Last.After(o.Last) {
				o.Last = s.Last // used on the other node meanwhile
			}
		} else {
			s.pushed = time.Now()
			w.Sessions[m.Key] = s
		}
		w.Mu.Unlock()
		w.missMu.Lock()
		delete(w.missed, m.Key)
		w.missMu.Unlock()
		w.saveSessions()
	case "gone":
		w.Mu.Lock()
		_, had := w.Sessions[m.Key]
		delete(w.Sessions, m.Key)
		w.Mu.Unlock()
		if had {
			w.saveSessions()
		}
	case "get":
		w.Mu.Lock()
		s := w.Sessions[m.Key]
		var r *SessionRec
		if s != nil {
			x := recOf(m.Key, s)
			r = &x
		}
		w.Mu.Unlock()
		if r != nil && w.live(r) == nil {
			r = nil
		}
		return map[string]any{"ok": true, "rec": r}, nil
	default:
		return nil, errors.New("unknown op " + m.Op)
	}
	return map[string]any{"ok": true}, nil
}

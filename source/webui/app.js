"use strict";
// AnyName web GUI. No framework, no innerHTML: every value from the server goes
// through textContent, so nothing it returns can inject markup.

(() => {
  const POLL_MS = 2000;
  const state = { prefill: {}, topo: { list: [], gid: null, action: null }, session: null, tab: "topology", timer: null, cfg: null, cfgMode: "form", cfgInfo: null,
    target: null, nodes: [], clustered: false }; // target: address of the node being driven, null = this one
  const root = document.getElementById("app");

  // Theme: Auto follows the system (prefers-color-scheme); Light and Dark force one.  The choice is kept in this browser only.
  const THEMES = [["auto", "Auto"], ["light", "Light"], ["dark", "Dark"]];
  const themeGet = () => { try { const t = localStorage.getItem("theme"); return THEMES.some(([k]) => k === t) ? t : "auto"; } catch (_) { return "auto"; } };
  const themeApply = (t) => { if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; };
  themeApply(themeGet());
  function themeToggle() {
    const svg = (tag, a) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
    const ICON = {
      auto: () => [svg("circle", { cx: 8, cy: 8, r: 6 }), svg("path", { d: "M8 2a6 6 0 0 1 0 12z", fill: "currentColor" })],
      light: () => [svg("circle", { cx: 8, cy: 8, r: 3 }), ...[0, 45, 90, 135, 180, 225, 270, 315].map((a) => svg("path", { d: "M8 1.2v1.6", transform: "rotate(" + a + " 8 8)" }))],
      dark: () => [svg("path", { d: "M13.4 9.6A5.6 5.6 0 0 1 6.4 2.6a5.6 5.6 0 1 0 7 7z" })],
    };
    const btn = h("button", { class: "theme-btn", type: "button" });
    const draw = () => {
      const t = themeGet(), i = THEMES.findIndex(([k]) => k === t), next = THEMES[(i + 1) % THEMES.length];
      const s = svg("svg", { viewBox: "0 0 16 16", width: 16, height: 16, fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "aria-hidden": "true" });
      for (const e of ICON[t]()) s.append(e);
      btn.replaceChildren(s);
      btn.title = "Theme: " + THEMES[i][1] + (t === "auto" ? " (follows the system)" : "") + ". Click for " + next[1] + ".";
      btn.setAttribute("aria-label", btn.title);
    };
    btn.addEventListener("click", () => {
      const next = THEMES[(THEMES.findIndex(([k]) => k === themeGet()) + 1) % THEMES.length][0];
      try { if (next === "auto") localStorage.removeItem("theme"); else localStorage.setItem("theme", next); } catch (_) { /* no storage: lasts until reload */ }
      themeApply(next); draw();
    });
    draw();
    return h("div", { class: "nav-theme" }, btn);
  }

  // The daemon puts its version in BUILD when it serves this file. After an upgrade the daemon restarts with a new
  // interface; a page left open notices (the session says which version answers) and reloads itself, but not while
  // a dialog is open, a field is being typed in, or a Configure page is open (it may hold changes not yet saved).
  const BUILD = "@@BUILD@@";
  let reloading = false;
  function checkBuild(v) {
    if (reloading || BUILD.charAt(0) === "@" || !v || String(v) === BUILD) return;
    reloading = true;
    const go = () => {
      const a = document.activeElement, typing = a && (a.tagName === "TEXTAREA" || a.tagName === "SELECT" || (a.tagName === "INPUT" && a.type !== "checkbox" && a.type !== "radio" && a.type !== "button"));
      if (document.querySelector("dialog[open]") || typing || String(state.tab).startsWith("cfg")) { setTimeout(go, 3000); return; }
      location.reload();
    };
    go();
  }
  setInterval(() => {
    if (!state.session || document.hidden || reloading) return;
    api("GET", "/api/session", undefined, true).then((s) => checkBuild(s && s.version)).catch(() => { /* the daemon is restarting: look again next time */ });
  }, 15000);

  // ── DOM helper ────────────────────────────────────────────────────────────
  // A filter box: words must all match (AND, also written out); OR makes alternatives; a ! before a word (!x), or NOT, means "does not match".
  // "a AND !b" and "a !b" both find what has a and not b; "a OR c" finds either.  `match(test)` asks test(word) for each word.
  function parseFilter(text) {
    const groups = [[]];
    let pend = false;   // a "not" waits for the word it applies to
    for (const raw of String(text || "").toLowerCase().split(/\s+/).filter(Boolean)) {
      if (raw === "and") { pend = false; continue; }
      if (raw === "or") { pend = false; if (groups[groups.length - 1].length) groups.push([]); continue; }
      if (raw === "not") { pend = !pend; continue; }
      const w = raw.replace(/^!+/, ""), neg = ((raw.length - w.length) % 2 === 1) !== pend;
      pend = false;
      if (w) groups[groups.length - 1].push({ w, neg });
    }
    const gs = groups.filter((g) => g.length);
    return { empty: !gs.length, match: (test) => !gs.length || gs.some((g) => g.every((t) => !!test(t.w) !== t.neg)) };
  }
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) { el.addEventListener(k.slice(2), v); (el.__on = el.__on || {})[k.slice(2)] = v; }
      else if (k === "value") el.value = v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

  // morph makes the children of dst the same as the children of src, reusing the elements that are already there (only
  // their text and attributes are patched).  A page that is redrawn on a timer uses it so that what the browser keeps
  // about an element survives the redraw: the position of a horizontal scroll bar, a text selection.  Emptying a
  // container and building it again, which these pages did, destroys every scroll box in it, so a scroll bar that had been
  // moved sprang back and the bars flashed on every redraw.  Only for markup without event handlers: the handlers are
  // not copied.  An inline style is skipped too (the page's policy allows it only through the CSSOM, so the caller sets it).
  function morph(dst, src) {
    const from = Array.from(src.childNodes);
    from.forEach((s, i) => {
      const d = dst.childNodes[i];
      if (!d) { dst.appendChild(s); return; }
      if (d.nodeType !== s.nodeType || d.nodeName !== s.nodeName) { dst.replaceChild(s, d); return; }
      if (s.nodeType !== 1) { if (d.nodeValue !== s.nodeValue) d.nodeValue = s.nodeValue; return; }
      for (const at of Array.from(d.attributes)) if (at.name !== "style" && !s.hasAttribute(at.name)) d.removeAttribute(at.name);
      for (const at of Array.from(s.attributes)) if (at.name !== "style" && d.getAttribute(at.name) !== at.value) d.setAttribute(at.name, at.value);
      // handlers: the new element's replace the old ones (they close over the new data)
      const dOn = d.__on || {}, sOn = s.__on || {};
      for (const ev of Object.keys(dOn)) if (dOn[ev] !== sOn[ev]) d.removeEventListener(ev, dOn[ev]);
      for (const ev of Object.keys(sOn)) if (dOn[ev] !== sOn[ev]) d.addEventListener(ev, sOn[ev]);
      d.__on = sOn;
      // form state is a property, not an attribute; what the person is typing into is left alone
      if (d.nodeName === "INPUT" && d !== document.activeElement) { if (d.type === "checkbox" || d.type === "radio") d.checked = s.checked; else if (d.value !== s.value) d.value = s.value; }
      if (d.nodeName === "INPUT" || d.nodeName === "BUTTON") d.disabled = s.disabled;
      morph(d, s);
    });
    while (dst.childNodes.length > from.length) dst.removeChild(dst.lastChild);
  }
  // fill(el, ...kids): what `clear(el).append(...kids)` does, but el keeps the elements it already has (see morph), so the
  // scroll boxes inside it are not destroyed and re-created by every poll.
  const fill = (el, ...kids) => { morph(el, h("div", {}, ...kids)); return el; };
  // tc(text): a card heading in title case ("Upload a release" -> "Upload a Release").  Short joining words stay small (but not
  // first); a word that already has a capital after its first letter (BGP, NXDOMAIN, GUI) is left as it is.
  const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "nor", "of", "on", "or", "per", "the", "to", "via", "vs"]);
  const tc = (t) => (typeof t !== "string" ? t : t.replace(/(?<![\w'’])[A-Za-z][A-Za-z'’]*/g, (w, i) => ((i > 0 && SMALL_WORDS.has(w)) || /[A-Z]/.test(w.slice(1)) ? w : w[0].toUpperCase() + w.slice(1))));
  // Width (in chart units) the y-axis labels need: the chart's left margin grows with the longest label so big
  // numbers are never cut off.  ~6.6 units a character at the 11px axis font, plus the gap and a little edge room.
  const axisMargin = (labels, min) => Math.max(min, Math.ceil(Math.max(0, ...labels.map((t) => String(t).length)) * 6.6) + 14);
  const pill = (text, kind) => h("span", { class: "pill " + (kind || "") }, text);
  // what lldpd is doing on a node (GET /api/lldp), in a few words; the same as `dnsdir --lldp`
  const lldpWords = (st) => !st.installed ? "lldpd is not installed on this node"
    : st.running ? "Running" : st.enabled ? "Stopped: see the log" : "Stopped";
  const fmtMs = (n) => (n == null ? "–" : Number(n).toFixed(2));

  // ── API ───────────────────────────────────────────────────────────────────
  // Everything follows the node picked in the top bar (relayed through the node
  // you are logged in to) except the login itself.  The picker's own list of
  // nodes is asked of the login node explicitly (api(..., true)).
  // A text box in any table whose value is wider than the box shows the whole value in its tooltip (nothing when it fits,
  // and never over a tooltip a box was given on purpose).
  document.addEventListener("mouseover", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || t.type !== "text" || !t.closest("td")) return;
    if (t.title && !t.dataset.fit) return;
    t.dataset.fit = "1";
    t.title = t.scrollWidth > t.clientWidth ? t.value : "";
  });
  const LOCAL_API = /^\/api\/(login|logout|session|proxy|tshoot\/download|cache\/flush|cache\/clear)(\/|\?|$)/;
  // The Node menu's "Cluster" entry: Monitor ▸ Statistics and Monitor ▸ Node show every node's numbers added together
  // (the node you are logged in to asks the others).  Only those two pages offer it, and only their two requests change;
  // anything else a page asks goes to this node as before.
  const CLUSTER = "*cluster";
  // Statistics also offers each gateway: the nodes that serve it, added together like Cluster.  (The numbers are kept per node,
  // so a node that serves several gateways counts all its traffic in each.)
  const GW = "*gw:";
  const GW_TABS = ["stats", "host", "alerts", "capture", "log"];   // the pages that offer the gateways
  const isGw = () => typeof state.target === "string" && state.target.startsWith(GW);
  const gwLabel = (g) => g.name || String(g.vip4 || g.vip6 || "").split("/")[0] || "gateway " + g.group_id;
  const gwNodes = (g) => state.nodes.filter((p) => !(g.excluded_nodes || []).includes(p.node_id));   // the nodes that serve it
  const gwItems = () => (state.gws || []).map((g) => {
    const n = gwNodes(g).length;
    return n ? [GW + g.group_id, "Gateway " + gwLabel(g) + " (" + n + ")", false] : null;
  }).filter(Boolean);
  const pickedGw = () => (isGw() ? (state.gws || []).find((g) => String(g.group_id) === state.target.slice(GW.length)) || null : null);
  // the nodes a page about several nodes asks: every node for Cluster, a gateway's own for a gateway
  const pickedNodes = () => (state.target === CLUSTER ? state.nodes : pickedGw() ? gwNodes(pickedGw()) : []);
  const many = () => state.target === CLUSTER || isGw();
  // a request to one given node (this one directly, another through the relay), whatever the Node menu says
  const nodePath = (n, path) => (n.self ? path : "/api/proxy?node=" + encodeURIComponent(n.addr) + "&path=" + encodeURIComponent(path));
  const CLUSTER_TABS = ["stats", "host", "capture", "alerts", "log"];
  const CLUSTER_API = [[/^\/api\/qstats(\?|$)/, "/api/clusterstats"], [/^\/api\/host(\?|$)/, "/api/clusterhost"], [/^\/api\/qstats\/clear$/, "/api/clusterstats"]];
  function route(path) {
    if (isGw()) { const to = /^\/api\/qstats(\?|$)/.test(path) ? "/api/clusterstats" : /^\/api\/host(\?|$)/.test(path) ? "/api/clusterhost" : ""; return to ? path.replace(/^\/api\/[a-z]+/, to) + (path.includes("?") ? "&" : "?") + "gw=" + encodeURIComponent(state.target.slice(GW.length)) : path; }
    if (state.target === CLUSTER) {
      for (const [re, to] of CLUSTER_API) if (re.test(path)) return path.replace(/^\/api\/[a-z]+/, to);
      return path;
    }
    if (!state.target || LOCAL_API.test(path)) return path;
    return "/api/proxy?node=" + encodeURIComponent(state.target) + "&path=" + encodeURIComponent(path);
  }
  async function api(method, path, body, local) {
    const orig = path;
    if (!local) path = route(path);
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (state.session && method !== "GET") headers["X-CSRF-Token"] = state.session.csrf;
    const res = await fetch(path, {
      method, headers, credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* non-JSON error */ }
    if (res.status === 401 && orig !== "/api/login") {
      stopAllTimers();
      state.session = null;
      showLogin();
      throw new Error("unauthenticated");
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || res.statusText || "request failed");
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // Upload raw bytes (release archive); the CSRF token still applies.
  async function apiUpload(path, file) {
    const res = await fetch(route(path), {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/octet-stream", "X-CSRF-Token": state.session.csrf },
      body: file,
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* non-JSON error */ }
    if (res.status === 401) { stopAllTimers(); state.session = null; showLogin(); throw new Error("unauthenticated"); }
    if (!res.ok) throw new Error((data && data.error) || res.statusText || "upload failed");
    return data;
  }

  // Download a file the daemon builds (a capture): fetched with the session, named by the server's Content-Disposition.
  async function apiDownload(path, fallback) {
    const res = await fetch(route(path), { credentials: "same-origin" });
    if (res.status === 401) { stopAllTimers(); state.session = null; showLogin(); throw new Error("unauthenticated"); }
    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch (_) { /* not JSON */ }
      throw new Error((data && data.error) || res.statusText || "download failed");
    }
    const m = /filename="?([^";]+)"?/.exec(res.headers.get("Content-Disposition") || "");
    const a = h("a", { href: URL.createObjectURL(await res.blob()), download: m ? m[1] : fallback });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // ── login ─────────────────────────────────────────────────────────────────
  function showLogin(message) {
    stopAllTimers();
    // Already showing the form (a late 401 from a request still in flight): leave
    // it alone, so nothing being typed is wiped.
    if (!message && root.querySelector("form input[name=username]")) return;
    clear(root);
    const err = h("div", { class: "notice bad hidden", role: "alert" });
    if (message) { err.textContent = message; err.classList.remove("hidden"); }
    const user = h("input", { type: "text", name: "username", autocomplete: "username", required: true, autofocus: true, autocapitalize: "none", spellcheck: "false" });
    const pass = h("input", { type: "password", name: "password", autocomplete: "current-password", required: true });
    const btn = h("button", { class: "btn primary", type: "submit" }, "Log in");
    let lockTimer = null;
    const setLocked = (on) => { user.disabled = pass.disabled = btn.disabled = on; };
    // Locked out: disable the form and count down to the end of the lockout.
    function lockFor(secs) {
      const end = Date.now() + secs * 1000;
      setLocked(true);
      clearInterval(lockTimer);
      const tick = () => {
        const left = Math.ceil((end - Date.now()) / 1000);
        if (!form.isConnected) { clearInterval(lockTimer); return; }
        if (left <= 0) {
          clearInterval(lockTimer);
          setLocked(false);
          err.classList.add("hidden");
          user.focus();
          return;
        }
        err.textContent = "Too many failed attempts.";
        err.classList.remove("hidden");
      };
      tick();
      lockTimer = setInterval(tick, 1000);
    }
    const form = h("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        err.classList.add("hidden");
        try {
          state.session = await api("POST", "/api/login", { username: user.value, password: pass.value });
          checkBuild(state.session.version);
          pass.value = "";
          showShell();
        } catch (ex) {
          pass.value = "";
          const d = ex.data || {};
          if (ex.status === 429 && d.retry_after) { lockFor(d.retry_after); return; }
          err.textContent = ex.message;
          err.classList.remove("hidden");
          pass.focus();
          btn.disabled = false;
        }
      },
    },
      h("label", { class: "f" }, "Username", user),
      h("label", { class: "f" }, "Password", pass),
      btn);
    const ssoBox = h("div", { class: "sso-buttons hidden" });
    root.append(h("div", { class: "login-wrap" }, h("div", { class: "login" },
      h("div", { class: "card" }, h("div", { class: "body" },
        h("h1", {}, "AnyName DNS Director"),
        h("p", { class: "sub" }, "Sign in with your system account"),
        err, form, ssoBox)))));
    user.focus();
    // back from a failed single sign-on: say why
    try {
      const sp = new URLSearchParams(location.search);
      if (sp.get("sso_error")) { err.textContent = sp.get("sso_error"); err.classList.remove("hidden"); history.replaceState(null, "", location.pathname); }
    } catch (_) { /* no message */ }
    // already locked out (page reloaded)? show it before anything is typed
    fetch("/api/login/state", { credentials: "same-origin" }).then((r) => r.json()).then((d) => {
      if (d.locked && d.retry_after) lockFor(d.retry_after);
      // the providers that are set up: a full-page trip to the provider and back (no script on the way)
      for (const p of d.sso || []) ssoBox.append(h("a", { class: "btn sso", href: "/api/sso/start?p=" + encodeURIComponent(p.id) }, "Sign in with " + p.title));
      if ((d.sso || []).length) ssoBox.classList.remove("hidden");
    }).catch(() => { /* the form still works */ });
  }

  // ── shell / navigation ────────────────────────────────────────────────────
  // Sidebar groups: one open at a time; the group holding the current page is open.
  // Topology comes first; its items are the gateways themselves (filled in from the daemon).
  const TOPO = "Topology";
  const NAV_GROUPS = [
    ["Configure", [["cfg_general", "Settings"], ["cfg_groups", "Gateways"], ["cfg_dns", "DNS"], ["cfg_web", "Web GUI"], ["cfg_monitoring", "Monitoring"], ["cfg_alerts", "Alerts"], ["cfg_backup", "Backup"], ["anycast", "Anycast"], ["users", "Users"]]],
    ["Operate", [["node", "Node"], ["cluster", "Cluster"], ["anycastop", "Anycast"], ["scheduler", "Scheduler"], ["history", "History"], ["updates", "Upgrade"]]],
    ["Monitor", [["stats", "Statistics"], ["host", "Node"], ["gateways", "Gateways"], ["nodes", "Cluster"], ["dns", "DNS"], ["anycaststatus", "Anycast"], ["alerts", "Alerts"], ["capture", "Capture"], ["log", "Log"]]],
  ];
  const TABS = [["topology", TOPO]].concat(NAV_GROUPS.flatMap(([, items]) => items));
  const groupOf = (id) => (id === "topology" ? TOPO : (NAV_GROUPS.find(([, items]) => items.some(([i]) => i === id)) || [null])[0]);
  const bareIP = (a) => (a || "").split("/")[0];

  // The gateways listed under Topology: bare address, a status dot, nothing else.
  async function refreshTopoNav() {
    try {
      // always the node you signed in to, and the gateway's state for the cluster as a whole (from its nodes), so the dot does not change with the Node menu
      const r = await api("GET", "/api/canvas?own=1", undefined, true);
      state.topo.list = (r.data || []).map((g) => ({ id: g.group_id, label: g.name || bareIP(g.vip4) || bareIP(g.vip6) || "gateway " + g.group_id,
        status: g.cluster_status || g.status, title: "Group " + g.group_id + (g.name ? " · " + (bareIP(g.vip4) || bareIP(g.vip6)) : "") + " — " + (g.cluster_status ? g.cluster_detail : g.detail) }));
    } catch (_) { return; }
    state.topo.list.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }) || a.id - b.id);   // alphabetical (10.0.0.2 before 10.0.0.10)
    if (!state.topo.list.some((g) => g.id === state.topo.gid)) state.topo.gid = state.topo.list.length ? state.topo.list[0].id : null;
    renderTopoNav();
  }
  // A red warning triangle on Monitor ▸ Alerts (and on the Monitor heading, which may be folded) while the node picked in the top bar has an alert
  // that is open, not acknowledged and not silenced.
  const alertMark = () => {
    const m = h("span", { class: "alert-mark", role: "img", title: "There is an alert that needs attention", "aria-label": "alert" });
    m.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 1.4 15 14H1z" fill="#fff" stroke="#d32f2f" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 5.9v3.9M8 11.3v1" stroke="#d32f2f" stroke-width="1.7" stroke-linecap="round"/></svg>';
    return m;
  };
  // The mark follows the Node menu like the Alerts page: one node's alerts, or, with a gateway or Cluster picked, those of
  // every node it covers (a gateway's own alerts and the nodes' own), asked of each node as the page does.
  async function refreshAlertMark() {
    let on = false;
    const isOn = (a) => !a.closed && !a.acked && !a.silenced_until;
    try {
      if (many()) {
        const gw = pickedGw();
        const lists = await Promise.all(pickedNodes().map((n) => api("GET", nodePath(n, "/api/alerts"), undefined, true).then((r) => r.data.alerts || [], () => [])));
        on = lists.flat().some((a) => isOn(a) && (!gw || !(a.gateways || []).length || a.gateways.includes(gw.group_id)));
      } else {
        on = ((await api("GET", "/api/alerts")).data.alerts || []).some(isOn);
      }
    } catch (_) { return; }
    const marks = [root.querySelector('.nav-item[data-tab="alerts"]'), root.querySelector('.nav-group[data-group="Monitor"] .nav-group-label')];
    for (const el of marks) {
      if (!el) continue;
      const old = el.querySelector(".alert-mark");
      if (on && !old) el.append(alertMark());
      else if (!on && old) old.remove();
    }
  }
  function renderTopoNav() {
    const box = root.querySelector('.nav-group[data-group="' + TOPO + '"] .nav-items');
    if (!box) return;
    const here = state.tab === "topology";
    clear(box).append(...state.topo.list.map((g) => h("button", { type: "button", class: "nav-item", title: g.title, "data-gw": g.id,
        "aria-current": here && g.id === state.topo.gid ? "page" : null,
        onclick: () => { state.topo.gid = g.id; selectTab("topology"); },
        oncontextmenu: rowMenu([["Rename…", () => { state.topo.gid = g.id; state.topo.action = "rename"; selectTab("topology"); }],
          ["Delete", () => { state.topo.gid = g.id; state.topo.action = "delete"; selectTab("topology"); }, "danger"]]) },
      h("span", { class: "dot st-" + g.status }), g.label)),
      h("button", { type: "button", class: "nav-item add", onclick: () => { state.topo.action = "new"; selectTab("topology"); } }, "＋ New gateway"));
  }

  function openNavGroup(name) {
    for (const g of root.querySelectorAll(".nav-group")) {
      const open = g.dataset.group === name;
      g.querySelector(".nav-group-label").classList.toggle("open", open);
      g.querySelector(".nav-group-label").setAttribute("aria-expanded", String(open));
      g.querySelector(".nav-items").classList.toggle("hidden", !open);
    }
  }

  function showShell() {
    stopAllTimers();
    clear(root);
    const s = state.session;
    const groups = [[TOPO, []]].concat(NAV_GROUPS).map(([name, items]) => h("div", { class: "nav-group", "data-group": name },
      h("button", { type: "button", class: "nav-group-label", "aria-expanded": "false",
        onclick: () => { if (name === TOPO) selectTab("topology"); else openNavGroup(name); } },
        h("span", { class: "nav-chevron" }), name),
      h("div", { class: "nav-items hidden" },
        items.map(([id, label]) => h("button", { type: "button", class: "nav-item", "data-tab": id, onclick: () => selectTab(id) }, label)))));
    const nav = h("nav", { class: "side", "aria-label": "Sections" },
      h("div", { class: "mark" }, h("div", { class: "brand" }, "AnyName DNS Director"),
        h("div", { class: "muted small" }, "v" + s.version + (s.hostname && s.hostname.toLowerCase() !== "dnsdir" ? " · " + s.hostname : ""))),
      h("div", { class: "nav-section" }, groups),
      themeToggle(),
      h("div", { class: "nav-footer" },
        h("div", { class: "who" }, "Signed in as ", h("strong", {}, s.user)),
        h("button", { class: "nav-signout", type: "button", onclick: logout }, "Sign out")));
    root.append(helpControls());
    root.append(h("div", { class: "shell" }, nav,
      h("div", { class: "content" },
        h("div", { id: "topbar", class: "topbar hidden" }),
        h("div", { id: "banner", class: "banner" }),
        h("main", { id: "main" }))));
    state.target = null;
    state.nodes = [];
    state.clustered = false;
    document.body.classList.remove("remote");
    certBanner();
    refreshTopoNav();
    refreshNodes();
    state.topoTimer = setInterval(() => { if (!document.hidden) refreshTopoNav(); }, 4000);
    state.nodesTimer = setInterval(() => { if (!document.hidden) refreshNodes(); }, 6000);
    refreshAlertMark();
    state.alertTimer = setInterval(() => { if (!document.hidden) refreshAlertMark(); }, 5000);
    let wanted = location.hash.slice(1);
    if (wanted === "canvas") wanted = "topology"; // the page's old name: keep old bookmarks working
    if (wanted === "neighbors") wanted = "nodes"; // likewise
    if (wanted === "power" || wanted === "gateway") wanted = "node"; // Power and the short-lived Gateway page became Operate ▸ Node
    if (wanted === "bgpstatus") wanted = "anycaststatus"; // Monitor ▸ BGP became Monitor ▸ Anycast
    if (wanted === "bgp") wanted = "anycast"; // likewise Configure ▸ BGP
    if (wanted === "certificate") wanted = "cfg_web"; // moved under Configure ▸ Web GUI
    if (wanted === "config") wanted = "cfg_general"; // Configure ▸ Settings was split into one page per tab
    if (wanted === "cfg_cluster") { wanted = "cfg_general"; state.settingsTab = "cluster"; } // moved under Configure ▸ Settings
    selectTab(TABS.some(([id]) => id === wanted) ? wanted : "topology");
  }

  async function logout() {
    try { await api("POST", "/api/logout", {}); } catch (_) { /* already gone */ }
    stopAllTimers();
    state.target = null;
    document.body.classList.remove("remote");
    state.session = null;
    showLogin();
  }

  function selectTab(id) {
    state.tab = id;
    if (state.target === CLUSTER && !CLUSTER_TABS.includes(id)) state.target = null;   // the other pages are about one node: back to this one
    if (isGw() && !GW_TABS.includes(id)) state.target = null;
    renderTopbar();   // the Cluster entry is on the menu for Statistics and Monitor ▸ Node only
    history.replaceState(null, "", "#" + id);
    for (const b of root.querySelectorAll("nav.side .nav-item[data-tab]")) {
      if (b.dataset.tab === id) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    }
    const grp = groupOf(id);
    if (grp) openNavGroup(grp);
    renderTopoNav();
    stopPolling();
    const main = clear(document.getElementById("main"));
    const view = VIEWS[id];
    view.mount(main);
    if (document.getElementById("help-panel") && document.getElementById("help-panel").classList.contains("open")) fillHelp();
    if (view.poll) {
      startPolling(view.poll);
    }
  }

  // ── help: the "?" in the top right, a slide-out panel for the current page ──
  // Content is data in help.js (DNSDIR_HELP); this builds it with DOM calls only.
  function richText(str) {
    const out = [];
    for (const part of String(str).split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/)) {
      if (!part) continue;
      if (part.startsWith("**")) out.push(h("strong", {}, part.slice(2, -2)));
      else if (part.startsWith("`")) out.push(h("code", {}, part.slice(1, -1)));
      else if (part.startsWith("*") && part.length > 2) out.push(h("em", {}, part.slice(1, -1)));
      else out.push(part);
    }
    return out;
  }
  function helpBody(topic) {
    const t = DNSDIR_HELP[topic] || DNSDIR_HELP._default;
    const kids = t.body.map((blk) => {
      if (typeof blk === "string") return h("p", {}, richText(blk));
      if (blk[0] === "h") return h("h3", {}, blk[1]);
      if (blk[0] === "ul") return h("ul", {}, blk[1].map((li) => h("li", {}, richText(li))));
      if (blk[0] === "ol") return h("ol", {}, blk[1].map((li) => h("li", {}, richText(li))));
      if (blk[0] === "note") return h("p", { class: "help-note" }, richText(blk[1]));
      if (blk[0] === "fields") return h("dl", { class: "help-fields" }, blk[1].flatMap(([name, text]) => [h("dt", {}, name), h("dd", {}, richText(text))]));
      if (blk[0] === "cli") return h("div", {}, h("h3", {}, "Command line"), h("pre", { class: "help-cli" }, blk[1]));
      return null;
    });
    return [t.title, kids];
  }
  function helpControls() {
    const overlay = h("div", { class: "help-overlay hidden", id: "help-overlay" });
    const title = h("h2", { id: "help-title" });
    const body = h("div", { class: "help-panel-body", id: "help-body" });
    // Find: every match in the page's help is marked; Enter goes to the next one, Shift+Enter to the one before, Esc empties the box
    const find = h("input", { type: "text", class: "help-find", id: "help-find", placeholder: "Find", "aria-label": "Find in help", autocomplete: "off", spellcheck: "false",
      oninput: () => markHelp(true),
      onkeydown: (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); stepHelp(ev.shiftKey ? -1 : 1); }
        else if (ev.key === "Escape" && find.value) { ev.stopPropagation(); find.value = ""; markHelp(true); }
      } });
    const panel = h("aside", { class: "help-panel", id: "help-panel", "aria-hidden": "true", "aria-label": "Help" },
      h("div", { class: "help-panel-header" }, title),
      h("div", { class: "help-find-row" }, find, h("span", { class: "help-find-count muted small", id: "help-find-count" })), body);
    const btn = h("button", { class: "help-btn", id: "help-btn", type: "button", title: "Help for this page", "aria-label": "Help",
      onclick: () => setHelp(!panel.classList.contains("open")) }, "?");
    overlay.addEventListener("click", () => setHelp(false));
    return h("div", {}, btn, overlay, panel);
  }
  // Opening (and every page change while open) fills the panel for the current page.
  function setHelp(open) {
    const panel = document.getElementById("help-panel"), overlay = document.getElementById("help-overlay");
    if (!panel) return;
    if (open) fillHelp();
    panel.classList.toggle("open", !!open);
    overlay.classList.toggle("hidden", !open);
    panel.setAttribute("aria-hidden", open ? "false" : "true");
    const b = document.getElementById("help-btn");
    b.setAttribute("aria-label", open ? "Close help" : "Help");
    b.title = open ? "Close help (Esc)" : "Help for this page";
  }
  let helpHits = [], helpAt = 0;
  function markHelp(jump) {
    const body = document.getElementById("help-body"), box = document.getElementById("help-find"), count = document.getElementById("help-find-count");
    if (!body || !box) return;
    for (const m of body.querySelectorAll("mark.help-hit")) m.replaceWith(document.createTextNode(m.textContent));   // take the old marks out
    body.normalize();
    helpHits = []; helpAt = 0;
    const q = box.value.toLowerCase();
    if (q) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const texts = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n);
      for (const node of texts) {
        let cur = node;
        for (let i = cur.data.toLowerCase().indexOf(q); i >= 0; i = cur.data.toLowerCase().indexOf(q)) {
          const hit = cur.splitText(i), rest = hit.splitText(q.length);
          const m = h("mark", { class: "help-hit" }, hit.data);
          hit.replaceWith(m);
          helpHits.push(m);
          cur = rest;
        }
      }
    }
    count.textContent = q ? (helpHits.length ? "1 / " + helpHits.length : "0") : "";
    if (helpHits.length) stepHelp(0, jump);
  }
  // the current match gets its own colour and is scrolled into view
  function stepHelp(d, jump = true) {
    if (!helpHits.length) return;
    helpHits[helpAt].classList.remove("cur");
    helpAt = (helpAt + d + helpHits.length) % helpHits.length;
    const m = helpHits[helpAt];
    m.classList.add("cur");
    document.getElementById("help-find-count").textContent = (helpAt + 1) + " / " + helpHits.length;
    if (jump) m.scrollIntoView({ block: "center" });
  }
  // Which panel the help shows: one for every page, and for every tab and sub-tab of a page that has them.
  function helpTopicKey() {
    const k = (() => {
      switch (state.tab) {
      case "cfg_general": return state.settingsTab === "cluster" ? "config_cluster" : state.settingsTab === "logs" ? "config_logs" : state.settingsTab === "upgrades" ? "config_upgrades" : state.settingsTab === "dns" ? "config_dns" : "config_general";
      case "cfg_groups": return "config_groups";
      case "cfg_web": return "config_web" + (state.webTab === 1 ? 1 : 0);
      case "anycast": return "anycast_" + (state.anycastTab === 1 ? "ospf" : "bgp");
      case "anycaststatus": return "anycaststatus_" + (state.anycastMonTab === 1 ? "ospf" : "bgp");
      case "anycastop": return "anycastop_" + (state.anycastOpTab === 1 ? "ospf" : "bgp");
      case "cfg_alerts": return "config_alerts";
      case "cfg_backup": return "config_backup";
      case "cfg_monitoring": return state.monTab === 2 ? "config_mcp" : state.monTab === 1 ? "config_metrics" : "config_snmp";
      case "cfg_dns": return "config_dns" + (state.dnsTab >= 0 ? state.dnsTab : 0) + (state.dnsTab === 3 ? "_" + (state.resTab >= 0 ? state.resTab : 0) : "");
      case "users": return state.usersTab === 1 ? "users_ldap" : state.usersTab === 2 ? "users_sso" + (state.ssoTab >= 0 ? state.ssoTab : 0) : "users_local";
      default: return state.tab;
      }
    })();
    return DNSDIR_HELP[k] ? k : state.tab;
  }
  // a tab inside a page was changed: if the help is open, show the panel of that tab
  function refreshHelp() {
    const pn = document.getElementById("help-panel");
    if (pn && pn.classList.contains("open")) fillHelp();
  }
  function fillHelp() {
    const topic = helpTopicKey();
    const [t, kids] = helpBody(topic);
    document.getElementById("help-title").textContent = t;
    const body = clear(document.getElementById("help-body"));
    body.append(...kids);
    body.scrollTop = 0;
    markHelp(false);   // a word typed in Find stays marked on the next page's help
  }
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") setHelp(false); });

  // ── node picker (top right) ────────────────────────────────────────────────
  const selfNode = () => state.nodes.find((n) => n.self) || null;
  const currentNode = () => state.nodes.find((n) => n.addr === state.target) || null;
  // the host name, or the address too when two nodes share a name
  const nodeLabel = (n) => {
    if (!n) return "this node";
    if (!n.hostname) return n.addr;
    return state.nodes.filter((x) => x.hostname === n.hostname).length > 1 ? n.hostname + " (" + n.addr + ")" : n.hostname;
  };

  async function refreshNodes() {
    let v;
    try { v = (await api("GET", "/api/cluster", undefined, true)).data; } catch (_) { return; }
    state.clustered = !!(v && v.enabled && (v.peers || []).length > 1);
    state.nodes = state.clustered ? v.peers : [];
    if (GW_TABS.includes(state.tab) && state.nodes.length >= 2 && Date.now() - (state.gwsAt || 0) > 20000) {   // the gateways for the Node menu
      state.gwsAt = Date.now();
      try { state.gws = ((await api("GET", "/api/config", undefined, true)).config || {}).groups || []; } catch (_) { /* the last list stays */ }
    }
    if (state.target === CLUSTER || isGw() ? state.nodes.length < 2 : state.target && !state.nodes.some((n) => n.addr === state.target && !n.self)) setTarget(null);
    renderTopbar();
  }

  // The picker is rebuilt only when what it shows changed, and not while it is open: the list is refreshed every few
  // seconds, and replacing the <select> under an open drop-down closes it.  A change that arrives meanwhile is drawn
  // as soon as the picker loses focus.  force: the person just picked something, draw it now.
  let topbarSig = "";
  function renderTopbar(force) {
    const bar = document.getElementById("topbar");
    if (!bar) return;
    const hidden = state.nodes.length < 2;
    const items = hidden ? [] : [["", nodeLabel(selfNode()) + " (this node)", false]].concat(state.nodes.filter((x) => !x.self).map((n) =>
      [n.addr, nodeLabel(n) + (n.is_primary ? " · primary" : "") + (n.reachable ? "" : " · unreachable"), !n.reachable && n.addr !== state.target]));
    if (!hidden && GW_TABS.includes(state.tab)) items.push(...gwItems());   // nodes, then gateways, then the whole cluster
    if (!hidden && CLUSTER_TABS.includes(state.tab)) items.push([CLUSTER, "Cluster (" + state.nodes.length + ")", false]);
    const sig = JSON.stringify([hidden, items, state.target || ""]);
    const cur = bar.querySelector("select");
    if (!force && cur && sig === topbarSig) return;   // nothing to change
    if (!force && cur && document.activeElement === cur) {   // open or in use: draw it when it is let go
      if (!cur.dataset.pending) { cur.dataset.pending = "1"; cur.addEventListener("blur", () => { delete cur.dataset.pending; renderTopbar(); }, { once: true }); }
      return;
    }
    topbarSig = sig;
    clear(bar);
    bar.classList.toggle("hidden", hidden);
    if (hidden) return;
    const sel = h("select", { id: "node-pick", "aria-label": "Node to configure and monitor", onchange: (e) => setTarget(e.target.value || null) });
    for (const [value, text, disabled] of items) {
      const o = h("option", { value }, text);
      if (disabled) o.disabled = true;
      sel.append(o);
    }
    sel.value = state.target || "";
    bar.append(h("label", { for: "node-pick", class: "muted small" }, "Node"), sel);
  }

  function setTarget(addr) {
    if ((addr || null) === state.target) return;
    state.target = addr || null;
    document.body.classList.toggle("remote", !!state.target && state.target !== CLUSTER && !isGw());   // another node's page is marked; the cluster's is no node
    renderTopbar(true);
    state.topo.action = null;   // the gateway picked stays picked: the sidebar list is the signed-in node's, whichever node is driven
    refreshTopoNav();
    certBanner();
    refreshAlertMark();   // the mark follows the Node menu
    if (document.getElementById("main")) selectTab(state.tab);
  }

  // A tick is skipped while the previous one is still waiting for its answer.  Overlapping ticks broke every page whose
  // answer can take longer than POLL_MS (the Log of a busy cluster, Statistics over a month): each new request made the
  // one before it stale, so no answer was ever drawn and the page stayed empty, while the nodes piled up work.
  function startPolling(fn) {
    let busy = false;
    const tick = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try { await fn(); } catch (_) { /* shown by view */ } finally { busy = false; }
    };
    tick();
    state.tick = tick;
    state.timer = setInterval(tick, POLL_MS);
  }
  function stopPolling() { if (state.timer) clearInterval(state.timer); state.timer = null; state.tick = null; }
  // Every timer the signed-in shell owns.  A session that ends by itself (an
  // update restarts the daemon, an idle timeout) must stop the sidebar and node
  // pollers too: they kept getting 401 and redrew the login form every few
  // seconds, wiping what was being typed (it looked like the form blinking).
  function stopAllTimers() {
    stopPolling();
    if (state.topoTimer) clearInterval(state.topoTimer);
    if (state.nodesTimer) clearInterval(state.nodesTimer);
    if (state.alertTimer) clearInterval(state.alertTimer);
    state.topoTimer = state.nodesTimer = state.alertTimer = null;
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.timer && state.tick) state.tick();
  });

  // partialLast: the range ends inside the last bucket (more than one bucket, so there is something left to draw)
  const partialLast = (d, len) => len > 2 && d.to < d.start + len * d.step;
  // 2,710,532 -> 2.71M, 100,555,111 -> 100.56M: rounded to two decimals (a trailing 0 dropped), M, B, T from a million up; below a million in full
  const shortCount = (v) => {
    v = Number(v || 0);
    if (v < 1e6) return Number(v).toLocaleString();
    const units = ["M", "B", "T"];
    let i = 0, x = v / 1e6;
    while (i < units.length - 1 && Math.round(x * 100) / 100 >= 1000) { x /= 1000; i++; }
    return String(Math.round(x * 100) / 100) + units[i];
  };
  // the canary soak: a node that took a new update first shows an hourglass until the others are let go (sec = seconds left)
  const soakTip = (sec) => "soaking: " + sec + "s remaining";
  const soakMark = (sec) => (sec > 0 ? [" ", h("span", { class: "soak", title: soakTip(sec), "aria-label": soakTip(sec) }, "⏳")] : null);
  // right-click menu items are written plain: no … after a label that opens a dialog
  function plain(l) { return typeof l === "string" ? l.replace(/…(?=$| \()/, "") : l; }
  function errorBox(el, msg) {
    clear(el).append(h("div", { class: "notice bad", role: "alert" }, msg));
  }

  // ── views ─────────────────────────────────────────────────────────────────
  const VIEWS = {};


  // Topology  (CLI: dnsdir --canvas …)
  // One tab per gateway.  Circle = the gateway and its shared address, squares =
  // the DNS servers it forwards to, trapezoids = the domains each server must
  // answer to count as healthy.  Every change is saved as soon as it is made.
  VIEWS.topology = (() => {
    const SVGNS = "http://www.w3.org/2000/svg";
    const sv = (tag, attrs, ...kids) => {
      const el = document.createElementNS(SVGNS, tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
      }
      for (const kid of kids.flat(Infinity)) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
      return el;
    };
    const QTYPES = ["A", "AAAA", "NS", "MX", "TXT", "SOA", "CNAME"];
    const CV_ZOOM_MIN = 0.2, CV_ZOOM_MAX = 3;   // what the mouse wheel can zoom the drawing to
    const CV_MIN_SCALE = 0.65;   // the drawing shrinks to fit the window down to this, then scrolls
    const cv = { cfg: null, orig: null, gid: null, sel: null, view: [], loaded: false, drawn: null, ro: null };
    let svgHost, legendEl, pending = 0;

    const normAddr = (a) => {
      a = a.trim();
      // tls:// and https:// servers keep their scheme, and their own default port (853, 443): never ":53"
      const sch = /^(tls|https):\/\/(.*)$/i.exec(a);
      if (sch) { const rest = sch[2]; const slash = rest.indexOf("/"); return sch[1].toLowerCase() + "://" + (slash < 0 ? rest.toLowerCase() : rest.slice(0, slash).toLowerCase() + rest.slice(slash)); }
      a = a.toLowerCase();
      if (/^\[.*\]:\d+$/.test(a)) return a;
      if (a.split(":").length > 2) return "[" + a.replace(/^\[|\]$/g, "") + "]:53";
      if (/:\d+$/.test(a)) return a;
      return a + ":53";
    };
    const shortAddr = (a) => a.replace(/:53$/, "").replace(/^\[(.*)\]$/, "$1");
    // the optional name of a server (dns.server_names), shown under its address
    const srvName = (g, addr) => ((g.dns || cv.cfg.dns || {}).server_names || {})[addr] || "";
    // how a tls:// or https:// server's certificate is checked: {} (normally), { name } (against that host name) or { insecure: true }
    const srvCert = (g, addr) => ((g.dns || cv.cfg.dns || {}).server_tls || {})[addr] || {};
    const isTLSAddr = (a) => /^(tls|https):\/\//i.test(String(a || "").trim());
    const CERT_CHOICES = ["Check", "Check against a host name", "Don't check (insecure)"];
    const certTip = (g, addr) => { if (!isTLSAddr(addr)) return ""; const c = srvCert(g, addr); return c.insecure ? " — certificate NOT checked" : c.name ? " — certificate checked against " + c.name : ""; };
    const srvTitle = (g, addr) => (srvName(g, addr) ? srvName(g, addr) + " (" + shortAddr(addr) + ")" : shortAddr(addr));
    // what a server serves in conditional forwarding (dns.server_forward): P public, I internal (its zones only), P+I both
    const FWD_TYPES = ["Public resolver", "Internal (zones only)", "Public + Internal resolver"];
    const forwardListNames = () => ((cv.cfg.dns || {}).forward_lists || []).map((l) => l.split(":")[0].trim().toLowerCase()).filter(Boolean);
    const srvForward = (g, addr) => ((g.dns || cv.cfg.dns || {}).server_forward || {})[addr] || null;
    const fwdTypeOf = (f) => (!f || !(f.lists || []).length ? FWD_TYPES[0] : f.zones_only ? FWD_TYPES[1] : FWD_TYPES[2]);
    const fwdBadge = (f) => ({ [FWD_TYPES[0]]: "P", [FWD_TYPES[1]]: "I", [FWD_TYPES[2]]: "P+I" })[fwdTypeOf(f)];
    // the zone a probe domain of a server is for: the most specific zone of the lists the server serves that the name is in ("" = a probe of ordinary names)
    const probeZone = (g, addr, name) => {
      const f = srvForward(g, addr);
      if (!f || !(f.lists || []).length) return "";
      const zones = new Set();
      for (const line of ((cv.cfg.dns || {}).forward_lists || [])) {
        const i = line.indexOf(":");
        if (i >= 0 && f.lists.includes(line.slice(0, i).trim().toLowerCase())) for (const z of line.slice(i + 1).split(/[\s,;]+/)) if (z) zones.add(z.toLowerCase().replace(/^\*\./, "").replace(/\.$/, ""));
      }
      const n = name.toLowerCase().replace(/\.$/, "");
      for (let i = 0; i < n.length;) {
        if (zones.has(n.slice(i))) return n.slice(i);
        const j = n.indexOf(".", i);
        if (j < 0) break;
        i = j + 1;
      }
      return "";
    };
    const fwdTip = (f) => (f && (f.lists || []).length ? fwdTypeOf(f) + ": " + (f.zones_only ? "answers only the zones of " : "answers the zones of ") + f.lists.join(", ") + (f.zones_only ? "" : " and everything else") : FWD_TYPES[0] + ": answers everything except the zones other servers carry");
    const trunc = (t, n) => (t.length > n ? t.slice(0, n - 1) + "…" : t);
    // cut a text to a pixel width (measured in the font the drawing uses), ending in … when it had to be cut
    let measureCtx = null;
    const fitPx = (t, maxPx, font) => {
      try { measureCtx = measureCtx || document.createElement("canvas").getContext("2d"); } catch (e) { measureCtx = null; }
      if (!measureCtx) return trunc(t, Math.floor(maxPx / 7.5));
      measureCtx.font = font;
      if (measureCtx.measureText(t).width <= maxPx) return t;
      let lo = 0, hi = t.length;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (measureCtx.measureText(t.slice(0, m) + "…").width <= maxPx) lo = m; else hi = m - 1; }
      return t.slice(0, lo).trimEnd() + "…";
    };
    const groups = () => cv.cfg.groups;
    const curGroup = () => groups().find((g) => g.group_id === cv.gid) || null;
    // the cluster nodes currently serving a gateway, for the circle's tooltip
    // "Online for 2h 5m - 1 failure": the daemon notes when each item last flipped between working and
    // failing and how many failures it has seen (u = {up, since, failures}); nothing for grey or paused items
    const spanText = (secs) => {
      const s = Math.max(0, Math.floor(secs)), d = Math.floor(s / 86400), hh = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
      return d ? d + "d " + hh + "h" : hh ? hh + "h " + m + "m" : m ? m + "m " + (s % 60) + "s" : s + "s";
    };
    const upText = (u) => !u ? "" : (u.up ? "Online for " : "Down for ") + spanText(Date.now() / 1000 - u.since) + " - " + (u.failures || 0) + ((u.failures || 0) === 1 ? " failure" : " failures");
    const upLine = (u) => (u ? "\n" + upText(u) : "");
    const membersText = (ms) => "Serving nodes: " + (ms.length || "none yet");   // how many, not which: each node's own tooltip says what it is
    // The gateway circle's tooltip: its name, how long it has been up, each address family's state, and how many
    // nodes serve it.  The overall status line is added only when it says more than the family lines do (a
    // pause, a gateway with one family, a start still waiting); it is the same words as the two together otherwise.
    const gwTip = (g, st, dual) => {
      const fam = (af) => (st.fams[af] ? st.fams[af].detail : "not running");
      const together = dual ? "IPv4: " + fam("v4") + "; IPv6: " + fam("v6") : null;
      return ["Gateway " + gwLabel(g), st.why && st.why !== together ? st.why : "", st.clusterUp > 0 ? "Online for " + spanText(st.clusterUp) : upText(st.uptime),
        ...(dual ? [["IPv4", "v4"], ["IPv6", "v6"]].map(([n, af]) => n + " — " + fam(af)) : []),
        (g.more_vip4 || []).length + (g.more_vip6 || []).length ? "Also answers on " + [...(g.more_vip4 || []), ...(g.more_vip6 || [])].join(", ") : "",
        st.protocols.length ? "Serves " + st.protocols.join(", ") : "",
        membersText(st.members), st.vmac && st.vmac.verdict !== "off" && !(st.why || "").startsWith("Virtual MACs:") ? vmacLine(st.vmac) : ""].filter(Boolean).join("\n");
    };
    const gwAddr = (g) => bareIP(g.vip4) || bareIP(g.vip6) || "gateway " + g.group_id;
    const gwLabel = (g) => g.name || gwAddr(g);
    // Only an empty name is refused: anything else is saved as typed, and the test shows why it fails if the daemon cannot ask it.
    const badDomain = (n) => (n ? "" : "Enter a domain name such as google.com.");
    const effQueries = (g, addr) => {
      const d = g.dns || {};
      return (d.server_queries && d.server_queries[addr]) || d.queries || [];
    };
    const ownQueries = (g, addr) => {
      const d = g.dns;
      d.server_queries = d.server_queries || {};
      if (!d.server_queries[addr]) d.server_queries[addr] = (d.queries || []).map((q) => ({ ...q }));
      return d.server_queries[addr];
    };

    // The daemon works out every colour (the CLI shows the same view); anything
    // not in it yet — an unsaved shape — is grey.
    function statusOf(g) {
      const v = (cv.view || []).find((x) => x.group_id === g.group_id);
      const servers = {};
      if (v) for (const x of v.servers) servers[x.addr] = x;
      const fams = {};
      if (v) for (const f of v.families || []) fams[f.af] = f;
      const members = (v ? v.members || [] : []).map((m) => (m.via_local ? { ...m, via_addr: v.via_addr } : m));   // the serving node's own entry says which node it is
      let circle = v ? v.status : "idle", why = (v ? v.detail : "Starting — not running yet") + (v && v.fwd_warn ? " — " + v.fwd_warn.join("; ") : "");
      // what is staged wins over the last live view, so the pause / resume shows at once
      const via = !!(v && v.via);   // this node does not serve the gateway: the picture is that of a node that does, so nothing local colours it
      const nodePaused = !via && !!(v && v.node_paused);
      const gwPaused = !via && !!(g.paused || g.paused_all);
      const me = ((v && v.nodes) || []).find((n) => n.self);
      const removed = !via && !!(me && me.node_id && (g.excluded_nodes || []).includes(me.node_id));   // this node was removed from the gateway
      if (gwPaused || nodePaused || removed) { circle = "paused"; why = g.paused_all ? "Paused on all nodes — nothing is serving it until resumed" : removed && !g.paused && !nodePaused ? "This node was removed from the gateway — it does not serve it; the other nodes carry on" : nodePaused && !g.paused ? "This node is paused (Operate ▸ Node) — it is not serving; the other nodes carry on" : "Paused on this node — it is not serving; the other nodes carry on"; }
      else if (!via && circle === "paused") { circle = "idle"; why = "Resuming…"; }
      if (via) why = "As " + v.via + " sees it (it serves the gateway; this node does not): " + why;
      return { via: (v && v.via) || "", circle, why, servers, fams, members, protocols: (v && v.protocols) || [], anycast: v ? v.anycast || [] : [], nodes: v ? v.nodes || [] : [], vmac: v && !via ? v.vmac || null : null, uptime: v && !gwPaused && !nodePaused && !removed ? v.uptime : null, clusterUp: v && !gwPaused && !removed ? v.cluster_up_sec || 0 : 0 };
    }
    // Where a server / domain is paused: "all" (shared, every node), "node" (this node's own settings) or "".
    const srvPausedScope = (g, addr) => (((g.dns || cv.cfg.dns || {}).paused_servers || []).includes(addr) ? "all" : (cv.cfg.paused_servers_here || []).includes(addr) ? "node" : "");
    const pausedSrv = (g, addr) => !!srvPausedScope(g, addr);
    const qKey = (addr, q) => addr + "|" + String(q.name).replace(/\.$/, "").toLowerCase() + "|" + String(q.type).toUpperCase();
    const qPausedScope = (g, addr, q) => ((((g.dns || cv.cfg.dns || {}).paused_queries || []).includes(qKey(addr, q))) ? "all" : (cv.cfg.paused_queries_here || []).includes(qKey(addr, q)) ? "node" : "");
    const scopeWord = (sc) => (sc === "all" ? "all nodes" : "this node");
    function serverState(g, addr, st, via) {
      const sc = via ? "" : srvPausedScope(g, addr);   // seen from a serving node: what it says, not this node's own pauses
      if (sc) return { c: "paused", why: "Paused on " + scopeWord(sc) + " — not queried or probed until resumed" };
      if (st && st.status === "paused") return via ? { c: "paused", why: st.detail } : { c: "idle", why: "Resuming…" };
      return st ? { c: st.status, why: st.detail } : { c: "idle", why: "Not probed yet" };
    }
    // Pause / resume: saved at once like every other change.
    function quick(change) { change(); commit(); }
    // Toggle one entry in a list held on `obj` (deleting the list when it empties).
    function toggleIn(obj, key, val, on) {
      const l = (obj[key] || []).filter((x) => x !== val);
      obj[key] = on ? l.concat(val) : l;
      if (!obj[key].length) delete obj[key];
    }
    function pauseGateway(g, scope, pause) {
      const k = scope === "all" ? "paused_all" : "paused";
      if (!pause) { quick(() => { delete g[k]; }); return; }
      confirmDialog("Pause gateway " + gwLabel(g) + " on " + scopeWord(scope) + "?",
        scope === "all"
          ? "Every node stops serving the gateway — it gives up its address and stops answering DNS. Resume it when you are done."
          : "This node stops serving the gateway — it gives up its address and stops answering DNS — so it can be taken offline. The other cluster nodes carry on. Resume it here when you are done.",
        "Pause gateway", () => quick(() => { g[k] = true; }), "btn primary");
    }
    // The last server in service stays on unless the gateway has fallback servers to answer from; a server that is down (not answering or
    // paused) is not in service.  "" when it may be paused, otherwise the reason.
    function lastServerWhy(g, addr) {
      const d = g.dns || cv.cfg.dns || {}, st = statusOf(g);
      const inService = (x) => { const c = serverState(g, x, st.servers[x], st.via).c; return c !== "bad" && c !== "paused"; };
      return inService(addr) && !(d.servers || []).some((x) => x !== addr && inService(x)) && !(d.fallback_servers || []).length
        ? "That is the last DNS server in service on gateway " + gwLabel(g) + " (the others are down or paused) and the gateway has no fallback servers, so pausing it would leave clients unanswered." : "";
    }
    function pauseServer(g, addr, scope, pause) {
      if (pause) {
        const why = lastServerWhy(g, addr);
        if (why) return;   // the menu item is greyed with the reason; nothing is written above the drawing
      }
      quick(() => {
        if (scope === "all") { ensureDNS(g); toggleIn(g.dns, "paused_servers", addr, pause); }
        else toggleIn(cv.cfg, "paused_servers_here", addr, pause);
      });
    }
    function pauseDomain(g, addr, q, scope, pause) {
      quick(() => {
        if (scope === "all") { ensureDNS(g); toggleIn(g.dns, "paused_queries", qKey(addr, q), pause); }
        else toggleIn(cv.cfg, "paused_queries_here", qKey(addr, q), pause);
      });
    }

    // ── drawing ──────────────────────────────────────────────────────────
    function draw() {
      cv.stale = 0;
      // the drawing is rebuilt on every poll: keep where the person had scrolled it to (the same gateway only)
      const oldWrap = svgHost.querySelector(".cv-wrap");
      const keep = oldWrap && cv.drawn === cv.gid ? { x: oldWrap.scrollLeft, y: oldWrap.scrollTop } : { x: 0, y: 0 };
      const g = curGroup();
      if (!g) { clear(svgHost); svgHost.append(h("div", { class: "empty" }, "No gateway yet. Click “＋ New gateway” under Topology in the sidebar to draw one.")); return; }
      const st = statusOf(g);
      const servers = (g.dns && g.dns.servers) || [];
      const COLW = 190, SW = 156, DW = 156, DH = 34, DG = 46;
      const maxDoms = Math.max(0, ...servers.map((a) => effQueries(g, a).length));
      // The circle shows bare addresses (no /prefix) and grows until the longest one fits,
      // up to a full 39-character IPv6 address (monospace 12px ≈ 7.3px per character).
      const ip4 = (g.vip4 || "").split("/")[0], ip6 = (g.vip6 || "").split("/")[0];
      const dual = !!(ip4 && ip6);
      const textW = Math.max(ip4.length, ip6.length, 9) * 7.3;
      const protos = (st.protocols || []).join(" · ");   // what clients can ask over: "DNS 53 · DoT 853 · DoH 443"
      // the protocols sit below the centre, where the circle is narrower: they need the room of a wider chord
      const R = Math.max(50, Math.ceil(Math.hypot((textW + 22) / 2, (dual ? 24 : 14) + (protos ? 10 : 0))),
        protos ? Math.ceil(Math.hypot((protos.length * 6.4 + 16) / 2, dual ? 33 : 23)) : 0);
      const anys = g.extra_vips || [], AH = 40, AG = 8;      // anycast pills sit to the right of the circle, the cluster's nodes to the left
      const AW = Math.max(170, Math.ceil(Math.max(0, ...anys.map((a) => a.length)) * 7.3 + 28));  // wide enough for the longest address in full (monospace 12px)
      const waiting = cv.nodeWait || {};
      // a node removed from the gateway is not drawn (right-click the gateway ▸ Add node brings it back); the saved list decides, so it goes at once
      const nodes = (st.nodes || []).filter((n) => !(g.excluded_nodes || []).includes(n.node_id)).map((n) => {   // a pause or resume just asked for, not yet reported back
        const w = waiting[n.addr];
        if (!w) return n;
        if (!!n.node_paused === w.want || Date.now() > w.until) { delete waiting[n.addr]; return n; }
        return { ...n, status: w.want ? "paused" : "idle", label: w.want ? "pausing…" : "resuming…" };
      }).sort((a, b) => {   // the order the gateway was given by dragging (node_order), then by name: picking another node in the Node menu does not move them
        const ord = g.node_order || [], ia = ord.indexOf(a.node_id), ib = ord.indexOf(b.node_id);
        if (ia !== ib && (ia >= 0 || ib >= 0)) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
        return String(a.name || a.addr).localeCompare(String(b.name || b.addr), undefined, { numeric: true }) || String(a.node_id || "").localeCompare(String(b.node_id || ""));
      }), NW = 190, NSL = 14;      // a node is a parallelogram: its name and what it is doing
      // each side is four rows tall, or three when a four-row side would have a server's line run through a box; the next ones go in a new column further out
      const CG = 25, SIDE_GAP = 70;   // SIDE_GAP: room between the circle and the nodes on its left, the anycast pills on its right
      const SH = servers.some((a) => srvName(g, a)) ? 62 : 46;   // a named server has a third line, so every square in the row is taller
      const CY = R + 12;
      const layout = (PER, extra = 0) => {
        const sideH = (n) => Math.min(PER, n) * (AH + AG) - (n ? AG : 0);
        const aCols = Math.ceil(anys.length / PER), nCols = Math.ceil(nodes.length / PER);
        const anyH = sideH(anys.length), nodeH = sideH(nodes.length);
        const anyTop = Math.max(8, CY - anyH / 2), nodeTop = Math.max(8, CY - nodeH / 2);
        const anyAt = (k) => ({ x: R + SIDE_GAP + Math.floor(k / PER) * (AW + CG), y: anyTop + (k % PER) * (AH + AG) });   // x from the circle's centre
        const nodeAt = (k) => ({ x: -(R + SIDE_GAP + NW + Math.floor(k / PER) * (NW + CG)), y: nodeTop + (k % PER) * (AH + AG) });
        const rightX = anys.length ? R + SIDE_GAP + aCols * AW + (aCols - 1) * CG : 0, leftX = nodes.length ? R + SIDE_GAP + nCols * NW + (nCols - 1) * CG : 0;
        const sideBottom = Math.max(anys.length ? anyTop + anyH : 0, nodes.length ? nodeTop + nodeH : 0);
        // extra is spare height to use.  It goes into the gaps (circle to servers, servers to their first domain, domain to
        // domain) so that they come out as even as the drawing allows: the smallest gaps grow first, a gap that is already
        // larger than the rest keeps its size.
        const dm = Math.max(maxDoms - 1, 0), SY0 = Math.max(CY + R + 80, sideBottom ? sideBottom + 84 : 0);
        const floors = [SY0 - (CY + R), 34, ...Array(dm).fill(DG - DH)];
        let gaps = floors;
        if (extra > 0) {
          const order = floors.map((f, i) => i).sort((x, y) => floors[y] - floors[x]);   // largest first
          let left = floors.reduce((a, b) => a + b, 0) + extra, k = floors.length;
          for (const i of order) { if (floors[i] > left / k) { left -= floors[i]; k--; } else break; }
          gaps = floors.map((f) => Math.max(f, left / k));
        }
        const eTop = gaps[0] - floors[0], eMid = gaps[1] - floors[1], eDom = dm ? gaps[2] - floors[2] : 0;
        const DGE = DG + eDom;   // distance from one domain to the next
        const SY = SY0 + eTop, DY0 = SY + SH + 34 + eMid;   // servers' top, first domain's top
        const W = Math.max(Math.max(servers.length, 1) * COLW + 20, 2 * R + 140, 2 * Math.max(rightX, leftX) + 20), H = DY0 + (Math.max(maxDoms, 1) - 1) * DGE + DG + 6;
        const cx = W / 2, rowX = (W - Math.max(servers.length, 1) * COLW) / 2;   // the row of servers is centred under the circle
        // does a line from the circle to a server pass through a node or a pill?
        const boxes = [...anys.map((_, k) => ({ ...anyAt(k), w: AW })), ...nodes.map((_, k) => ({ ...nodeAt(k), w: NW }))];
        let clash = false;
        servers.forEach((_, i) => {
          const x2 = rowX + i * COLW + COLW / 2;
          for (let t = 0; t <= 1 && !clash; t += 0.02) {
            const px = cx + (x2 - cx) * t - cx, py = CY + R + (SY - CY - R) * t;
            if (boxes.some((b) => px > b.x - 3 && px < b.x + b.w + 3 && py > b.y - 3 && py < b.y + AH + 3)) clash = true;
          }
        });
        return { PER, anyAt, nodeAt, SY, DY0, DGE, W, H, cx, rowX, clash };
      };
      let lay = layout(4);
      if (lay.clash) lay = layout(3);
      // When the window is taller than the drawing at the size it will be shown, the rows are spread apart to use the
      // height (never more than twice as tall as drawn).
      if (svgHost.isConnected) {   // the zoom does not come into it: zooming scales this layout, it must not change it
        const hostW = oldWrap && svgHost.contains(oldWrap) ? oldWrap.clientWidth : svgHost.clientWidth;
        if (hostW > 0) {
          const s0 = Math.max(CV_MIN_SCALE, Math.min(1, hostW / lay.W));   // the size it is fitted to, whatever the zoom is
          const after = svgHost.nextElementSibling;   // the legend under the card
          let top = 0;   // where the card is on the page, not on the screen: scrolling the page (it scrolls when zoomed in) must not move the layout
          for (let el = svgHost; el; el = el.offsetParent) top += el.offsetTop;
          const room = window.innerHeight - top - (after ? after.offsetHeight + 24 : 0) - 16;
          // the colour key stays at the bottom of the window at every zoom: the card is at least as tall as the room above it
          // (a taller drawing makes the card taller, and the key then sticks to the bottom as the page scrolls)
          const cardGap = parseFloat(getComputedStyle(svgHost).marginBottom) || 0;
          svgHost.style.minHeight = Math.max(0, Math.floor(window.innerHeight - top - cardGap - (after ? after.offsetHeight : 0))) + "px";
          const extra = Math.min(room / s0 - lay.H, lay.H, 600);
          if (extra > 20) { const taller = layout(lay.PER, extra); if (!taller.clash) lay = taller; }
        }
      }
      const { anyAt, nodeAt, SY, DY0, DGE, W, H, cx, rowX } = lay;
      const svg = sv("svg", { class: "cv", viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "group", "aria-label": "Gateway diagram", tabindex: "0",
        onkeydown: (e) => { if ((e.key === "Delete" || e.key === "Backspace") && cv.sel && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) { e.preventDefault(); delSel(); } },
        onclick: (e) => { if (e.target === svg) { cv.sel = null; refresh(); } } });
      const sel = (kind, addr, di) => cv.sel && cv.sel.kind === kind && cv.sel.addr === addr && cv.sel.di === di;
      const pick = (kind, addr, di) => (e) => {
        e.stopPropagation(); cv.sel = { kind, addr, di }; refresh();
        const el = svgHost.querySelector("svg"); if (el) el.focus({ preventScroll: true }); // keep the Delete key working after the redraw
      };
      const label = (x, y, t, cls) => sv("text", { x, y, "text-anchor": "middle", class: cls || "" }, t);
      const lines = [];
      const shapes = [];
      // Drag a server left/right, a domain or an anycast address up/down to another place.  The shape follows the pointer
      // (a server takes its domains with it), a dashed outline shows where it will land, and letting go saves the new
      // order at once.  Nothing is redrawn while it is held (the poll skips cv.drag); Escape puts it back.
      const dragStart = (sp) => (e) => {
        if (e.button !== 0 || cv.drag || sp.n < 2) return;
        const shape = e.currentTarget, x0 = e.clientX, y0 = e.clientY;
        const els = sp.group ? [...svg.querySelectorAll("[data-col]")].filter((el) => el.getAttribute("data-col") === sp.group) : [shape];
        let on = false, target = sp.index, ghost = null;
        const unitsPerPx = () => 1 / ((svg.getBoundingClientRect().width / W) || 1);
        const lift = els.filter((el) => el.classList.contains("shape"));   // the shapes that travel: drawn last, so on top
        const setGhost = (idx) => { if (ghost) ghost.remove(); ghost = sp.ghost(idx); svg.insertBefore(ghost, lift[0]); };   // over the others, under the held one
        const end = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", key, true); };
        const move = (ev) => {
          if (!on) {
            if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
            on = true; cv.drag = true;
            shape.classList.add("dragging"); svg.classList.add("dragging");
            for (const el of lift) svg.appendChild(el);
            setGhost(target);
          }
          let t;
          if (sp.axis === "xy") {   // a grid of slots (the anycast addresses, four to a column): the pointer picks the nearest slot
            const u = unitsPerPx(), dx = (ev.clientX - x0) * u, dy = (ev.clientY - y0) * u;
            for (const el of els) el.style.transform = `translate(${dx}px, ${dy}px)`;
            let best = Infinity; t = 0;
            for (let k = 0; k < sp.n; k++) { const p = sp.slot(k), dist = Math.hypot(p.x - (sp.pos.x + dx), p.y - (sp.pos.y + dy)); if (dist < best) { best = dist; t = k; } }
          } else {
            const d = (sp.axis === "x" ? ev.clientX - x0 : ev.clientY - y0) * unitsPerPx();
            t = Math.max(0, Math.min(sp.n - 1, Math.round((sp.pos + d - sp.origin) / sp.step)));
            for (const el of els) el.style.transform = sp.axis === "x" ? `translate(${d}px, 0)` : `translate(0, ${d}px)`;
          }
          if (t !== target) { target = t; setGhost(t); }
        };
        const finish = (drop) => {
          end();
          if (!on) return;
          cv.drag = false;
          // the click that follows the button release must not select (and redraw) anything
          const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
          window.addEventListener("click", swallow, true);
          setTimeout(() => window.removeEventListener("click", swallow, true), 0);
          if (drop && target !== sp.index) sp.drop(target); else draw();
        };
        const up = () => finish(true);
        const cancel = () => finish(false);
        const key = (ev) => { if (ev.key === "Escape") { ev.stopPropagation(); finish(false); } };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel);
        window.addEventListener("keydown", key, true);
      };
      const reorder = (list, from, to) => { const [it] = list.splice(from, 1); list.splice(to, 0, it); };
      shapes.push(sv("g", { class: "shape st-" + st.circle + (sel("gw") ? " sel" : ""), tabindex: "0", role: "button", "aria-label": "Gateway " + gwLabel(g), onclick: pick("gw"), oncontextmenu: rightClick("gw"),
        onkeydown: (e) => { if (e.key === "Enter") pick("gw")(e); } },
        sv("title", {}, gwTip(g, st, dual)),
        sv("circle", { cx, cy: CY, r: R }),
        ...(() => {
          // the addresses, the protocols, then the name; the block is centred on the circle
          const rows = [...(dual ? [[ip4, "ip"], [ip6, "ip"]] : [[ip4 || ip6, "ip"]]), ...(protos ? [[protos, "t2 proto"]] : []), [g.name ? g.name.slice(0, 22) : g.interface + " · group " + g.group_id, "t2"]];
          const gaps = rows.map((r, i) => (i === 0 ? 0 : r[1] === "ip" ? 18 : 20));
          const total = gaps.reduce((a, b) => a + b, 0);
          let y = CY + 4 - total / 2;
          return rows.map((r, i) => { y += gaps[i]; return label(cx, y, r[0], r[1]); });
        })()));
      anys.forEach((addr, i) => {
        const at = anyAt(i), x = cx + at.x, y = at.y;
        const a = st.anycast.find((z) => z.addr === addr);
        const noSrv = !(g.dns && (g.dns.servers || []).length);
        // A pill is never more alarming than its gateway: green while announced,
        // otherwise it takes the gateway's own colour only when that is amber, red or paused.
        const pzAll = (g.paused_vips || []).includes(addr), pzHere = !st.via && (g.paused_vips_here || []).includes(addr), pz = pzAll || pzHere;
        const c = pz ? "paused" : noSrv || !a ? "idle" : a.up ? (a.status === "warn" || a.status === "bad" ? a.status : "ok") : ["warn", "bad", "paused"].includes(st.circle) ? st.circle : "idle";
        const why = pz ? "Paused on " + (pzAll ? "all nodes" : "this node") + ": not announced until resumed" : noSrv ? "Add a DNS server to this gateway: the address is only announced while a server answers"
          : !st.via && (g.paused || g.paused_all) ? "Gateway paused on " + (g.paused_all ? "all nodes" : "this node") + ": not announced"
          : !a ? "Applying…" : a.up ? "Announced from " + (st.via || "this node") + " (on lo)" + (a.carried && a.carried.length ? " — kept up by " + a.carried.map((n) => { const x = groups().find((z) => z.group_id === n); return x ? gwLabel(x) : "group " + n; }).join(", ") + (a.reason ? ", because this gateway's DNS cannot answer here (" + a.reason + ")" : "") : "") + (a.detail ? " — " + a.detail : "") : "Withdrawn on " + (st.via || "this node") + (a.reason ? ": " + a.reason : "");
        lines.push(sv("line", { x1: cx + R, y1: CY, x2: x, y2: y + AH / 2, class: "edge" }));
        shapes.push(sv("g", { class: "shape drag st-" + c + (sel("any", addr) ? " sel" : ""), tabindex: "0", role: "button", "aria-label": "Anycast address " + addr, onclick: pick("any", addr), oncontextmenu: rightClick("any", addr),
          onpointerdown: dragStart({ axis: "xy", n: anys.length, index: i, pos: { x, y }, slot: (k) => ({ x: cx + anyAt(k).x, y: anyAt(k).y }),
            ghost: (k) => sv("rect", { class: "dropslot", x: cx + anyAt(k).x, y: anyAt(k).y, width: AW, height: AH, rx: 18 }),
            drop: (k) => { reorder(g.extra_vips, i, k); cv.sel = { kind: "any", addr }; commit(); } }),
          onkeydown: (e) => { if (e.key === "Enter") pick("any", addr)(e); } },
          sv("title", {}, "Anycast " + addr + " — " + why + (a && !noSrv && !g.paused && !g.paused_all && !pz ? (a.cluster_up_sec > 0 ? "\nOnline for " + spanText(a.cluster_up_sec) : upLine(a.uptime)) : "")),
          sv("rect", { x, y, width: AW, height: AH, rx: 18 }),
          label(x + AW / 2, y + 17, addr, "ip"),
          label(x + AW / 2, y + 32, a && a.up && !noSrv && !pz && a.status === "warn" ? "anycast · neighbor down" : a && a.up && !noSrv && !pz && a.status === "bad" ? (a.bgp === "disabled" ? "anycast · " + (/^OSPF/.test(a.detail || "") ? "OSPF" : "BGP") + " disabled" : /OSPF/.test(a.detail || "") ? "anycast · no OSPF neighbor" : "anycast · no BGP session") : c === "ok" ? "anycast · announced" : c === "paused" && pz ? "paused · " + (pzAll ? "all nodes" : "this node") : c === "paused" ? "anycast · paused" : a && !a.up && !noSrv ? "anycast · withdrawn" : "anycast", "t2")));
      });
      // the cluster's nodes, left of the circle, as parallelograms: drag one to another place (the order is saved with the gateway)
      const nodeIds = nodes.map((n) => n.node_id);
      nodes.forEach((n, i) => {
        const at = nodeAt(i), x = cx + at.x, y = at.y, mid = x + NW / 2;
        lines.push(sv("line", { x1: cx - R, y1: CY, x2: x + NW - NSL / 2, y2: y + AH / 2, class: "edge" + (n.status === "bad" ? " down" : "") }));
        shapes.push(sv("g", { class: "shape drag st-" + n.status, tabindex: "0", role: "button", "aria-label": "Cluster node " + n.name, oncontextmenu: nodeMenu(n),
          onpointerdown: dragStart({ axis: "xy", n: nodeIds.every(Boolean) ? nodes.length : 0, index: i, pos: { x, y }, slot: (k) => ({ x: cx + nodeAt(k).x, y: nodeAt(k).y }),
            ghost: (k) => sv("rect", { class: "dropslot", x: cx + nodeAt(k).x, y: nodeAt(k).y, width: NW, height: AH, rx: 4 }),
            drop: (k) => { const ids = nodeIds.slice(); reorder(ids, i, k); g.node_order = ids; commit(); } }),
          onkeydown: (e) => { if (e.key === "Enter") nodeMenu(n)(e); } },
          sv("title", {}, nodeTip(n)),
          sv("polygon", { points: `${x + NSL},${y} ${x + NW},${y} ${x + NW - NSL},${y + AH} ${x},${y + AH}` }),
          (() => {   // the name, then the star (this node), and the dot (controller) and triangle (primary) raised to the star's height
            const ctl = isController(n), prim = n.role === "primary", hi = (ctl ? " •" : "") + (prim ? " ▴" : ""), nm = fitPx(n.name, NW - 2 * NSL - 16 - (n.self ? 9 : 0) - hi.length * 6, "600 13px system-ui, sans-serif");
            // the dot is blue when this node is only the IPv6 controller of a gateway whose IPv4 controller is another node
            return sv("text", { x: mid, y: y + 17, "text-anchor": "middle", class: "t1" }, nm + (n.self ? " *" : ""),
              ctl ? sv("tspan", { dy: "-4", class: controllerKind(n) === "v6" ? "agc6" : "" }, " •") : null,
              prim ? sv("tspan", ctl ? {} : { dy: "-4" }, " ▴") : null);
          })(),
          label(mid, y + 32, fitPx(n.label, NW - 2 * NSL - 12, "400 11px system-ui, sans-serif"), "t2"),
          n.soak_sec > 0 ? sv("text", { x: x + NSL + 8, y: y + 17, class: "t1 soak" }, sv("title", {}, soakTip(n.soak_sec)), "⏳") : null));
      });
      servers.forEach((addr, i) => {
        const x = rowX + i * COLW + (COLW - SW) / 2, mx = x + SW / 2;
        const ss = serverState(g, addr, st.servers[addr], st.via);
        const info = st.servers[addr];
        lines.push(sv("line", { x1: cx, y1: CY + R, x2: mx, y2: SY, class: "edge" + (info && info.in_band ? " spread" : "") }));
        shapes.push(sv("g", { class: "shape drag st-" + ss.c + (sel("srv", addr) ? " sel" : ""), "data-col": addr, tabindex: "0", role: "button", "aria-label": "DNS server " + srvTitle(g, addr), onclick: pick("srv", addr), oncontextmenu: rightClick("srv", addr),
          onpointerdown: dragStart({ axis: "x", n: servers.length, index: i, pos: x, origin: rowX + (COLW - SW) / 2, step: COLW, group: addr,
            ghost: (k) => sv("rect", { class: "dropslot", x: rowX + (COLW - SW) / 2 + k * COLW, y: SY, width: SW, height: SH, rx: 4 }),
            drop: (k) => { ensureDNS(g); reorder(g.dns.servers, i, k); cv.sel = { kind: "srv", addr }; commit(); } }),
          onkeydown: (e) => { if (e.key === "Enter") pick("srv", addr)(e); } },
          sv("title", {}, srvTitle(g, addr) + " — " + ss.why + " — " + fwdTip(srvForward(g, addr)) + certTip(g, addr) + (info && ss.c !== "paused" && ss.c !== "idle" ? upLine(info.uptime) : "")),
          sv("rect", { x, y: SY, width: SW, height: SH, rx: 4 }),
          sv("text", { x: x + 7, y: SY + SH - 7, "text-anchor": "start", class: "t2 srvtype" }, fwdBadge(srvForward(g, addr))),
          // a server whose certificate is not checked carries a mark in its corner (Edit ▸ Certificate)
          isTLSAddr(addr) && srvCert(g, addr).insecure ? sv("text", { x: x + SW - 7, y: SY + SH - 7, "text-anchor": "end", class: "t2 certmark" }, sv("title", {}, "Certificate not checked: anyone on the path could answer for this server"), "⚠") : null,
          label(mx, SY + (srvName(g, addr) ? 19 : 20), fitPx(shortAddr(addr), SW - 44, "600 13px system-ui, sans-serif"), "t1"),
          ...(srvName(g, addr) ? [label(mx, SY + 35, fitPx(srvName(g, addr), SW - 44, "400 11px system-ui, sans-serif"), "t2")] : []),
          label(mx, SY + (srvName(g, addr) ? 51 : 35), info && (ss.c === "ok" || ss.c === "warn") ? info.ms + " ms" + (info.rank ? " · #" + info.rank : "") : ss.c === "bad" ? "down" : ss.c === "paused" ? "paused" : "", "t2")));
        const qs = effQueries(g, addr);
        qs.forEach((q, di) => {
          const y = DY0 + di * DGE;
          const t = info && (info.tests || []).find((z) => z.name === q.name && z.type === q.type);
          const qsc = st.via ? "" : qPausedScope(g, addr, q);
          const sp = ss.c === "paused" || !!qsc;
          const c = sp ? "paused" : t && t.status !== "paused" ? t.status : st.via && t ? "paused" : "idle";
          const why = ss.c === "paused" ? "Server paused" : qsc ? "Paused on " + scopeWord(qsc) + " — not asked until resumed" : t && t.status !== "paused" ? t.detail : "Not tested yet";
          lines.push(sv("line", { x1: mx, y1: di ? y - DGE + DH : SY + SH, x2: mx, y2: y, class: "edge", "data-col": addr }));
          shapes.push(sv("g", { class: "shape drag st-" + c + (sel("dom", addr, di) ? " sel" : ""), "data-col": addr, tabindex: "0", role: "button", "aria-label": "Domain " + q.name, onclick: pick("dom", addr, di), oncontextmenu: rightClick("dom", addr, di),
          onpointerdown: dragStart({ axis: "y", n: qs.length, index: di, pos: y, origin: DY0, step: DGE,
            ghost: (k) => { const gy = DY0 + k * DGE; return sv("polygon", { class: "dropslot", points: `${mx - DW / 2 + 14},${gy} ${mx + DW / 2 - 14},${gy} ${mx + DW / 2},${gy + DH} ${mx - DW / 2},${gy + DH}` }); },
            drop: (k) => { ensureDNS(g); reorder(ownQueries(g, addr), di, k); cv.sel = { kind: "dom", addr, di: k }; commit(); } }),
            onkeydown: (e) => { if (e.key === "Enter") pick("dom", addr, di)(e); } },
            sv("title", {}, [q.name + " (" + q.type + ")", why.charAt(0).toUpperCase() + why.slice(1), (t && !sp && c !== "idle" && t.uptime) ? upText(t.uptime) : "", t && t.answer && !sp ? "Returned: " + t.answer : ""].filter(Boolean).join("\n")),
            sv("polygon", { points: `${mx - DW / 2 + 14},${y} ${mx + DW / 2 - 14},${y} ${mx + DW / 2},${y + DH} ${mx - DW / 2},${y + DH}` }),
            sv("text", { x: mx - DW / 2 + 12, y: y + DH - 5, "text-anchor": "start", class: "t2 srvtype" }, probeZone(g, addr, q.name) ? "I" : "P"),
            label(mx, y + 21, fitPx(q.name, DW - 46, "400 13px system-ui, sans-serif"), "t1 dn")));
        });
      });
      svg.append(...lines, ...shapes);
      // The scrolling box (.cv-wrap) is made once and kept: only the drawing inside it is swapped on each refresh, so its
      // scrollbars neither blink nor get pulled from under the pointer while they are being dragged.
      let wrap = oldWrap && svgHost.contains(oldWrap) ? oldWrap : null;
      if (!wrap) {
        clear(svgHost);
        wrap = h("div", { class: "cv-wrap" });
        svgHost.append(wrap);
        wrap.addEventListener("wheel", (e) => { if (cv.zoomBy) cv.zoomBy(e); }, { passive: false });
        // A double-click on the empty drawing fits it again. Timed by hand from the two presses: the first click redraws
        // the drawing (it deselects), and the browser then does not report the pair as a double-click.
        let lastDown = null;
        wrap.addEventListener("dragstart", (e) => e.preventDefault());   // never a native drag of selected text or an image
        // Drag the empty drawing to move around it, in any direction (the box scrolls sideways, the page up and down).
        wrap.addEventListener("pointerdown", (e) => {
          const t = e.target;
          if (e.button !== 0 || cv.drag || !(t === wrap || (t.tagName && t.tagName.toLowerCase() === "svg"))) return;   // only the empty background
          const now = Date.now();
          if (lastDown && now - lastDown.t < 400 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 6 && cv.zoom && cv.unzoom) { lastDown = null; cv.unzoom(); return; }
          lastDown = { t: now, x: e.clientX, y: e.clientY };
          let vert = null;
          for (let el = wrap; el; el = el.parentElement) {
            const oy = getComputedStyle(el).overflowY;
            if (el.scrollHeight > el.clientHeight && (oy === "auto" || oy === "scroll")) { vert = el; break; }
          }
          const x0 = e.clientX, y0 = e.clientY, sl0 = wrap.scrollLeft, st0 = vert ? vert.scrollTop : 0;
          let moved = false;
          const move = (ev) => {
            if (!moved) {
              if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
              moved = true; wrap.classList.add("panning");
            }
            wrap.scrollLeft = sl0 - (ev.clientX - x0);
            if (vert) vert.scrollTop = st0 - (ev.clientY - y0);
          };
          const end = () => {
            window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end);
            wrap.classList.remove("panning");
            if (!moved) return;
            // the click that follows the release must not deselect (and redraw) anything
            const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
            window.addEventListener("click", swallow, true);
            setTimeout(() => window.removeEventListener("click", swallow, true), 0);
          };
          window.addEventListener("pointermove", move); window.addEventListener("pointerup", end); window.addEventListener("pointercancel", end);
        });
        if (cv.ro) cv.ro.disconnect();
        if (window.ResizeObserver) { cv.ro = new ResizeObserver(() => { if (cv.fit) cv.fit(); }); cv.ro.observe(wrap); }
      }
      // The size: fitted to the window it is in (never larger than drawn, never smaller than CV_MIN_SCALE: a wider one
      // scrolls), until the mouse wheel zooms it; then cv.zoom (kept across the refreshes, reset for another gateway)
      // holds the scale, and a double-click on the empty drawing goes back to fitting.
      if (cv.zoomGid !== cv.gid) { cv.zoom = null; cv.zoomGid = cv.gid; }
      const fitScale = () => Math.max(CV_MIN_SCALE, Math.min(1, (wrap.clientWidth || W) / W));
      const fit = () => {
        const s = cv.zoom || fitScale();
        svg.style.width = Math.round(W * s) + "px"; svg.style.height = Math.round(H * s) + "px";   // CSSOM, allowed by the CSP
        wrap.style.minHeight = Math.round(H * fitScale()) + "px";   // zooming out must not shrink the box out from under the pointer
      };
      if (!cv.resizeBound) {   // a taller or shorter window changes how far the rows are spread: draw again once it has settled
        cv.resizeBound = true;
        let t = null;
        window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (svgHost && svgHost.isConnected && cv.loaded && !cv.drag) draw(); }, 200); });
      }
      fit();                       // sized before it goes in, so the box never sees it at another size (that would clamp the scroll)
      wrap.replaceChildren(svg);   // one step: no frame without a drawing
      cv.fit = fit;
      cv.zoomBy = (e) => {
        e.preventDefault();   // the wheel over the drawing zooms it instead of scrolling the page
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
        const r0 = svg.getBoundingClientRect();
        const s0 = r0.width / W || 1;
        // a wheel click is a big step; a trackpad sends many small ones, and keeps sending a fading tail after the fingers lift (inertia),
        // which made the drawing zoom on by itself. So: a pinch (ctrl) is read as it comes, a two-finger scroll is gentler, and the tail is ignored.
        const small = e.deltaMode === 0 && Math.abs(e.deltaY) < 40;
        if (small && !e.ctrlKey && Math.abs(e.deltaY) < 3) return;
        const gain = e.ctrlKey ? 0.01 : small ? 0.0006 : 0.0015;
        const s1 = Math.max(CV_ZOOM_MIN, Math.min(CV_ZOOM_MAX, s0 * Math.exp((-Math.max(-60, Math.min(60, e.deltaY * unit))) * gain)));
        if (Math.abs(s1 - s0) < 0.001) return;
        const ux = (e.clientX - r0.left) / s0, uy = (e.clientY - r0.top) / s0;   // the point under the pointer, in drawing units
        cv.zoom = s1; fit();
        const r1 = svg.getBoundingClientRect();
        wrap.scrollLeft += r1.left + ux * s1 - e.clientX;   // keep that point under the pointer
        let rest = r1.top + uy * s1 - e.clientY;             // … vertically: the drawing grows taller than its box, so the page scrolls
        for (let el = wrap; el && rest; el = el.parentElement) {
          if (el.scrollHeight <= el.clientHeight) continue;
          const oy = getComputedStyle(el).overflowY;
          if (oy !== "auto" && oy !== "scroll") continue;
          const was = el.scrollTop; el.scrollTop += rest; rest -= el.scrollTop - was;
        }
      };
      cv.unzoom = () => { cv.zoom = null; fit(); wrap.scrollLeft = 0; wrap.scrollTop = 0; };
      wrap.scrollLeft = keep.x; wrap.scrollTop = keep.y;
      cv.drawn = cv.gid;
    }

    // ── popup dialogs and the right-click menu ───────────────────────────
    let dlg = null, menuEl = null;
    function closeEditor() {
      if (!dlg) return;
      const d = dlg; dlg = null;
      try { d.close(); } catch (_) { /* already closed */ }
      d.remove();
    }
    function openDialog(title, ...kids) {
      closeEditor(); closeMenu();
      const d = h("dialog", { class: "cv-dialog", "aria-label": title }, h("h2", {}, title), ...kids);
      d.addEventListener("close", () => { if (dlg === d) { dlg = null; d.remove(); } });
      dlg = d;
      root.append(d);
      d.showModal();
      return d;
    }
    function form(title, fields, onOk, okLabel) {
      const els = {}, hints = {};
      // f.checks: the names that can be chosen (there may be hundreds), f.v the ones chosen. The chosen ones show as little tags
      // with an x; a box below finds the others by what is typed (Enter adds the first match, a click adds one). Its value is the
      // chosen names joined by commas; setDisabled(true) makes the value empty (the caller hides the field for a type with none)
      const checkGroup = (f) => {
        const names = f.checks, chosen = (f.v || []).slice();
        let off = false;
        const tagsEl = h("div", { class: "tags" });
        const input = h("input", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: names.length ? "Find a zone list" : "", "aria-label": f.l });
        const sugg = h("div", { class: "sugg", role: "listbox" });
        const wrapEl = h("div", { class: "checks", role: "group", "aria-label": f.l }, names.length ? input : h("span", { class: "hint" }, f.none || "Nothing to choose from yet."), sugg, tagsEl);
        const matches = () => { const q = input.value.trim().toLowerCase(); return names.filter((n) => !chosen.includes(n) && (!q || n.toLowerCase().includes(q))); };
        const drawSugg = (show) => {
          sugg.replaceChildren();
          if (!show) return;
          const m = matches();
          for (const n of m.slice(0, 8)) sugg.append(h("div", { class: "opt", role: "option", onmousedown: (e) => { e.preventDefault(); add(n); } }, n));
          if (m.length > 8) sugg.append(h("div", { class: "more" }, (m.length - 8) + " more: keep typing to narrow them"));
          if (!m.length && input.value.trim()) sugg.append(h("div", { class: "more" }, "No zone list matches."));
        };
        const drawTags = () => {
          tagsEl.replaceChildren(...chosen.map((n) => h("span", { class: "tag on" + (names.includes(n) ? "" : " gone"), title: names.includes(n) ? "" : "There is no zone list of this name" }, n,
            h("button", { type: "button", "aria-label": "Remove " + n, disabled: off, onclick: () => { chosen.splice(chosen.indexOf(n), 1); drawTags(); drawSugg(document.activeElement === input); } }, "×"))));
        };
        const add = (n) => { if (!chosen.includes(n)) chosen.push(n); input.value = ""; drawTags(); drawSugg(true); input.focus(); };
        input.addEventListener("input", () => drawSugg(true));
        input.addEventListener("focus", () => drawSugg(true));
        input.addEventListener("blur", () => drawSugg(false));
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); const q = input.value.trim().toLowerCase(), m = matches(); const hit = m.find((n) => n.toLowerCase() === q) || m[0]; if (hit && q) add(hit); }
          else if (e.key === "Escape" && (input.value || sugg.childNodes.length)) { e.stopPropagation(); input.value = ""; drawSugg(false); }
        });
        drawTags();
        Object.defineProperty(wrapEl, "value", { get: () => (off ? "" : chosen.join(",")) });
        wrapEl.setDisabled = (d) => { off = d; input.disabled = d; wrapEl.classList.toggle("off", d); drawTags(); };
        return wrapEl;
      };
      const grid = h("div", { class: "grid" }, fields.map((f) => {
        els[f.k] = f.checks ? checkGroup(f) : f.options
          ? h("select", {}, f.options.map((o) => h("option", { value: o, selected: o === f.v }, o)))
          : h("input", { type: "text", autocomplete: "off", spellcheck: "false", value: f.v || "", disabled: f.disabled, placeholder: f.ph || "" });
        hints[f.k] = h("span", { class: "hint" }, f.hint || "");
        // a field may react when it is left (f.on): it gets the fields, and note(key, text) to say something under a field
        if (f.on) els[f.k].addEventListener("change", () => f.on(els, (k, t) => { const o = fields.find((x) => x.k === k); hints[k].textContent = (o && o.hint ? o.hint : "") + (t ? (o && o.hint ? " " : "") + t : ""); }));
        return h(f.checks ? "div" : "label", { class: "f" + (f.checks ? " fgroup" : "") + (fields.length === 1 ? " wide" : "") }, f.checks ? h("span", {}, f.l) : f.l, els[f.k], f.hint || f.on ? hints[f.k] : null);
      }));
      for (const f of fields) if (f.on && f.initOn) f.on(els, () => {});
      const err = h("div", { "aria-live": "polite" });
      const submit = async (e) => {
        e.preventDefault();
        const vals = {};
        for (const f of fields) vals[f.k] = els[f.k].value.trim();
        let m = onOk(vals);
        if (m && typeof m.then === "function") {   // saved at once, then something else is done (a DNS registration): its failure is shown here
          commit();
          m = await m;
          if (m) { errorBox(err, m); return; }
          closeEditor(); return;
        }
        if (m) { errorBox(err, m); return; }
        closeEditor(); commit();
      };
      openDialog(title, h("form", { onsubmit: submit }, grid, err,
        h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, okLabel || "OK"),
          h("button", { class: "btn", type: "button", onclick: closeEditor }, "Cancel"))));
      const first = fields.find((f) => !f.disabled);
      if (first) els[first.k].focus();
    }
    function confirmDialog(title, text, okLabel, onOk, cls) {
      const go = h("button", { class: cls || "btn danger", type: "button", onclick: () => { closeEditor(); onOk(); } }, okLabel);
      openDialog(title, h("p", {}, text),
        h("div", { class: "toolbar" }, go, h("button", { class: "btn", type: "button", onclick: closeEditor }, "Cancel")));
      go.focus();
    }

    function closeMenu() {
      if (!menuEl) return;
      closeSub();
      menuEl.remove(); menuEl = null;
      document.removeEventListener("click", outsideClick, true);
      document.removeEventListener("keydown", menuKey, true);
      window.removeEventListener("blur", closeMenu);
      window.removeEventListener("resize", closeMenu);
    }
    let subEl = null, sub2El = null;   // the second menu, and a third one beside it for a sub-item that has sub-items of its own
    function closeSub2() {
      if (sub2El) { sub2El.remove(); sub2El = null; }
      if (subEl) subEl.querySelectorAll("button.open").forEach((b) => b.classList.remove("open"));
    }
    function closeSub() {
      if (sub2El) { sub2El.remove(); sub2El = null; }
      if (subEl) { subEl.remove(); subEl = null; }
      // the parent item's "open" highlight must go with its submenu, or it stays lit after the pointer moves on
      if (menuEl) menuEl.querySelectorAll("button.open").forEach((b) => b.classList.remove("open"));
    }
    const outsideClick = (e) => { if (!(menuEl && menuEl.contains(e.target)) && !(subEl && subEl.contains(e.target)) && !(sub2El && sub2El.contains(e.target))) closeMenu(); };
    function menuKey(e) {
      if (!menuEl) return;
      if (e.key === "Escape") { e.preventDefault(); closeMenu(); return; }
      const cur = document.activeElement;
      if (e.key === "ArrowRight" && cur && cur.dataset && cur.dataset.sub) { e.preventDefault(); cur.click(); return; }
      if (e.key === "ArrowLeft" && sub2El && sub2El.contains(cur)) { e.preventDefault(); const p = subEl.querySelector("button.open"); closeSub2(); if (p) p.focus(); return; }
      if (e.key === "ArrowLeft" && subEl && subEl.contains(cur)) { e.preventDefault(); const p = menuEl.querySelector("button.open"); closeSub(); if (p) p.focus(); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const box = sub2El && sub2El.contains(cur) ? sub2El : subEl && subEl.contains(cur) ? subEl : menuEl;
        const items = [...box.querySelectorAll("button")];
        const i = items.indexOf(cur);
        items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
      }
    }
    // items: [label, handler, "danger"?, subitems?]. An item with subitems opens a second menu beside the first
    // when the pointer rests on it (or on click / the right arrow key); the sub-items are [label, handler, why-not?, subitems?] (a reason greys one out; a sub-item with subitems opens a third menu).
    let menuAt = { x: 0, y: 0 };
    function openMenu(e, items) {
      e.preventDefault(); e.stopPropagation();
      closeMenu();
      menuAt = { x: e.clientX || 0, y: e.clientY || 0 };
      const openSub2 = (btn, subs2) => {
        closeSub2();
        btn.classList.add("open");
        sub2El = h("div", { class: "cv-menu cv-sub", role: "menu" }, subs2.map(([label, fn, off]) => off
          ? h("button", { type: "button", role: "menuitem", disabled: true, title: off }, plain(label))
          : h("button", { type: "button", role: "menuitem", onclick: () => { closeMenu(); fn(); } }, plain(label))));
        root.append(sub2El);
        const pr = subEl.getBoundingClientRect(), br = btn.getBoundingClientRect(), sr = sub2El.getBoundingClientRect();
        const left = pr.right + sr.width + 4 <= window.innerWidth ? pr.right - 2 : Math.max(4, pr.left - sr.width + 2);
        sub2El.style.left = left + "px";
        sub2El.style.top = Math.max(4, Math.min(br.top - 4, window.innerHeight - sr.height - 4)) + "px";
      };
      const openSub = (btn, subs) => {
        closeSub();
        menuEl.querySelectorAll("button.open").forEach((b) => b.classList.remove("open"));
        btn.classList.add("open");
        subEl = h("div", { class: "cv-menu cv-sub", role: "menu" }, subs.map(([label, fn, off, subs2]) => {
          if (subs2 && !off) {
            const b = h("button", { type: "button", role: "menuitem", class: "has-sub", "aria-haspopup": "true", "data-sub": "1", onclick: () => { openSub2(b, subs2); sub2El.querySelector("button").focus(); } }, plain(label), h("span", { class: "arrow" }, "▸"));
            b.addEventListener("mouseenter", () => openSub2(b, subs2));
            return b;
          }
          return off
            ? h("button", { type: "button", role: "menuitem", disabled: true, title: off, onmouseenter: closeSub2 }, plain(label))
            : h("button", { type: "button", role: "menuitem", onmouseenter: closeSub2, onclick: () => { closeMenu(); fn(); } }, plain(label));
        }));
        root.append(subEl);
        const pr = menuEl.getBoundingClientRect(), br = btn.getBoundingClientRect(), sr = subEl.getBoundingClientRect();
        const left = pr.right + sr.width + 4 <= window.innerWidth ? pr.right - 2 : Math.max(4, pr.left - sr.width + 2);
        subEl.style.left = left + "px";
        subEl.style.top = Math.max(4, Math.min(br.top - 4, window.innerHeight - sr.height - 4)) + "px";
      };
      menuEl = h("div", { class: "cv-menu", role: "menu" }, items.map((it) => {
        if (it === "-") return h("div", { class: "sep", role: "separator" });
        const [label0, fn, cls, subs, off] = it;
        const label = plain(label0);
        if (!subs) {
          if (off) return h("button", { type: "button", role: "menuitem", class: cls || "", disabled: true, title: off, onmouseenter: closeSub }, label);
          return h("button", { type: "button", role: "menuitem", class: cls || "", onmouseenter: closeSub, onclick: () => { closeMenu(); fn(); } }, label);
        }
        if (off) return h("button", { type: "button", role: "menuitem", class: "has-sub", disabled: true, title: off, onmouseenter: closeSub }, label);
        const btn = h("button", { type: "button", role: "menuitem", class: "has-sub", "aria-haspopup": "true", "data-sub": "1", onclick: () => { openSub(btn, subs); subEl.querySelector("button").focus(); } }, label, h("span", { class: "arrow" }, "▸"));
        btn.addEventListener("mouseenter", () => openSub(btn, subs));
        return btn;
      }));
      root.append(menuEl);
      const r = menuEl.getBoundingClientRect();
      // keyboard-opened menus report 0,0: fall back to the element's corner
      const x = e.clientX || (e.target.getBoundingClientRect ? e.target.getBoundingClientRect().left : 0);
      const y = e.clientY || (e.target.getBoundingClientRect ? e.target.getBoundingClientRect().bottom : 0);
      menuEl.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + "px";   // CSSOM, allowed by the CSP
      menuEl.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + "px";
      menuEl.querySelector("button").focus();
      document.addEventListener("click", outsideClick, true);
      document.addEventListener("keydown", menuKey, true);
      window.addEventListener("blur", closeMenu);
      window.addEventListener("resize", closeMenu);
    }
    // ── a server's statistics (right-click ▸ Statistics…; CLI: --server-stats) ──
    const niceMaxV = (v, floor) => {
      if (v <= floor) return floor;
      const p = Math.pow(10, Math.floor(Math.log10(v)));
      for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
      return 10 * p;
    };
    const stampV = (sec, step, long) => {
      const d = new Date(sec * 1000);
      const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
      return step >= 3600 || long ? d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hm : hm;
    };
    function tsChart(title, d, series, o) {
      // the last bucket is still filling (it holds only part of a step), so it is left out: plotted, it would be a drop to nearly nothing
      const n = series[0].values.length - (partialLast(d, series[0].values.length) ? 1 : 0);
      series = series.map((s) => ({ ...s, values: s.values.slice(0, n) }));
      const peak = Math.max(0, ...series.flatMap((s) => s.values));
      const max = o.fixedMax || niceMaxV(peak, o.floor || 10);
      const W = 620, H = 230, L = axisMargin([0, 1, 2, 3, 4].map((g) => o.axis((max * g) / 4)), 62), R = 12, T = 12, B = 28, pw = W - L - R, ph = H - T - B;
      const x = (i) => L + (n <= 1 ? pw / 2 : (pw * i) / (n - 1));
      const y = (v) => T + ph - (ph * Math.min(v, max)) / max;
      const svg = sv("svg", { class: "qchart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": title + " over time" });
      for (let g = 0; g <= 4; g++) {
        const v = (max * g) / 4;
        svg.append(sv("line", { class: "qgrid", x1: L, x2: W - R, y1: y(v), y2: y(v) }), sv("text", { class: "qax", x: L - 6, y: y(v) + 4, "text-anchor": "end" }, o.axis(v)));
      }
      const ticks = Math.min(8, n);
      const long = d.step >= 600 && d.to - d.from > 20 * 3600;
      for (let k = 0; k < ticks; k++) {
        const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
        svg.append(sv("text", { class: "qax", x: x(i), y: H - 8, "text-anchor": k === 0 ? "start" : k === ticks - 1 ? "end" : "middle" }, stampV(d.start + i * d.step, d.step, long)));
      }
      for (const s of series) {
        let path = "", pen = false;
        s.values.forEach((v, i) => { if (v < 0) { pen = false; return; } path += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1); pen = true; });
        if (path) svg.append(sv("path", { class: "qline " + s.cls, d: path }));
        // a minute with data between two without has no line to show it: a dot, so it is not mistaken for nothing
        s.values.forEach((v, i) => { if (v >= 0 && !(i > 0 && s.values[i - 1] >= 0) && !(i < n - 1 && s.values[i + 1] >= 0)) svg.append(sv("circle", { class: "qpt " + s.cls, r: 2.5, cx: x(i).toFixed(1), cy: y(v).toFixed(1) })); });
      }
      const cross = sv("line", { class: "qcross hidden", y1: T, y2: T + ph });
      const dots = series.map((s) => sv("circle", { class: "qdot hidden " + s.cls, r: 4, cx: 0, cy: 0 }));
      const tip = sv("g", { class: "qtip hidden" });
      const tipBg = sv("rect", { class: "qtipbg", rx: 6, width: 250, height: 20 + 18 * (series.length + 1) });
      const tipHead = sv("text", { class: "qtiph", x: 10, y: 17 });
      const tipRows = series.map((s, k) => sv("g", { transform: `translate(10 ${36 + 18 * k})` }, sv("rect", { class: s.cls + " sw", width: 10, height: 10, y: -9, rx: 2 }), sv("text", { class: "qtipt", x: 16, y: 0 }, "")));
      tip.append(tipBg, tipHead, ...tipRows);
      const hit = sv("rect", { class: "qhit", x: L, y: T, width: pw, height: ph,
        onmousemove: (e) => {
          const r = svg.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / pw) * (n - 1))));
          cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.classList.remove("hidden");
          series.forEach((s, k) => { const v = s.values[i]; dots[k].classList.toggle("hidden", v < 0); dots[k].setAttribute("cx", x(i)); dots[k].setAttribute("cy", v < 0 ? 0 : y(v)); });
          tipHead.textContent = new Date((d.start + i * d.step) * 1000).toLocaleString();
          series.forEach((s, k) => { tipRows[k].lastChild.textContent = s.label + ": " + (s.values[i] < 0 ? "no data" : s.text(i)); });
          const tx = x(i) > W / 2 ? x(i) - 260 : x(i) + 12;
          tip.setAttribute("transform", `translate(${tx} ${T + 6})`); tip.classList.remove("hidden");
        },
        onmouseleave: () => { cross.classList.add("hidden"); tip.classList.add("hidden"); dots.forEach((dt) => dt.classList.add("hidden")); } });
      svg.append(cross, ...dots, hit, tip);
      const legend = series.length > 1 || o.legend ? h("div", { class: "qlegend" }, series.map((s) => h("span", { class: "qchip " + s.cls }, h("span", { class: "sw" }), s.label))) : null;
      return h("div", { class: "tsc" }, h("h3", {}, tc(title)), legend, svg);
    }

    // The statistics dialog for a server, a gateway or one domain on a server.  It is built once; choosing another
    // range only swaps the numbers and charts in place (the old charts stay until the new ones arrive), so the box
    // never shrinks and grows again.
    const pctAxis = (v) => (Number.isInteger(v) ? v : v.toFixed(1)) + "%";
    const msAxis = (v) => (Number.isInteger(v) ? v : v.toFixed(1)) + " ms";
    async function statsDialog(spec, rng) {   // spec: { key, title, kind }
      rng = rng || "1h";
      let d = dlg && dlg.dataset.stats === spec.key ? dlg : null;
      if (!d) {
        const sum = h("p", { class: "hint" }, "Loading…");
        const body = h("div", {});
        const tabs = h("div", { class: "toolbar" }, h("span", { class: "segs", role: "group", "aria-label": "Time range" }, [["1h", "Last hour"], ["1d", "Last day"], ["7d", "Last week"]].map(([k, l]) =>
          h("button", { class: "seg", type: "button", "data-r": k, onclick: () => statsDialog(spec, k) }, l))));
        const nodes = h("span", { class: "hint stats-nodes" });   // a gateway's graphs: which nodes' history this is (filled in below)
        tabs.append(nodes);
        d = openDialog("Statistics — " + spec.title, tabs, sum, body);
        d.prepend(h("button", { class: "dlg-x", type: "button", "aria-label": "Close", title: "Close", onclick: closeEditor }, "✕"));   // first, so it floats to the top-right corner and sticks there
        d.dataset.stats = spec.key;
        d.style.width = "min(46rem, calc(100vw - 2rem))";   // CSSOM, allowed by the CSP
        d.sum = sum; d.body = body; d.nodes = nodes;
      }
      for (const b of d.querySelectorAll(".segs .seg")) b.setAttribute("aria-pressed", b.dataset.r === rng ? "true" : "false");
      d.rng = rng;
      const sum = d.sum, body = d.body;
      try {
        const r = (await api("GET", "/api/serverstats?addr=" + encodeURIComponent(spec.key) + "&from=" + rng)).data;
        if (dlg !== d || d.rng !== rng) return;   // closed, or another range was chosen meanwhile
        if (!r.known) { clear(body); sum.hidden = false; sum.textContent = "Nothing recorded for this " + spec.kind + " yet (the daemon keeps 7 days, and only once it has something to count)."; return; }
        d.nodes.textContent = r.kind !== "gateway" ? (r.via_cluster ? "Counted on " + r.nodes + (r.nodes === 1 ? " other node" : " other nodes") + " (this node does not probe it)" : "") : r.nodes_off > 0 ? "Nodes counted: " + r.nodes + " of " + (r.nodes + r.nodes_off) + " (" + r.nodes_off + " not answering)" : r.nodes > 1 ? "All " + r.nodes + " nodes counted together" : "";
        const f1 = (v) => (v < 0 ? "no data" : v.toFixed(2));
        const dd = { start: r.start, step: r.step, from: r.from, to: r.to };
        const lat = (name) => tsChart(name, dd, [
          { label: "Average", cls: "t1", values: r.latency, text: (i) => f1(r.latency[i]) + " ms" },
          { label: "Worst", cls: "t3", values: r.latency_max, text: (i) => f1(r.latency_max[i]) + " ms" }], { floor: 1, axis: msAxis, legend: true });
        let charts;
        if (r.kind === "gateway") {
          charts = [
            lat("Answer time (as clients see it)"),
            tsChart("Errors", dd, [{ label: "Errors", cls: "t6", values: r.loss, text: (i) => r.loss[i].toFixed(2) + "% of " + r.queries[i] + " queries" }], { floor: 1, axis: pctAxis }),
            tsChart("Availability", dd, [{ label: "Available", cls: "t3", values: r.avail, text: (i) => r.avail[i].toFixed(2) + "% of the time" }], { fixedMax: 100, axis: pctAxis }),
            tsChart("Queries per second", dd, [
              { label: "All", cls: "t1", values: r.qps, text: (i) => r.qps[i].toFixed(1) + " per second" },
              { label: "From the cache", cls: "t4", values: r.hit_qps, text: (i) => r.hit_qps[i].toFixed(1) + " per second" }], { floor: 1, axis: (v) => (Number.isInteger(v) ? v : v.toFixed(1)) + "/s", legend: true })];
        } else if (r.kind === "domain") {
          charts = [lat("Latency"),
            tsChart("Failed probes", dd, [{ label: "Failed probes", cls: "t6", values: r.loss, text: (i) => r.loss[i].toFixed(2) + "% of the probes" }], { floor: 1, axis: pctAxis })];
        } else {
          charts = [lat("Latency"),
            tsChart("Failed probes", dd, [{ label: "Failed probes", cls: "t6", values: r.loss, text: (i) => r.loss[i].toFixed(2) + "% of the probes" }], { floor: 1, axis: pctAxis }),
            tsChart("Failed queries", dd, [{ label: "Failed queries", cls: "t6", values: r.query_loss || [], text: (i) => r.query_loss[i].toFixed(2) + "% of " + r.queries[i] + " queries" }], { floor: 1, axis: pctAxis })];
        }
        sum.hidden = true;   // the graphs say it all; the line is only for "loading", "nothing recorded" and errors
        clear(body).append(...charts);
      } catch (e) { if (dlg === d) { sum.hidden = false; sum.textContent = "Could not load the statistics: " + (e.message || e); } }
    }
    const serverStats = (g, addr) => statsDialog({ key: addr, title: srvTitle(g, addr), kind: "server" });
    const gatewayStats = (g) => statsDialog({ key: "gw:" + g.group_id, title: "gateway " + gwLabel(g), kind: "gateway" });
    const domainStats = (g, addr, di) => {
      const q = effQueries(g, addr)[di];
      if (q) statsDialog({ key: "dom:" + addr + "|" + q.name + "|" + q.type, title: q.name + " " + q.type + " on " + srvTitle(g, addr), kind: "domain" });
    };

    // "Pause ▸ This node / All nodes" and "Resume ▸ …": a menu that opens beside this one while the pointer is on the item.
    // `scopeOn(scope)` says whether the thing is paused in that scope; only the scopes that can still change are offered.
    const pauseItems = (noun, scopeOn, act, whyNot) => {
      const subs = (pause) => [["node", "This node"], ["all", "All nodes"]].filter(([sc]) => scopeOn(sc) !== pause).map(([sc, t]) => [t, () => act(sc, pause)]);
      const items = [];
      // never both: a paused item offers only Resume (for the scopes it is paused in), otherwise only Pause
      if (scopeOn("node") || scopeOn("all")) items.push(["Resume" + (noun ? " " + noun : ""), null, "", subs(false)]);
      else items.push(["Pause" + (noun ? " " + noun : ""), null, "", subs(true), whyNot || ""]);
      return items;
    };
    // Add ▸ Anycast address / DNS server (or NTP server) / Node (one item per node that was removed from the gateway) / AnyName address (ntpdir, with AnyName on the host)
    const addGwItem = (g) => ["Add", null, "", [
      ...(g.piggyback ? [] : [["Anycast address", () => anycastForm(g)]]),
      ["DNS server", () => serverForm(g)],
      ...(g.piggyback ? [] : addNodeSubs(g))]];
    const gwItems = (g) => [["Statistics", () => gatewayStats(g)],
      "-",
      ["Edit", null, "", [["Gateway", () => gatewayForm(g)], ["Fallback servers", () => fallbackForm(g)]]], addGwItem(g), pasteGwItem(g),
      ...pauseItems("", (sc) => !!g[sc === "all" ? "paused_all" : "paused"], (sc, p) => pauseGateway(g, sc, p)), "-", ["Delete", delSel, "danger"]];
    // a server's address as the packet filter and the log search want it: the host, and the port its queries go to
    const srvTarget = (addr) => {
      let a = String(addr).trim(), port = 53;
      const m = /^(tls|https):\/\//i.exec(a);
      if (m) { port = m[1].toLowerCase() === "tls" ? 853 : 443; a = a.slice(m[0].length); }
      a = a.replace(/\/.*$/, "");
      let host = a;
      const b = /^\[([^\]]+)\](?::(\d+))?$/.exec(a);
      if (b) { host = b[1]; if (b[2]) port = Number(b[2]); }
      else if ((a.match(/:/g) || []).length === 1) { const i = a.indexOf(":"); host = a.slice(0, i); port = Number(a.slice(i + 1)) || port; }
      return { host, port, ip: /^[0-9.]+$/.test(host) || host.includes(":") };
    };
    // Monitor ▸ Capture with the filter for this server filled in, ready for Start.  The packet filter works on addresses, so a server
    // given by host name is looked up first (the node does it; IPv4 preferred); if that fails, only the port is filtered on
    const goCapture = async (addr) => {
      const t = srvTarget(addr);
      let ip = t.ip ? t.host : "";
      if (!ip) { try { const r = (await api("GET", "/api/dnslookup?lookup=" + encodeURIComponent(t.host))).data; if (r && r.found && r.addr) ip = r.addr; } catch (_) { /* no address: filter on the port */ } }
      state.prefill.capture = (ip ? "host " + ip + " and " : "") + "port " + t.port;
      selectTab("capture");
    };
    // Monitor ▸ Log searched for this server
    const goLog = (addr) => { state.prefill.log = srvTarget(addr).host; selectTab("log"); };
    // Right-click ▸ Copy ▸ Server / Domain / All domains, and Paste ▸ the same.  Each kind has its own place on the clipboard.  A domain or
    // all of a server's domains are pasted on a server (this gateway's or another's): the names and types are added to its tests, and any it
    // already has are left out.  A server (its name, its type and zone lists, all its test domains) is pasted on a gateway: an address that is
    // not on that gateway yet is added as it is; one that is already there needs its own, so the Add DNS server form opens with everything else
    // filled in.  Only names, types and settings are copied; a pause stays where it was.
    let domClip = null, domsClip = [], srvClip = null;
    const sameQuery = (a, b) => String(a.name).replace(/\.$/, "").toLowerCase() === String(b.name).replace(/\.$/, "").toLowerCase() && String(a.type).toUpperCase() === String(b.type).toUpperCase();
    const newDomains = (g, addr, list) => list.filter((q) => !effQueries(g, addr).some((x) => sameQuery(x, q)));
    const pasteListWhy = (g, addr, list, none) => (!list.length ? none : !newDomains(g, addr, list).length ? (list.length === 1 ? list[0].name + " (" + list[0].type + ") is" : "All " + list.length + " domains are") + " already tested on this server" : "");
    const pasteDomainWhy = (g, addr) => pasteListWhy(g, addr, domClip ? [domClip] : [], "No domain copied yet: right-click a domain ▸ Copy ▸ Domain");
    const pasteDomainsWhy = (g, addr) => pasteListWhy(g, addr, domsClip, "No domains copied yet: right-click a server ▸ Copy ▸ All domains");
    function pasteList(g, addr, list) {
      const add = newDomains(g, addr, list).map((q) => ({ name: q.name, type: q.type }));
      if (!add.length) return;
      quick(() => { const own = ownQueries(g, addr); const first = own.length; own.push(...add); cv.sel = { kind: "dom", addr, di: first }; });
    }
    const serverClip = (g, addr) => {
      const f = srvForward(g, addr);
      return { addr, label: srvName(g, addr), forward: f ? { lists: (f.lists || []).slice(), ...(f.zones_only ? { zones_only: true } : {}) } : null, queries: effQueries(g, addr).map((q) => ({ name: q.name, type: q.type })), cert: { ...srvCert(g, addr) } };
    };
    const copyServer = (g, addr) => { srvClip = serverClip(g, addr); };
    const pasteServerWhy = () => {
      if (!srvClip) return "No server copied yet: right-click a server ▸ Copy ▸ Server";
      const have = forwardListNames(), missing = ((srvClip.forward || {}).lists || []).filter((l) => !have.includes(l));
      return missing.length ? "There is no zone list called " + missing.join(", ") + " any more" : "";
    };
    const pushServer = (g, c) => {
      g.dns.servers.push(c.addr);
      g.dns.server_queries[c.addr] = c.queries.map((q) => ({ ...q }));
      if (c.forward) { g.dns.server_forward = g.dns.server_forward || {}; g.dns.server_forward[c.addr] = { ...c.forward, lists: c.forward.lists.slice() }; }
      if (c.label) { g.dns.server_names = g.dns.server_names || {}; g.dns.server_names[c.addr] = c.label; }
      if (c.cert && (c.cert.name || c.cert.insecure)) { g.dns.server_tls = g.dns.server_tls || {}; g.dns.server_tls[c.addr] = { ...c.cert }; }
    };
    function pasteServer(g) {
      if (pasteServerWhy()) return;
      const c = srvClip;
      ensureDNS(g);
      if (g.dns.servers.includes(c.addr)) { serverForm(g, null, { forward: c.forward, queries: c.queries, cert: c.cert }); return; }
      quick(() => { pushServer(g, c); cv.sel = { kind: "srv", addr: c.addr }; });
    }
    // Copy ▸ All servers (every server of the gateway) and Paste ▸ All servers on another gateway: the ones it does not have yet are added
    // as they are (the ones it has are left alone, so no form opens); a pause stays where it was.
    let srvsClip = null;
    const copyAllServers = (g) => { srvsClip = { gid: g.group_id, list: ((g.dns && g.dns.servers) || []).map((a) => serverClip(g, a)) }; };
    const serversToAdd = (g) => (srvsClip ? srvsClip.list.filter((c) => !((g.dns && g.dns.servers) || []).includes(c.addr)) : []);
    const pasteServersWhy = (g) => {
      if (!srvsClip) return "No servers copied yet: right-click a server ▸ Copy ▸ All servers";
      const add = serversToAdd(g);
      if (!add.length) return srvsClip.gid === g.group_id ? "Those are on this gateway: paste them on another gateway" : "This gateway already has all of them";
      const have = forwardListNames(), missing = [...new Set(add.flatMap((c) => (c.forward || {}).lists || []).filter((l) => !have.includes(l)))];
      return missing.length ? "There is no zone list called " + missing.join(", ") + " any more" : "";
    };
    function pasteServers(g) {
      if (pasteServersWhy(g)) return;
      const add = serversToAdd(g);
      ensureDNS(g);
      quick(() => { for (const c of add) pushServer(g, c); cv.sel = { kind: "srv", addr: add[0].addr }; });
    }
    // the Copy and Paste items: on a domain or a server (q is the domain, when it is one), and on a gateway (only a server can be pasted there)
    const copyItem = (g, addr, q) => ["Copy", null, "", [
      ["Server", () => copyServer(g, addr)],
      ["All servers", () => copyAllServers(g), ((g.dns && g.dns.servers) || []).length > 1 ? "" : "This gateway has only this server"],
      ...(q ? [["Domain", () => { domClip = { name: q.name, type: q.type }; }]] : []),
      ["All domains", () => { domsClip = effQueries(g, addr).map((x) => ({ name: x.name, type: x.type })); }, effQueries(g, addr).length ? "" : "This server has no domains to copy"]]];
    const pasteItem = (g, addr) => ["Paste", null, "", [
      ["Server", () => pasteServer(g), pasteServerWhy()],
      ["All servers", () => pasteServers(g), pasteServersWhy(g)],
      ["Domain", () => pasteList(g, addr, domClip ? [domClip] : []), pasteDomainWhy(g, addr)],
      ["All domains", () => pasteList(g, addr, domsClip), pasteDomainsWhy(g, addr)]]];
    const pasteGwItem = (g) => ["Paste", null, "", [["Server", () => pasteServer(g), pasteServerWhy()], ["All servers", () => pasteServers(g), pasteServersWhy(g)], ...pasteAnySubs(g)]];
    const srvItems = (g, addr) => [["Statistics", () => serverStats(g, addr)], ["Capture", () => goCapture(addr)], ["Logs", () => goLog(addr)], "-", ["Edit", () => serverForm(g, addr)], ["Add domain", () => domainForm(g, addr, null)],
      copyItem(g, addr), pasteItem(g, addr),
      ...pauseItems("", (sc) => ((sc === "all" ? (g.dns || cv.cfg.dns || {}).paused_servers : cv.cfg.paused_servers_here) || []).includes(addr), (sc, p) => pauseServer(g, addr, sc, p), lastServerWhy(g, addr)), "-", ["Delete", delSel, "danger"]];
    // Pause / resume announcing one anycast address: on this node only (kept in this node's own settings) or on every node (shared)
    const anyPauseList = (g, scope) => (scope === "all" ? "paused_vips" : "paused_vips_here");
    const anyPaused = (g, addr, scope) => (g[anyPauseList(g, scope)] || []).includes(addr);
    function pauseAnycast(g, addr, scope, pause) {
      quick(() => {
        const k = anyPauseList(g, scope), l = (g[k] || []).filter((x) => x !== addr);
        g[k] = pause ? l.concat(addr) : l;
        if (!g[k].length) delete g[k];
      });
    }
    // Right-click an anycast address ▸ Copy ▸ Anycast address / All anycast addresses (every one on its gateway), then right-click ANOTHER
    // gateway ▸ Paste ▸ the same.  They are added to that gateway's own list (a pause stays where it was).  Copy also puts them on the
    // system clipboard as plain text.  Pasting on the gateway they came from is refused; an address the gateway already has, or that is
    // any gateway's shared address, is left out.
    let anyClip = null, anysClip = null;
    const copyAnycast = (g, addr) => { anyClip = { list: [addr], gid: g.group_id }; try { navigator.clipboard.writeText(addr); } catch (_) { /* the page keeps it for Paste */ } };
    const copyAllAnycast = (g) => { anysClip = { list: (g.extra_vips || []).slice(), gid: g.group_id }; try { navigator.clipboard.writeText(anysClip.list.join("\n")); } catch (_) { /* the page keeps it for Paste */ } };
    const anyPasteList = (g, clip) => (clip.list || []).map((x) => x.toLowerCase()).filter((a) => !(g.extra_vips || []).includes(a)
      && !groups().some((x) => [x.vip4, x.vip6, ...(x.more_vip4 || []), ...(x.more_vip6 || [])].some((z) => z && z.split("/")[0].toLowerCase() === a)));
    const pasteAnyWhy = (g, clip, none) => {
      if (!clip) return none;
      if (clip.gid === g.group_id) return "Those are on this gateway: paste them on another gateway";
      if (!clip.list.length) return "That gateway has no anycast addresses";
      if (!anyPasteList(g, clip).length) return clip.list.length === 1 ? "This gateway already has that address, or it is a gateway's own address" : "This gateway already has all of them, or they are gateways' own addresses";
      return "";
    };
    const pasteOneWhy = (g) => pasteAnyWhy(g, anyClip, "No anycast address copied yet: right-click an anycast address ▸ Copy ▸ Anycast address");
    const pasteAllWhy = (g) => pasteAnyWhy(g, anysClip, "No anycast addresses copied yet: right-click an anycast address ▸ Copy ▸ All anycast addresses");
    function pasteAnycast(g, clip) {
      if (pasteAnyWhy(g, clip, "none")) return;
      const add = anyPasteList(g, clip);
      quick(() => { g.extra_vips = (g.extra_vips || []).concat(add); cv.sel = { kind: "any", addr: add[0] }; });
    }
    const copyAnyItem = (g, addr) => ["Copy", null, "", [["Anycast address", () => copyAnycast(g, addr)], ["All anycast addresses", () => copyAllAnycast(g), (g.extra_vips || []).length > 1 ? "" : "This gateway has only this one"]]];
    const pasteAnySubs = (g) => [["Anycast address", () => pasteAnycast(g, anyClip), pasteOneWhy(g)], ["All anycast addresses", () => pasteAnycast(g, anysClip), pasteAllWhy(g)]];
    const anyItems = (g, addr) => [["Edit", () => anycastForm(g, addr)], copyAnyItem(g, addr),
      ...pauseItems("", (sc) => anyPaused(g, addr, sc), (sc, p) => pauseAnycast(g, addr, sc, p)), "-", ["Delete", delSel, "danger"]];
    const domItems = (g, addr, di) => {
      const q = effQueries(g, addr)[di];
      const on = (sc) => ((sc === "all" ? (g.dns || cv.cfg.dns || {}).paused_queries : cv.cfg.paused_queries_here) || []).includes(qKey(addr, q));
      return [["Statistics", () => domainStats(g, addr, di)], "-", ["Edit", () => domainForm(g, addr, di)],
        ...(q ? [copyItem(g, addr, q), pasteItem(g, addr)] : []),
        ...(q ? pauseItems("", on, (sc, p) => pauseDomain(g, addr, q, sc, p)) : []), "-", ["Delete", delSel, "danger"]];
    };
    // the cluster's nodes (the parallelograms left of the circle)
    const nodeTip = (n) => [
      n.name + (n.self ? " (this node)" : "") + " — " + n.detail,
      "Address: " + n.addr + (n.hostname && n.hostname !== n.name ? " (host " + n.hostname + ")" : ""),
      ...(n.addrs || []).filter((i) => (i.v4 || []).length + (i.v6 || []).length).map((i) => i.name + ": " + [...(i.v4 || []), ...(i.v6 || [])].join(", ")),   // Ethernet interfaces: IPv4 and IPv6 GUA
      "Role: " + (n.role === "primary" ? "primary" : "replica"),
      isController(n) ? (controllerKind(n) === "v6" ? "Gateway controller (IPv6)" : "Gateway controller") : "",
      n.self ? "Last seen: just now" : n.reachable ? "Last seen: " + (n.last_seen ? spanText(Date.now() / 1000 - n.last_seen) + " ago" : "just now") : "",
      n.uptime_sec > 0 ? "Up: " + spanText(n.uptime_sec) : "",
      n.version ? "Version: " + n.version + (n.version_differs ? " (not the same as this node's)" : "") : "",
      n.reachable || n.self ? (n.behind ? "Settings: behind the primary's" : "Settings: up to date") : "",
      n.host ? "Host: " + (n.host.cpu_pct >= 0 ? "CPU " + Math.round(n.host.cpu_pct) + "%, " : "") + "memory " + Math.round(n.host.mem_pct) + "%" + (n.host.disk_pct >= 0 ? ", disk " + Math.round(n.host.disk_pct) + "%" + (n.host.disk_mount ? " (" + n.host.disk_mount + ")" : "") : "") + " — amber above 85%" : "",
      n.updating ? "An update is in progress" : "", n.soak_sec > 0 ? soakTip(n.soak_sec) : "", n.update_failed ? "Update failed: " + n.update_failed : "",
    ].filter(Boolean).join("\n");
    // open another node (the Node menu, top right), optionally on one page; this node's own address stands for "this node"
    const openNode = (n, tab) => { const me = selfNode(); setTarget(me && n.addr === me.addr ? null : n.addr); if (tab) selectTab(tab); };
    // Pause or resume any reachable node from its shape: this node directly, another through the cluster relay (the same call the
    // Node page makes on the node picked in the Node menu).  Until that node reports back (up to a sync interval) the shape shows
    // "pausing…" / "resuming…" so the click is seen at once.
    const nodeCall = (n, method, path, body) => {
      const me = selfNode(), to = n.self || (me && n.addr === me.addr) ? null : n.addr;   // this node: straight, never through the relay
      return api(method, to ? "/api/proxy?node=" + encodeURIComponent(to) + "&path=" + encodeURIComponent(path) : path, body, true);
    };
    function pauseNode(n) {
      const want = !n.node_paused;
      const go = async () => {
        try { await nodeCall(n, "POST", "/api/nodepause", { paused: want }); }
        catch (e) { refresh(); return; }   // the menu item is greyed when the server would refuse; no message
        cv.nodeWait = cv.nodeWait || {};
        cv.nodeWait[n.addr] = { want, until: Date.now() + 15000 };
        draw(); refresh();
      };
      go();
    }
    // Make a node the gateway controller for all groups (the Node page's button, aimed at the node whose shape was clicked): it takes
    // the role first, then the node that held it is asked to step down, so clients lose nothing.
    function makeController(n) {
      const go = async () => {
        try { await nodeCall(n, "POST", "/api/assert-agc", {}); } catch (e) { /* the drawing shows who the controller is */ }
        draw(); refresh();
      };
      go();
    }
    // Restart or shut down the host of a node, now (the Node page's Host section, aimed at the node whose shape was clicked).  When a
    // gateway would lose its last serving member the daemon says so, and the admin can go ahead anyway.
    function powerNode(n, action) {
      const verb = action === "restart" ? "Restart" : "Shut down", who = n.self ? "this node" : n.name;
      const run = async (force) => {
        try {
          await nodeCall(n, "POST", "/api/power", force ? { action, when: "now", force: true } : { action, when: "now" });
        } catch (e) {
          if (!force && /^not safe to /.test(e.message || "")) {
            confirmDialog("Go ahead anyway?", String(e.message).replace(/ \(to go ahead anyway.*$/, "") + " Clients of that gateway will be interrupted.", verb + " anyway", () => run(true));
            return;
          }
        }
      };
      if (action === "restart") { run(false); return; }   // no popup: the daemon itself refuses (and asks) when a gateway would lose its last serving member
      confirmDialog(verb + " the host of " + who + "?", (action === "restart" ? "The host reboots" : "The host powers off and stays off until it is powered on again") +
        (n.self ? (action === "restart" ? ", and you lose access to this page until it is back. " : ". You lose access to this page. ") : ". ") +
        "Its gateways stop serving and the other nodes take over.", verb + " host", () => run(false));
    }
    // Rename the host of a node (the node's operating-system name and its /etc/hosts entry); the drawing shows the new name once the
    // node reports it.
    function renameNode(n) {
      const input = h("input", { type: "text", autocomplete: "off", spellcheck: "false", maxlength: "253", value: n.name || "", "aria-label": "Host name" });
      const err = h("div", { "aria-live": "polite" });
      const d = h("dialog", { class: "cv-dialog", "aria-label": "Rename " + (n.name || "node") });
      const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
      d.addEventListener("close", () => d.remove());
      d.append(h("h2", {}, "Rename " + (n.name || "node")),
        h("form", { onsubmit: async (ev) => {
          ev.preventDefault();
          const v = input.value.trim().toLowerCase();
          if (!v || v.length > 253 || !v.split(".").every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) { errorBox(err, "Use letters, digits and - in parts of up to 63 characters, separated by dots."); return; }
          if (v === n.name && !v.includes(".")) { close(); return; }
          let r;
          try { r = await nodeCall(n, "POST", "/api/host/rename", { hostname: v }); }
          catch (e) { errorBox(err, e.message || "Could not rename the host."); return; }
          draw(); refresh();
          if (r && r.dns_error) { errorBox(err, "Renamed, but DNS: " + r.dns_error); return; }
          close();
        } },
        h("label", { class: "f wide" }, "Host name", input),
        err,
        h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, "Rename"), h("button", { class: "btn", type: "button", onclick: close }, "Cancel"))));
      root.append(d);
      d.showModal();
      input.focus(); input.select();
    }
    // Remove a node from the gateway shown (a shared setting, kept in the gateway's own settings): it serves nothing of it, whichever
    // node you look from, and is no longer drawn.  The gateway's right-click ▸ Add node brings it back.  The last node serving it
    // cannot be removed (pause the gateway instead).
    function nodeMember(n) {
      const g = curGroup();
      if (!g) return;
      const left = (statusOf(g).nodes || []).filter((x) => x.node_id && x.node_id !== n.node_id && !(g.excluded_nodes || []).includes(x.node_id)).length;
      if (!left) return;
      confirmDialog("Remove " + (n.self ? "this node" : n.name) + " from gateway " + gwLabel(g) + "?",
        "It stops serving the gateway — it gives up the address and stops answering DNS — and the other nodes carry on. Other gateways are not affected. Add it back from the same menu.",
        "Remove node", () => quick(() => toggleIn(g, "excluded_nodes", n.node_id, true)), "btn primary");
    }
    const memberItem = (n) => (curGroup() && n.node_id ? [["Remove from this gateway…", () => nodeMember(n)]] : []);
    // the nodes removed from a gateway, by name (an entry for a node that has left the cluster can still be cleared)
    const removedNodes = (g) => {
      const nodes = statusOf(g).nodes || [];
      return (g.excluded_nodes || []).map((id) => {
        const n = nodes.find((x) => x.node_id === id);
        return { id, gone: !!nodes.length && !n, label: n ? n.name + (n.self ? " (this node)" : "") : "A node that left the cluster (" + id.slice(0, 8) + ")" };
      });
    };
    // Add ▸ Node lists the nodes that were taken off the gateway and are still in the cluster.  An entry for a node that has left the
    // cluster is not a node that can be added: one item, "Forget nodes that left the cluster", clears them all from this gateway.
    const nodeSubs = (g) => {
      const l = removedNodes(g), live = l.filter((r) => !r.gone), gone = l.filter((r) => r.gone);
      if (!live.length && !gone.length) return ["Node", null, "Every node already serves this gateway"];
      return ["Node", null, "", [
        ...live.map((r) => [r.label, () => quick(() => toggleIn(g, "excluded_nodes", r.id, false))]),
        ...(gone.length ? [["Forget " + gone.length + " node" + (gone.length > 1 ? "s" : "") + " that left the cluster", () => quick(() => { g.excluded_nodes = (g.excluded_nodes || []).filter((id) => !gone.some((r) => r.id === id)); if (!g.excluded_nodes.length) delete g.excluded_nodes; })]] : [])]];
    };
    const addNodeSubs = (g) => [nodeSubs(g)];
    // The last node in service cannot be paused: the item is greyed out, with the reason as its tooltip.  A node that is not answering or
    // is paused is out of service.
    const lastNodeWhy = (n) => {
      const gs = groups(), all = gs.length ? statusOf(gs[0]).nodes || [] : [];
      if (!all.some((x) => x.addr !== n.addr && x.reachable && !x.node_paused)) return "The only node in service (the others are paused or not answering): pausing it would stop every gateway";
      // the last node serving a gateway: every other node is paused, not answering or not serving it
      const serving = (x) => x.reachable && !x.node_paused && (x.status === "ok" || x.status === "warn");
      for (const g of gs) {
        const ns = statusOf(g).nodes || [];
        if (ns.some((x) => x.addr === n.addr && serving(x)) && !ns.some((x) => x.addr !== n.addr && serving(x))) return "The only node serving gateway " + gwLabel(g) + ": pausing it would stop that gateway";
      }
      return "";
    };
    // Make controller is greyed on the node that already holds the role for every gateway it is a member of.  A member is
    // matched to a node by its address on the gateway's subnet (this node's own member is marked local).
    // the node whose picture a gateway shows when the signed-in node does not serve it: its own member is flagged via_local
    const viaAddr = (m) => m.via_addr || "";
    const isController = (n, all) => {  // all: holds the role for every gateway (else: for at least one)
      const ips = new Set((n.addrs || []).flatMap((i) => [...(i.v4 || []), ...(i.v6 || [])].map((x) => String(x).split("/")[0])));
      const withMembers = groups().map((g) => statusOf(g).members || []).filter((ms) => ms.length);
      const isIt = (m) => (m.via_local ? n.addr === viaAddr(m) : m.local ? n.self : ips.has(m.ip));
      const has = (ms) => ms.some((m) => m.agc && isIt(m));
      // all: for every gateway this node is a member of (one it is not on, another subnet, never gives it the role)
      const mine = withMembers.filter((ms) => ms.some(isIt));
      return all ? mine.length > 0 && mine.every(has) : withMembers.some(has);
    };
    // Which kind of controller a node is: "v6" when it is only the IPv6 controller of every gateway it controls and that
    // gateway's IPv4 controller is another node (so the drawing can tell the two apart), "" otherwise (the plain dot).
    const controllerKind = (n) => {
      const ips = new Set((n.addrs || []).flatMap((i) => [...(i.v4 || []), ...(i.v6 || [])].map((x) => String(x).split("/")[0])));
      const isIt = (m) => (m.via_local ? n.addr === viaAddr(m) : m.local ? n.self : ips.has(m.ip));
      let v6 = false;
      for (const g of groups()) {
        const ms = statusOf(g).members || [];
        const mine = ms.find((m) => m.agc && isIt(m));
        if (!mine) continue;
        const afs = (mine.agc_afs || "").split("+").filter(Boolean);
        const other4 = ms.find((m) => (m.agc_afs || "").split("+").includes("v4"));
        if (afs.length === 1 && afs[0] === "v6" && other4 && other4 !== mine) v6 = true; else return "";
      }
      return v6 ? "v6" : "";
    };
    const controllerWhy = (n) => (isController(n, true) ? "Already the controller" : "");
    // Make a node the cluster's primary (the Cluster page's Promote button, aimed at the node whose shape was clicked): no gateway is
    // touched, so no question is asked.
    async function makePrimary(n) {
      try { await nodeCall(n, "POST", "/api/cluster/promote", {}); } catch (e) { /* the star-dot-triangle marks show the result */ }
      draw(); refresh();
    }
    const nodeMenu = (n) => (e) => {
      const pause = [n.node_paused ? "Resume" : "Pause", () => pauseNode(n), "", null, n.node_paused ? "" : lastNodeWhy(n)];
      const rm = memberItem(n).map(([, f]) => ["Remove", f]);
      openMenu(e, n.self || n.reachable
        ? [["Statistics", () => (n.self ? selectTab("host") : openNode(n, "host"))], "-", ["Controller", () => makeController(n), "", null, controllerWhy(n)], ["Primary", () => makePrimary(n), "", null, n.role === "primary" ? "Already the primary" : ""], "-", ...(n.self ? [] : [["Open", () => openNode(n)]]), ["Rename", () => renameNode(n)], pause, ["Restart", () => powerNode(n, "restart")], "-", ["Shut down", () => powerNode(n, "shutdown")], ...rm]
        : [["Cluster page", () => selectTab("cluster")], ...rm]);
    };
    // right-click on a shape: select it, then show what can be done with it
    const rightClick = (kind, addr, di) => (e) => {
      cv.sel = { kind, addr, di }; refresh();
      const g = curGroup();
      openMenu(e, kind === "gw" ? gwItems(g) : kind === "srv" ? srvItems(g, addr) : kind === "any" ? anyItems(g, addr) : domItems(g, addr, di));
    };

    function nextGroupId() { const used = new Set(groups().map((g) => g.group_id)); for (let i = 1; i < 256; i++) if (!used.has(i)) return i; return 0; }

    // the gateway's own load-balancing values only show while "own values" is chosen
    function showLB(els) {
      const own = els.lbmode.value === LB_OWN;
      for (const k of ["lb_spread", "lb_band", "lb_down", "lb_fail", "lb_attempts", "lb_alpha"]) els[k].closest("label").style.display = own ? "" : "none";
    }
    function renameGateway(g) {
      form("Rename gateway", [{ k: "name", l: "Name (optional)", v: g.name || "", ph: "e.g. Office DNS" }], (v) => {
        if ((v.name || "").length > 40) return "The name can be at most 40 characters.";
        if (v.name.trim()) g.name = v.name.trim(); else delete g.name;
        return null;
      }, "Rename");
    }
    // Every new gateway starts with these public resolvers (remove any you don't want); keep in step with defaultTopologyServers in canvas.go.
    const DEFAULT_SERVERS = [["8.8.8.8", "dns.google"], ["1.1.1.1", "one.one.one.one"], ["9.9.9.9", "dns9.quad9.net"], ["4.2.2.2", "b.resolvers.level3.net"]];   // [address, name]
    const DEFAULT_DOMAINS = ["google.com", "amazon.com"];   // each default server is tested with these; keep in step with defaultTopologyDomains in canvas.go
    // a gateway's fallback servers, and for each tls:// or https:// one how its certificate is checked
    function fallbackForm(g) {
      const rt = rowTable(ROW_TABLES.fallback, fbRows(g.dns || cv.cfg.dns));
      const err = h("div", { "aria-live": "polite" });
      const dl = openDialog("Fallback servers", h("form", { onsubmit: (e) => {
        e.preventDefault();
        const rows = rt.get(), all = rows.flatMap((r) => r.addr.split(/[\s,;]+/).filter(Boolean));
        if (all.some((a) => !/^[A-Za-z0-9_.\-:\[\]\/]+$/.test(a))) { errorBox(err, "A fallback server needs to be an IP address or host name."); return; }
        if (new Set(all).size !== all.length) { errorBox(err, "A fallback server is listed twice."); return; }
        const named = rows.find((r) => r.cert === FB_CERT[1] && r.name && !(r.name.includes(".") && r.name.split(".").every((l) => /^[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?$/.test(l)) && !/^[0-9.]+$/.test(r.name)));
        if (named) { errorBox(err, "The certificate name must be a host name, such as dns.example.com."); return; }
        ensureDNS(g);
        const m = fbMerge(rows, g.dns);
        if (m.list.length) g.dns.fallback_servers = m.list; else delete g.dns.fallback_servers;
        if (m.tls) g.dns.server_tls = m.tls; else delete g.dns.server_tls;
        closeEditor(); commit();
      } },
      h("p", { class: "hint" }, "Used only while every server above is down. Right-click the table ▸ Add to add a row. Certificate: for tls:// and https:// servers, check it normally, against another host name, or not at all (the traffic is still encrypted, but the server is not authenticated)."),
      rt.el, err,
      h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, "OK"), h("button", { class: "btn", type: "button", onclick: closeEditor }, "Cancel"))));
      dl.classList.add("fbdlg");
    }
    function gatewayForm(g) {
      const base = g || groups()[0];
      form(g ? "Edit gateway" : "New gateway", [
        { k: "id", l: "Group number", v: String(g ? g.group_id : nextGroupId()), disabled: !!g },
        { k: "name", l: "Name", v: g ? (g.name || "") : "", ph: "optional, e.g. Core" },
        { k: "fqdn", l: "VIP FQDN", v: g ? (g.fqdn || "") : "", ph: "optional, vip.example.com" },
        { k: "afqdn", l: "Anycast FQDN", v: g ? (g.anycast_fqdn || "") : "", ph: "optional, any.example.com" },
        { k: "vip4", l: "IPv4 address / prefix", v: g ? g.vip4 : "", ph: "10.0.0.1/24" },
        { k: "vip6", l: "IPv6 address / prefix", v: g ? g.vip6 : "", ph: "optional, 2001:db8::1/64" },
        { k: "more4", l: "More IPv4 addresses", v: g ? (g.more_vip4 || []).join(", ") : "", ph: "optional, same subnet: 10.0.0.2, 10.0.0.3" },
        { k: "more6", l: "More IPv6 addresses", v: g ? (g.more_vip6 || []).join(", ") : "", ph: "optional, same subnet: 2001:db8::2" },
        { k: "iface", l: "Listening interface", v: g ? g.interface : (base ? base.interface : "eth0") },
        { k: "ecs", l: "DNS ECS", v: ecsOn(g) ? "on" : "off", options: ["off", "on"] },
        { k: "fb", l: "Fallback DNS servers (optional)", v: fallbackOf(g).join(", "), ph: "e.g. 1.1.1.1, 9.9.9.9" },
        { k: "lbmode", l: "Load balancing", v: lbNow(g).own ? LB_OWN : LB_FOLLOW, options: [LB_FOLLOW, LB_OWN], initOn: true, on: (els) => showLB(els) },
        { k: "lb_spread", l: "Spread queries over servers of similar speed", v: lbNow(g).lb.spread ? "on" : "off", options: ["on", "off"] },
        { k: "lb_band", l: "Spread band (% of fastest)", v: String(lbNow(g).lb.spread_band) },
        { k: "lb_down", l: "Down at (% of tests failing)", v: String(lbNow(g).lb.down_percent) },
        { k: "lb_fail", l: "Failures before down", v: String(lbNow(g).lb.fail_threshold) },
        { k: "lb_attempts", l: "Max servers tried", v: String(lbNow(g).lb.max_attempts) },
        { k: "lb_alpha", l: "Latency smoothing (0–1]", v: String(lbNow(g).lb.latency_alpha) },
      ], (v) => {
        let lbOwn = null;
        if (v.lbmode === LB_OWN) {
          lbOwn = { spread: v.lb_spread === "on", spread_band: Number(v.lb_band), down_percent: Number(v.lb_down), fail_threshold: Number(v.lb_fail), max_attempts: Number(v.lb_attempts), latency_alpha: Number(v.lb_alpha) };
          const intIn = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
          if (!intIn(lbOwn.spread_band, 1, 1000)) return "The spread band is a whole number from 1 to 1000.";
          if (!intIn(lbOwn.down_percent, 1, 100)) return "Down at is a whole number from 1 to 100.";
          if (!intIn(lbOwn.fail_threshold, 1, 1000000)) return "Failures before down is a whole number, at least 1.";
          if (!intIn(lbOwn.max_attempts, 1, 1000000)) return "Max servers tried is a whole number, at least 1.";
          if (!(lbOwn.latency_alpha > 0 && lbOwn.latency_alpha <= 1)) return "Latency smoothing is above 0 and at most 1.";
        }
        const fb = (v.fb || "").split(/[\s,;]+/).filter(Boolean);
        if (fb.some((a) => !/^[A-Za-z0-9_.\-:\[\]\/]+$/.test(a))) return "A fallback server needs to be an IP address or host name.";
        if (new Set(fb).size !== fb.length) return "A fallback server is listed twice.";
        const own = new Set(((g && g.dns && g.dns.servers) || []).map(shortAddr));
        const dup = fb.find((a) => own.has(shortAddr(normAddr(a))) || own.has(a));
        if (dup) return dup + " is already one of this gateway's servers.";
        if ((v.name || "").length > 40) return "The name can be at most 40 characters.";
        if ([v.fqdn, v.afqdn].some((n) => n && !/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/.test(n.trim()))) return "A name is a host name alone, e.g. vip.example.com.";
        if (!v.vip4 && !v.vip6) return "Give the gateway an IPv4 or IPv6 address, e.g. 10.0.0.1/24.";
        if (v.vip4 && !/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(v.vip4)) return "The IPv4 address needs a prefix length, e.g. 10.0.0.1/24.";
        if (v.vip6 && !(v.vip6.includes(":") && /^[0-9a-fA-F:.]+\/\d+$/.test(v.vip6))) return "The IPv6 address needs a prefix length, e.g. 2001:db8::1/64.";
        if (!v.iface) return "Choose the network interface the gateway runs on.";
        const more4 = (v.more4 || "").split(/[\s,;]+/).filter(Boolean), more6 = (v.more6 || "").split(/[\s,;]+/).filter(Boolean);
        if (more4.some((a) => !/^\d+\.\d+\.\d+\.\d+$/.test(a))) return "More IPv4 addresses are plain addresses without a prefix, e.g. 10.0.0.2, 10.0.0.3.";
        if (more6.some((a) => !a.includes(":") || !/^[0-9a-fA-F:.]+$/.test(a))) return "More IPv6 addresses are plain addresses without a prefix, e.g. 2001:db8::2.";
        if ((more4.length && !v.vip4) || (more6.length && !v.vip6)) return "Further addresses need the gateway's own address of the same kind first.";
        const taken = groups().find((x) => x !== g && [x.vip4, x.vip6, ...(x.more_vip4 || []), ...(x.more_vip6 || [])].some((a) => a && [...more4, ...more6].includes(a.split("/")[0])));
        if (taken) return "Gateway " + gwLabel(taken) + " already uses one of those addresses.";
        const clash = groups().find((x) => x !== g && [x.vip4, x.vip6].some((a) => a && [v.vip4, v.vip6].some((b) => b && a.split("/")[0] === b.split("/")[0])));
        if (clash) return "Gateway " + gwLabel(clash) + " already uses that address.";
        if (g) {
          g.vip4 = v.vip4; g.vip6 = v.vip6; g.interface = v.iface;
          if (more4.length) g.more_vip4 = more4; else delete g.more_vip4;
          if (more6.length) g.more_vip6 = more6; else delete g.more_vip6;
          if (v.name.trim()) g.name = v.name.trim(); else delete g.name;
          if ((v.fqdn || "").trim()) g.fqdn = v.fqdn.trim().toLowerCase(); else delete g.fqdn;
          if ((v.afqdn || "").trim()) g.anycast_fqdn = v.afqdn.trim().toLowerCase(); else delete g.anycast_fqdn;
          if ((v.ecs === "on") !== ecsOn(g)) { ensureDNS(g); g.dns.ecs = v.ecs === "on"; }
          if (fb.join(",") !== fallbackOf(g).join(",")) { ensureDNS(g); if (fb.length) g.dns.fallback_servers = fb; else delete g.dns.fallback_servers; }
          if (lbOwn) { ensureDNS(g); g.dns.lb = lbOwn; }
          else if (g.dns) { delete g.dns.lb; Object.assign(g.dns, LB_DEFAULTS); }   // back to following Settings
          return null;
        }
        const id = Number(v.id);
        if (!(id >= 1 && id <= 255) || groups().some((x) => x.group_id === id)) return "Pick an unused group number between 1 and 255.";
        groups().push({ ...(v.name.trim() ? { name: v.name.trim() } : {}), ...((v.fqdn || "").trim() ? { fqdn: v.fqdn.trim().toLowerCase() } : {}), ...((v.afqdn || "").trim() ? { anycast_fqdn: v.afqdn.trim().toLowerCase() } : {}), group_id: id, interface: v.iface, vip4: v.vip4, vip6: v.vip6, ...(more4.length ? { more_vip4: more4 } : {}), ...(more6.length ? { more_vip6: more6 } : {}), real_macs: true, dns: { servers: DEFAULT_SERVERS.map(([a]) => a + ":53"), server_queries: Object.fromEntries(DEFAULT_SERVERS.map(([a]) => [a + ":53", DEFAULT_DOMAINS.map((name) => ({ name, type: "A" }))])), server_names: Object.fromEntries(DEFAULT_SERVERS.map(([a, n]) => [a + ":53", n])), ecs: v.ecs === "on", ...(fb.length ? { fallback_servers: fb } : {}), ...(lbOwn ? { lb: lbOwn } : {}) } });
        setGid(id); cv.sel = { kind: "gw" };
        return null;
      }, g ? "Save" : "Add gateway");
    }

    const fallbackOf = (g) => ((g ? (g.dns || cv.cfg.dns || {}) : {}).fallback_servers || []);
    const ecsOn = (g) => !!(g ? (g.dns || cv.cfg.dns || {}).ecs : (cv.cfg.dns || {}).ecs); // a new gateway starts from the shared setting

    // The load-balancing settings a gateway's own pool starts from, so that it follows Settings until it is given its own
    // (the daemon treats a pool at other values as the gateway's own).
    const LB_DEFAULTS = { spread: true, spread_band: 20, down_percent: 100, fail_threshold: 2, max_attempts: 3, latency_alpha: 0.3 };
    const LB_FOLLOW = "follow Settings", LB_OWN = "own values";
    const lbShared = () => { const d = cv.cfg.dns || {}; return { spread: d.spread !== false, spread_band: d.spread_band, down_percent: d.down_percent, fail_threshold: d.fail_threshold, max_attempts: d.max_attempts, latency_alpha: d.latency_alpha }; };
    const lbText = (l) => "spread " + (l.spread ? "on" : "off") + ", band " + l.spread_band + "%, down at " + l.down_percent + "%, " + l.fail_threshold + " failures, " + l.max_attempts + " servers tried, smoothing " + l.latency_alpha;
    // what a gateway runs with now (the daemon works it out: cv.view) and whether that is its own
    const lbNow = (g) => {
      const v = g && (cv.view || []).find((x) => x.group_id === g.group_id);
      return v && v.lb ? { lb: v.lb, own: !!v.lb_own } : { lb: lbShared(), own: false };
    };

    function ensureDNS(g) {
      if (!g.dns) {
        const d = cv.cfg.dns || {};
        g.dns = JSON.parse(JSON.stringify(d));
        delete g.dns.lb;
        Object.assign(g.dns, LB_DEFAULTS);
        g.dns.server_queries = g.dns.server_queries || {};
      }
      g.dns.server_queries = g.dns.server_queries || {};
    }

    // Fill in one of the address and the name and the other follows: an address is looked up in reverse (PTR) for its
    // name, a name for its address (both asked of the node being configured).  Only a field that is empty, or still
    // holds what a lookup put there, is ever filled; once you type your own name or address it is left alone.
    const IPISH = /^(\[[0-9A-Fa-f:.]+\](:\d+)?|[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*|\d{1,3}(\.\d{1,3}){3}(:\d+)?)$/;
    function lookupHooks() {
      const auto = { addr: "", label: "" };
      const ask = async (q) => (await api("GET", "/api/dnslookup?lookup=" + encodeURIComponent(q))).data;
      const canFill = (el, k) => !el.value.trim() || el.value.trim() === auto[k];
      const hooks = {
        auto,
        addr: async (els, note) => {
          const q = els.addr.value.trim();
          if (!q) { note("label", ""); if (els.label.value.trim()) await hooks.label(els, note); return; }   // the address was erased: a name that is there gives it back
          if (!IPISH.test(q) || !canFill(els.label, "label")) { note("label", ""); return; }
          note("label", "Looking up…");
          try {
            const r = await ask(q);
            if (els.addr.value.trim() !== q || !canFill(els.label, "label")) return;
            if (r.found) { els.label.value = r.name; auto.label = r.name; note("label", "Found by reverse lookup."); }
            else {
              if (els.label.value.trim() === auto.label) { els.label.value = ""; auto.label = ""; }   // the old fill belongs to the old address
              note("label", r.error);
            }
          } catch (e) { note("label", "Lookup failed: " + (e.message || e)); }
        },
        label: async (els, note) => {
          const n = els.label.value.trim();
          if (n === auto.label) return;                       // our own fill, not something typed
          if (!n) { note("addr", ""); if (els.addr.value.trim()) await hooks.addr(els, note); return; }   // the name was erased: the address that is there gives it back
          if (!/^[A-Za-z0-9_\-]+(\.[A-Za-z0-9_\-]+)*$/.test(n) || IPISH.test(n) || !canFill(els.addr, "addr")) { note("addr", ""); return; }
          note("addr", "Looking up…");
          try {
            const r = await ask(n);
            if (els.label.value.trim() !== n || !canFill(els.addr, "addr")) return;
            if (r.found) { els.addr.value = r.addr; auto.addr = r.addr; note("addr", "Found."); }
            else note("addr", r.error);
          } catch (e) { note("addr", "Lookup failed: " + (e.message || e)); }
        },
      };
      return hooks;
    }
    function serverForm(g, edit, pre) {   // pre: a server pasted on a gateway that has its address already (forward, queries): all but the address is filled in
      const lk = lookupHooks();
      const c0 = edit ? srvCert(g, edit) : pre && pre.cert ? pre.cert : {};
      // the certificate fields show for a tls:// or https:// address only, and the name only when it is the choice
      const certVis = (els) => {
        const tls = isTLSAddr(els.addr.value);
        els.cert.parentElement.style.display = tls ? "" : "none";
        els.certname.parentElement.style.display = tls ? "" : "none";
        els.certname.parentElement.style.visibility = els.cert.value === CERT_CHOICES[1] ? "" : "hidden";
      };
      const f0 = edit ? srvForward(g, edit) : pre ? pre.forward : srvForward(g, "");
      const q0 = pre && pre.queries[0] ? pre.queries[0] : { name: "", type: "A" };
      form(edit ? "Edit DNS server" : pre ? "Paste server" : "Add DNS server", [
        { k: "addr", l: "IP address or host name", v: edit ? shortAddr(edit) : "", ph: "8.8.8.8, tls://host, https://host/path", hint: pre ? "Already on this gateway: use another address." : "", on: (els, note) => { certVis(els); return lk.addr(els, note); } },
        { k: "label", l: "Name (optional)", v: edit ? srvName(g, edit) : "", ph: "e.g. dns-a", on: lk.label },
        { k: "ftype", l: "Server type", v: fwdTypeOf(f0), options: FWD_TYPES, initOn: true, on: (els) => { const pub = els.ftype.value === FWD_TYPES[0]; els.flists.setDisabled(pub); els.flists.parentElement.style.visibility = pub ? "hidden" : ""; } },
        { k: "flists", l: "Zone lists", v: (f0 || {}).lists || [], checks: forwardListNames(), none: "No zone lists yet." },
        // tls:// and https:// only: how the server's certificate is checked (hidden for a plain server)
        { k: "cert", l: "Certificate", v: c0.insecure ? CERT_CHOICES[2] : c0.name ? CERT_CHOICES[1] : CERT_CHOICES[0], options: CERT_CHOICES, initOn: true, on: certVis },
        { k: "certname", l: "Certificate host name", v: c0.name || "", ph: "e.g. protective.joindns4.eu" },
        ...(edit ? [] : [
          { k: "name", l: "Domain to ask it about", v: q0.name, ph: "google.com", hint: pre && pre.queries.length > 1 ? (pre.queries.length - 1) + " more copied." : "" },
          { k: "type", l: "Record type", v: q0.type, options: QTYPES }]),
      ], (v) => {
        if (!v.addr) return "Enter an IP address or host name.";
        if (!edit && badDomain(v.name)) return badDomain(v.name);
        if (!/^(tls:\/\/[A-Za-z0-9_.\-:\[\]]+|https:\/\/[A-Za-z0-9_.\-:\[\]]+(\/[^\s]*)?|[A-Za-z0-9_.\-:\[\]]+)$/i.test(v.addr.trim())) return "Not a valid address.";
        const flists = (v.flists || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
        const haveLists = forwardListNames();
        if (v.ftype !== FWD_TYPES[0] && !flists.length) return "Pick at least one zone list, or choose Public resolver.";
        if (v.ftype === FWD_TYPES[0] && flists.length) return "A public resolver has no zone lists.";
        const missing = flists.filter((l) => !haveLists.includes(l));
        if (missing.length) return "There is no zone list called " + missing.join(", ") + ".";
        const certName = (v.certname || "").trim().toLowerCase().replace(/\.$/, "");
        const certChoice = isTLSAddr(v.addr) ? v.cert : CERT_CHOICES[0];
        if (certChoice === CERT_CHOICES[1] && !(certName.includes(".") && certName.split(".").every((l) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l)) && !/^[0-9.]+$/.test(certName)))
          return "Give the certificate host name.";
        const nm = (v.label || "").trim();
        const full = nm.toLowerCase();
        const ip = (/^\[([0-9a-f:.]+)\](:\d+)?$/i.exec(v.addr) || /^(\d+\.\d+\.\d+\.\d+)(:\d+)?$/.exec(v.addr) || /^([0-9a-f:]*:[0-9a-f:]*)$/i.exec(v.addr) || [])[1] || "";
        if ([...nm].length > 253) return "The name can be at most 253 characters.";
        if (/[\u0000-\u001f\u007f]/.test(nm)) return "The name must not contain control characters.";
        ensureDNS(g);
        const a = normAddr(v.addr);
        if (g.dns.servers.includes(a) && a !== edit) return "That server is already on this gateway.";
        if (edit) {
          const i = g.dns.servers.indexOf(edit);
          g.dns.servers[i] = a;
          if (a !== edit) {
            if (g.dns.server_names) delete g.dns.server_names[edit];
            if (g.dns.server_forward) delete g.dns.server_forward[edit];
            if (g.dns.server_tls) delete g.dns.server_tls[edit];
            g.dns.server_queries[a] = ownQueries(g, edit); delete g.dns.server_queries[edit];
            if ((g.dns.paused_servers || []).includes(edit)) g.dns.paused_servers = g.dns.paused_servers.map((x) => (x === edit ? a : x));
          }
          cv.sel = { kind: "srv", addr: a };
        } else {
          g.dns.servers.push(a);
          g.dns.server_queries[a] = [{ name: v.name, type: v.type }, ...(pre ? pre.queries.slice(1).map((q) => ({ ...q })) : [])];
          cv.sel = { kind: "srv", addr: a };
        }
        const cert = certChoice === CERT_CHOICES[2] ? { insecure: true } : certChoice === CERT_CHOICES[1] ? { name: certName } : null;
        if (cert) { g.dns.server_tls = g.dns.server_tls || {}; g.dns.server_tls[a] = cert; }
        else if (g.dns.server_tls) { delete g.dns.server_tls[a]; if (!Object.keys(g.dns.server_tls).length) delete g.dns.server_tls; }
        if (flists.length) { g.dns.server_forward = g.dns.server_forward || {}; g.dns.server_forward[a] = { lists: flists, ...(v.ftype === FWD_TYPES[1] ? { zones_only: true } : {}) }; }
        else if (g.dns.server_forward) { delete g.dns.server_forward[a]; if (!Object.keys(g.dns.server_forward).length) delete g.dns.server_forward; }
        const oldNm = edit ? srvName(g, edit) : "";
        if (nm) { g.dns.server_names = g.dns.server_names || {}; g.dns.server_names[a] = nm; }
        else if (g.dns.server_names) { delete g.dns.server_names[a]; if (!Object.keys(g.dns.server_names).length) delete g.dns.server_names; }
        const isFull = (s) => s.includes(".") && s.split(".").every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) && s.length <= 253;
        if (!edit || !ip || !isFull(full) || full === oldNm.toLowerCase() || nm === lk.auto.label) return null;   // a short name is only a label; a name already there, or one the reverse lookup filled in, is not registered again
        const old = isFull(oldNm.toLowerCase()) && oldNm.toLowerCase() !== full ? oldNm.toLowerCase() : "";
        return (async () => {
          try {
            const r = (await api("POST", "/api/regname", { client: ip, name: full, old })).data || {};
            return r.ok ? null : "Saved, but DNS: " + ((r.lines || []).join("; ") || r.error || "failed");
          } catch (e2) { return e2.message === "unauthenticated" ? null : "Saved, but DNS: " + e2.message; }
        })();
      }, edit ? "Save" : "Add server");
    }

    function anycastForm(g, edit) {
      form(edit ? "Edit anycast address" : "Add anycast address", [
        { k: "addr", l: "Anycast address", v: edit || "", ph: "203.0.113.53 or 2001:db8:53::1",
          hint: "Any subnet. Held on every node." },
      ], (v) => {
        const a = (v.addr || "").trim().replace(/\/(32|128)$/, "").toLowerCase();
        if (!a) return "Enter an IPv4 or IPv6 address.";
        if (!/^[0-9a-f:.]+$/.test(a) || !(a.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(a))) return "That has to be a plain IPv4 or IPv6 address, without a subnet.";
        if (/^(127\.|0\.|22\d\.|23\d\.)/.test(a) || /^(::1?|fe80:|ff)/.test(a)) return "Loopback, link-local and multicast addresses cannot be used.";
        // the same anycast address on several gateways is how an anycast service is run; only this gateway's own list and every gateway's shared address are refused
        const own = (g.extra_vips || []).includes(a) && !(a === edit) ? g : null;
        const shared = groups().find((x) => [x.vip4, x.vip6, ...(x.more_vip4 || []), ...(x.more_vip6 || [])].some((z) => z && z.split("/")[0].toLowerCase() === a));
        if (own || shared) return "Gateway " + gwLabel(own || shared) + " already uses that address.";
        g.extra_vips = g.extra_vips || [];
        if (edit) g.extra_vips[g.extra_vips.indexOf(edit)] = a; else g.extra_vips.push(a);
        cv.sel = { kind: "any", addr: a };
        return null;
      }, edit ? "Save" : "Add address");
    }

    function domainForm(g, addr, di) {
      const q = di == null ? null : effQueries(g, addr)[di];
      form(q ? "Edit domain" : "Add domain to " + shortAddr(addr), [
        { k: "name", l: "Domain to ask about", v: q ? q.name : "", ph: "google.com", hint: "Must answer to be healthy." },
        { k: "type", l: "Record type", v: q ? q.type : "A", options: QTYPES },
      ], (v) => {
        if (badDomain(v.name)) return badDomain(v.name);
        const list = ownQueries(g, addr);
        if (list.some((x, i) => x.name.toLowerCase() === v.name.toLowerCase() && x.type === v.type && i !== di)) return "That domain is already tested on this server.";
        if (q) { list[di] = { name: v.name, type: v.type }; } else { list.push({ name: v.name, type: v.type }); cv.sel = { kind: "dom", addr, di: list.length - 1 }; }
        return null;
      }, q ? "Save" : "Add domain");
    }

    function delSel() {
      const g = curGroup(), s = cv.sel;
      if (!g || !s) return;
      const finish = () => { cv.sel = null; closeEditor(); commit(); };
      if (s.kind === "gw") {
        const servers = (g.dns && g.dns.servers) || [];
        const doms = servers.reduce((n, a) => n + effQueries(g, a).length, 0);
        confirmDialog("Delete gateway " + gwLabel(g) + "?",
          "This removes its shared address" + (servers.length ? ", its " + servers.length + " DNS server(s) and their " + doms + " domain test(s)" : "") +
          " from the configuration. You can restore it later from History.", "Delete gateway", () => {
            cv.cfg.groups = groups().filter((x) => x !== g);
            setGid(cv.cfg.groups.length ? cv.cfg.groups[0].group_id : null);
            finish();
          });
      } else if (s.kind === "srv") {
        const n = effQueries(g, s.addr).length;
        const del = () => {
          g.dns.servers = g.dns.servers.filter((a) => a !== s.addr);
          if (g.dns.server_queries) delete g.dns.server_queries[s.addr];
          if (g.dns.server_names) { delete g.dns.server_names[s.addr]; if (!Object.keys(g.dns.server_names).length) delete g.dns.server_names; }
          if (g.dns.server_forward) { delete g.dns.server_forward[s.addr]; if (!Object.keys(g.dns.server_forward).length) delete g.dns.server_forward; }
          if (g.dns.paused_servers) g.dns.paused_servers = g.dns.paused_servers.filter((a) => a !== s.addr);
          finish();
        };
        if (n) confirmDialog("Delete DNS server " + srvTitle(g, s.addr) + "?", "Its " + n + " domain test(s) are deleted with it.", "Delete server", del);
        else del();
      } else if (s.kind === "any") {
        g.extra_vips = (g.extra_vips || []).filter((a) => a !== s.addr);
        if (!g.extra_vips.length) delete g.extra_vips;
        finish();
      } else if (s.kind === "dom") {
        if (ownQueries(g, s.addr).length <= 1) {
          openDialog("A server needs a domain", h("p", {}, "A DNS server is checked by asking it about a domain, so " + shortAddr(s.addr) +
            " must keep at least one. Add another domain first, edit this one, or delete the server."),
            h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "button", onclick: closeEditor }, "OK")));
          return;
        }
        ownQueries(g, s.addr).splice(s.di, 1);
        finish();
      }
    }

    // ── saving ───────────────────────────────────────────────────────────
    // Every change is saved as soon as it is made.  If the daemon refuses it, the
    // picture goes back to what is saved and the reason is shown.
    function setGid(id) { cv.gid = id; state.topo.gid = id; }
    const fresh = (cfg) => {
      cv.orig = JSON.parse(JSON.stringify(cfg));
      if (pending === 0) { cv.cfg = cfg; cv.sel = cv.sel && curGroup() ? cv.sel : null; }
      if (!groups().some((g) => g.group_id === cv.gid)) setGid(groups().length ? groups()[0].group_id : null);
    };
    async function save() {
      const sent = JSON.stringify(groups().map((g) => g.group_id));
      try {
        const r = await api("PUT", "/api/config", { config: cv.cfg, note: "Topology" });
        pending--; fresh(r.config);
      } catch (ex) {
        pending--;
        if (ex.message === "unauthenticated") return;
        if (ex.status) { // refused: show what is really saved, and say why (the form that made the change has closed by now)
          if (pending === 0) { cv.cfg = JSON.parse(JSON.stringify(cv.orig)); cv.sel = null; if (!curGroup()) setGid(groups().length ? groups()[0].group_id : null); }
          openDialog("Not saved", h("p", {}, "The change was refused and has been undone: " + ex.message),
            h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "button", onclick: closeEditor }, "OK")));
        } else {
          // The connection dropped (a gateway change can briefly reset the network).
          // Look at what the node actually has before reporting a failure.
          try {
            const r = await api("GET", "/api/config");
            if (JSON.stringify(r.config.groups.map((g) => g.group_id)) === sent) { fresh(r.config); }
          } catch (_) { /* the next refresh shows what is saved */ }
        }
      }
      refresh();
      refreshTopoNav();
      poll().catch(() => {});
    }
    let queue = Promise.resolve();
    function commit() { refresh(); pending++; queue = queue.then(save); }

    function refresh() { draw(); if (legendEl) legendEl.classList.toggle("hidden", !groups().length); }

    async function load() {
      const r = await api("GET", "/api/config");
      cv.cfg = r.config; cv.orig = JSON.parse(JSON.stringify(r.config));
      cv.loaded = true;
      cv.gid = state.topo.gid;
      if (!groups().some((g) => g.group_id === cv.gid)) setGid(groups().length ? groups()[0].group_id : null);
    }

    async function poll() {
      if (!cv.loaded) return;
      try {
        const r = await api("GET", "/api/canvas");
        cv.view = r.data || [];
      } catch (ex) { if (ex.message === "unauthenticated") throw ex; }
      // Redrawing replaces every shape, and the browser's tooltip (the shape's <title>) only appears after the
      // pointer has rested on the same element for about a second: a redraw every poll while the pointer is on a
      // shape kept resetting it.  So leave the drawing alone while a shape is hovered and catch up when the
      // pointer leaves (the next poll, or the mouseout below, whichever comes first) — but never keep a stale
      // picture for more than 10 s, so colours stay true for a pointer left resting on the canvas.
      if (cv.drag) return;   // a shape is being dragged: leave the drawing alone
      if (svgHost && svgHost.querySelector(".shape:hover")) {
        if (!cv.stale) cv.stale = Date.now();
        if (Date.now() - cv.stale < 10000) return;
      }
      draw();
    }

    return {
      mount(main) {
        svgHost = h("div", { class: "cv-card",
          onmouseout: (e) => { if (cv.stale && !cv.drag && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest(".shape"))) draw(); },
          // right-click on empty canvas: no menu (the shapes and tabs have their own); it only clears the selection
          oncontextmenu: (e) => { e.preventDefault(); cv.sel = null; refresh(); } });
        const legend = legendEl = h("div", { class: "cv-legend muted small" },
          h("span", { class: "dot st-ok" }), "working ", h("span", { class: "dot st-warn" }), "degraded ", h("span", { class: "dot st-bad" }), "down ", h("span", { class: "dot st-idle" }), "not yet known ", h("span", { class: "dot st-paused" }), "paused ", h("span", { class: "dot line-spread" }), "active");
        main.append(svgHost, legend);
        cv.loaded = false;
        load().then(() => {
          cv.loaded = true; refresh(); poll().catch(() => {});
          if (state.topo.action === "new") { state.topo.action = null; gatewayForm(null); }
          else if (state.topo.action === "rename") { state.topo.action = null; const g = curGroup(); if (g) renameGateway(g); }
          else if (state.topo.action === "delete") { state.topo.action = null; if (curGroup()) { cv.sel = { kind: "gw" }; delSel(); } }
        })
          .catch((ex) => { });
      },
      poll,
    };
  })();

  // Gateways  (CLI: --show-gateways, --show-neighbors)
  // Virtual MACs (Monitor ▸ Gateways ▸ Test): asks this node to check that replies addressed to a virtual MAC reach it, and shows what
  // it found.  Nothing changes unless the person presses "Use real MAC addresses", which is offered only when the test says they are not delivered.
  const vmacWords = { delivered: "delivered", "not-delivered": "NOT delivered", inconclusive: "inconclusive" };
  const vmacLine = (r) => "Virtual MACs: " + (vmacWords[r.verdict] || r.verdict) + " — " + r.detail;
  function vmacTestPopup(gid, label) {
    const out = h("div", { class: "vmac-out", "aria-live": "polite" }, h("p", {}, "Testing… this takes a few seconds."));
    const useReal = h("button", { class: "btn primary", type: "button", hidden: true, onclick: async () => {
      useReal.disabled = true;
      try {
        const r = await api("GET", "/api/config");
        const g = (r.config.groups || []).find((x) => x.group_id === gid);
        if (!g) throw new Error("the gateway is not in the saved configuration");
        g.real_macs = true;
        await api("PUT", "/api/config", { config: r.config, note: "Use real MAC addresses" });
        useReal.textContent = "Real MAC addresses are on";
      } catch (e) { if (e.message !== "unauthenticated") { useReal.disabled = false; useReal.textContent = "Could not save: " + e.message; } }
    } }, "Use real MAC addresses");
    const d = h("dialog", { class: "cv-dialog nt-dialog", "aria-label": "Virtual MACs: " + label });
    const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
    d.addEventListener("close", () => d.remove());
    d.append(h("h2", {}, "Virtual MACs: " + label), out,
      h("div", { class: "toolbar vmac-bar" }, useReal, h("button", { class: "btn", type: "button", onclick: close }, "Close")));
    root.append(d);
    d.showModal();
    (async () => {
      try {
        const r = await api("POST", "/api/vmactest", { group: gid });
        const x = (r.data || [])[0];
        if (!x) throw new Error("no result");
        // real MAC addresses on: just say so (the daemon's words, capitalised); otherwise the verdict, then a line per address family
        const lines = x.verdict === "off" ? [x.detail.charAt(0).toUpperCase() + x.detail.slice(1)] : [vmacLine(x), ...(x.families || []).map((f) => f.af + ": " + f.detail)];
        clear(out).append(...lines.map((t) => h("p", {}, t)));
        useReal.hidden = x.verdict !== "not-delivered";
      } catch (e) { if (e.message !== "unauthenticated") clear(out).append(h("p", {}, "The test could not run: " + e.message)); }
    })();
  }

  VIEWS.gateways = (() => {
    let body;
    return {
      mount(main) {
        body = h("div", {});
        main.append(body, h("p", { class: "hint" }, "★ marks this node"));
      },
      async poll() {
        const r = await api("GET", "/api/gateways");
        const out = h("div", {});   // built aside, then patched into the page (see morph)
        if (!r.data.length) {
          out.append(h("div", { class: "card" }, h("div", { class: "empty" }, "No gateway groups running.")));
          morph(body, out);
          return;
        }
        for (const g of r.data) {
          const rows = g.members.map((m) => h("tr", { class: m.local ? "local" : "" },
            h("td", { class: "nname", title: m.name || null }, m.name || "–", m.local ? " ★" : ""),
            h("td", { class: "mono" }, m.ip),
            h("td", { class: "num" }, m.priority),
            h("td", { class: "num" }, m.slot || "–"),
            h("td", { class: "num" }, m.weight),
            h("td", {}, pill(m.role, m.role === "AGC" ? "ok" : m.role === "AFN" ? "info" : "")),
            h("td", {}, pill(m.state.toUpperCase(), m.state === "expired" ? "bad" : m.state === "active" || m.state === "forward" ? "ok" : "warn"),
              m.preempt ? " " : null, m.preempt ? pill("preempt") : null),
            h("td", { class: "num", title: "average gap between this node's hellos / the largest gap in the last 30 to 60 seconds, counting a silence in progress" }, m.local || !m.hello_avg_ms ? "–" : m.hello_avg_ms + " / " + m.hello_max_ms),
            h("td", { class: "mono" }, m.vmac || "–"),
            h("td", {}, pill(m.dns_listening ? "answering" : "not answering", m.dns_listening ? "ok" : "warn"))));
          out.append(h("div", { class: "card" },
            h("header", { class: "bar" }, h("h2", {}, g.name ? g.name + " · Group " + g.group_id : "Group " + g.group_id),
              h("span", { class: "muted gw-vip" }, "VIP ", h("span", { class: "mono" }, g.vip)),
              g.agc ? h("span", { class: "muted" }, "AGC ", h("span", { class: "mono" }, g.agc)) : null,
              h("span", { class: "grow" }),
              g.members.some((m) => m.local && m.real_macs) ? null
                : h("button", { class: "btn hdr", type: "button", title: "Check that replies addressed to this gateway's virtual MAC reach this node", onclick: () => vmacTestPopup(g.group_id, g.name || "Group " + g.group_id) }, "Test")),
            h("div", { class: "scroll" }, h("table", { class: "tight" },
              h("thead", {}, h("tr", {}, ["Node name", "Node IP", "Pri", "Slot", "Weight", "Role", "State", "Hello avg / max (ms)", "vMAC", "DNS"].map((t, i) => h("th", { class: [2, 3, 4, 7].includes(i) ? "num" : "" }, t)))),
              h("tbody", {}, rows)))));
        }
        morph(body, out);
      },
    };
  })();

  // Nodes  (CLI: --cluster-status): the cluster's members (the gateway protocol's neighbours are on Gateways)
  VIEWS.nodes = (() => {
    let body;
    return {
      mount(main) { body = h("div", {}); main.append(body, h("p", { class: "hint" }, "★ marks this node")); },
      async poll() {
        const c = await api("GET", "/api/cluster").catch(() => null);
        const out = h("div", {});
        if (c && c.data) {
          const v = c.data;
          out.append(h("div", { class: "card" },
            h("header", {}, h("h2", {}, tc("Cluster members")),
              v.conflict ? pill("conflict", "bad") : null),
            membersTable(v, null, true)));
        }
        morph(body, out);
      },
    };
  })();

  // DNS  (CLI: --show-dns)
  VIEWS.dns = (() => {
    let body;
    const stat = (k, v, small, tip) => h("div", { class: "stat", title: tip || null }, h("div", { class: "k" }, k), h("div", { class: "v" + (small ? " small" : "") }, v));
    const size = (v) => { let f = Number(v) || 0; for (const u of ["B", "KiB", "MiB", "GiB", "TiB"]) { if (f < 1024 || u === "TiB") return (u === "B" ? f : f.toFixed(1)) + " " + u; f /= 1024; } return ""; };
    return {
      mount(main) { body = h("div", {}); main.append(body); },
      async poll() {
        const r = await api("GET", "/api/dns");
        const out = h("div", {});
        if (!r.ok) { out.append(h("div", { class: "notice bad", role: "alert" }, r.error)); morph(body, out); return; }
        const d = r.data;
        const pools = d.pools && d.pools.length ? d.pools : [{ key: 0, groups: [], servers: d.servers, down_percent: d.down_percent, probes: d.probes }];
        const kept = pools.filter((p) => p.cache && p.cache.on);   // the answer caches of this node, all gateways together
        const cacheBytes = kept.reduce((a, p) => a + p.cache.bytes, 0), cacheEntries = kept.reduce((a, p) => a + p.cache.entries, 0);
        out.append(h("div", { class: "stats" }, stat("Queries", d.queries), stat("Answered", d.answered), stat("SERVFAIL", d.servfail),
          (() => {
            const tile = stat("Cache", kept.length ? size(cacheBytes) : "off", false, kept.length ? Number(cacheEntries).toLocaleString() + " answers kept" : null);
            if (!kept.length) return tile;
            const b = h("button", { type: "button", class: "btn small", title: "Empty the answer cache of every node",
              onclick: async () => {
                b.disabled = true;
                const c = (await api("POST", "/api/cache/clear", {})).data || {};
                b.textContent = c.cleared === undefined ? "Failed" : "Cleared";
                setTimeout(() => { b.disabled = false; b.textContent = "Clear"; }, 2000);
              } }, "Clear");
            tile.firstChild.append(b);
            tile.firstChild.classList.add("kb");
            return tile;
          })()));
        // "group 1 192.168.0.5:53" -> where each gateway answers, shown on its own card
        const addrsOf = {};
        for (const l of d.listeners || []) { const m = /^group (\d+) (.+)$/.exec(l); if (m) (addrsOf[m[1]] = addrsOf[m[1]] || []).push(m[2]); }
        const fills = [];
        for (const p of pools) {
          const maxE = Math.max(1, ...p.servers.filter((s) => s.healthy).map((s) => s.ewma_ms));
          out.append(h("div", { class: "card" },
            h("header", {}, h("h2", {}, p.key ? "Gateway " + p.key + (p.name ? " · " + p.name : "") : "Shared Pool" + (p.groups.length ? " (Group " + p.groups.join(", ") + ")" : "")),
              p.using_fallback ? pill("every server is down: using the fallback servers", "warn") : null,
              p.client_rate ? pill("limit " + p.client_rate + "/s per client" + (p.limited ? " · " + p.limited.toLocaleString() + " turned away" : ""), p.limited ? "warn" : "info") : null,
              p.allowed_clients ? pill("allowed clients · " + p.allowed_clients + " network" + (p.allowed_clients === 1 ? "" : "s") + (p.denied ? " · " + p.denied.toLocaleString() + " refused" : ""), p.denied ? "warn" : "info") : null,
              (p.groups.length ? p.groups : [p.key]).some((g) => (addrsOf[g] || []).length) ? null : pill("not answering on this node", "warn")),
            (() => {
              const c = p.cache, n0 = (n) => Number(n || 0).toLocaleString(), fl = p.fastlane;
              const t = c && c.on ? c.hits + c.misses : 0;
              return h("div", { class: "stats gwstats" },
                stat("Cache hits", c && c.on ? (t ? (100 * c.hits / t).toFixed(0) + "%" : "empty") : "off", false,
                  c && c.on ? "Answers kept: " + n0(c.entries) + " of " + n0(c.max) + ". Not cacheable (never kept): " + n0(c.bypassed) + ". Pushed out when full: " + n0(c.evicted) + ". Kept at most " + n0(c.max_ttl) + " s. Answered with a remembered failure: " + n0(c.fail_hits) + "." : null),
                stat("Fast Lane narrowed", fl && fl.on ? n0(fl.narrowed) : "off", false,
                  fl && fl.on ? "Answers with several addresses of one family are cut down to the fastest one. " + n0(fl.addresses) + " addresses measured, " + n0(fl.probes) + " measurements, " + n0(fl.probe_failed) + " without an answer. A client keeps such an answer at most " + fl.ttl + " s." : null),
                stat("Client subnet sent", p.ecs ? n0(p.ecs_sent) : "off", false, p.ecs ? null : "Servers see this node's address"),
                stat("DoT / DoH", p.dot_port || p.doh_port ? (p.dot_port || "–") + " / " + (p.doh_port || "–") : "off", false, "Ports of the encrypted listeners"));
            })(),
            h("div", { class: "scroll" }, h("table", { class: "dns" },
              h("thead", {}, h("tr", {}, ["Rank", "Server name", "Server IP", "State", "Average (ms)", "Last (ms)", "OK", "Fail", "Served"].map((t, i) => h("th", { class: i >= 4 && i <= 8 ? "num" : "", title: i === 4 ? "Average response time. Newer answers count more than older ones (Configure ▸ DNS ▸ Health & balancing ▸ Latency smoothing). Servers are ranked by it." : i === 5 ? "The latest single answer time" : null }, t)))),
              // a failing server's last error goes on a line of its own under its row, as wide as the table
              h("tbody", {}, p.servers.flatMap((s) => [h("tr", { class: s.last_error ? "has-err" : "" },
                h("td", {}, s.healthy && s.rank ? s.rank : "–"),
                h("td", { class: "sname", title: s.name || null }, s.name || "–"),   // a long name is cut short; the whole is the tooltip
                h("td", { class: "mono" }, s.addr, s.fallback ? [h("span", { class: "muted small fb-tag", title: "Used only while every other server is down" }, "fallback")] : null,
                  s.cert_unchecked ? h("div", { class: "small warn-text", title: "Its certificate is not checked: anyone on the path could answer for it (" + (s.fallback ? "Configure ▸ DNS ▸ Servers, or the gateway's right-click menu ▸ Edit ▸ Fallback servers" : "Topology ▸ Edit server ▸ Certificate") + ")" }, "certificate not checked")
                    : s.cert_name ? h("div", { class: "muted small", title: "Its certificate is checked against this host name instead of the address" }, "certificate for " + s.cert_name) : null,
                  // a server given by name: its address and where that came from (the host's resolver may be this node itself)
                  s.resolved_via ? h("div", { class: "small " + (s.resolved_via === "host resolver" ? "warn-text" : "muted"), title: s.resolved_via === "host resolver" ? "No server is given by IP address and no bootstrap server is set, so the name comes from this host's resolver. If that is this node, the server can only be reached while another one answers." : null },
                    (s.resolved_ips || []).join(", ") + " via " + s.resolved_via) : null),
                // a fallback server always counts as up; its state is its check, ". NS" every round (fallbackcheck.go)
                h("td", {}, s.fallback ? fbState(s.check) : pill(s.healthy ? "up" : "down", s.healthy ? "ok" : "bad")),
                h("td", { class: "num" }, hasBar(s) ? h("span", { class: "bar-wrap" }, h("span", { class: "bar-fill" })) : null, hasBar(s) ? fmtMs(s.ewma_ms) : "–"),
                h("td", { class: "num" }, s.fallback ? (s.check && s.check.ms > 0 ? fmtMs(s.check.ms) : "–") : s.last_ms > 0 ? fmtMs(s.last_ms) : "–"),
                h("td", { class: "num" }, s.successes), h("td", { class: "num" }, s.failures), h("td", { class: "num" }, s.served)              ), errOf(s) ? h("tr", { class: "err" }, h("td", { colspan: "9", class: "muted small", title: errOf(s) }, errOf(s))) : null].filter(Boolean)))))));
          for (const s of p.servers) if (hasBar(s)) fills.push([s, maxE]);
        }
        morph(body, out);
        // widths are set via the CSSOM (allowed under the page's CSP)
        const els = body.querySelectorAll(".bar-fill");
        fills.forEach(([s, maxE], i) => { els[i].style.width = Math.max(4, (s.ewma_ms / maxE) * 100) + "%"; });
      },
    };
  })();

  // a fallback server's check (Monitor ▸ DNS): it always counts as up, so its pill says whether it answers at all
  const fbState = (c) => !c ? pill("unchecked") : !c.answering ? pill("no answer", "bad") : pill("answering", c.last_ok ? "ok" : "warn");
  // the latency bar: a fallback server has an average only once it has served clients
  const hasBar = (s) => s.healthy && !(s.fallback && !(s.ewma_ms > 0));
  const errOf = (s) => (s.fallback ? (s.check && s.check.error) || "" : s.last_error || "");

  // ── configuration  (CLI: --show-config, --configure) ──────────────────────
  const LB = ["roundrobin", "weighted", "hostpinned", "failover"];
  const GROUP_FIELDS = [
    { shared: true, k: "name", l: "Name", t: "text", hint: "Optional label." },
    { shared: true, k: "group_id", l: "Group ID", t: "int", def: 1, min: 1, max: 255 },
    { k: "interface", l: "Interface", t: "text" },
    { shared: true, k: "fqdn", l: "VIP FQDN", t: "text", hint: "Optional, e.g. vip.example.com." },
    { shared: true, k: "anycast_fqdn", l: "Anycast FQDN", t: "text", hint: "Optional, e.g. any.example.com." },
    { br: true },
    { shared: true, k: "vip4", l: "IPv4 VIP/prefix", t: "text", hint: "e.g. 10.0.0.1/24 — empty to disable" },
    { shared: true, k: "vip6", l: "IPv6 VIP/prefix", t: "text", hint: "e.g. 2001:db8::1/64 — empty to disable" },
    { shared: true, k: "more_vip4", l: "More IPv4 addresses", t: "rows", rows: "morevip4", wide: true, hint: "Same subnet, one per row." },
    { shared: true, k: "more_vip6", l: "More IPv6 addresses", t: "rows", rows: "morevip6", wide: true, hint: "Same subnet, one per row." },
    { k: "priority", l: "Priority", t: "int", def: 100, min: 0, max: 255 },
    { shared: true, k: "lb_method", l: "LB method", t: "select", options: LB },
    { k: "weight", l: "Weight", t: "int", def: 100, min: 0, max: 255 },
    { shared: true, k: "hello_ms", l: "Hello interval (ms)", t: "int", max: 65535, def: 150, min: 1 },
    { shared: true, k: "hold_ms", l: "Hold time (ms)", t: "int", max: 65535, def: 750, min: 1 },
    { shared: true, k: "max_afns", l: "Max forwarders", t: "int", def: 128, min: 1, max: 255 },
    { shared: true, k: "key", l: "HMAC shared key", t: "text", weakKey: true },
    { k: "preempt", l: "Preemption", t: "bool" },
    { shared: true, k: "real_macs", l: "Use real MAC addresses (no virtual MACs)", t: "bool" },
    { shared: true, k: "neighbors", l: "Neighbors (unicast mode)", t: "rows", rows: "neighbors", wide: true, hint: "Empty: multicast." },
  ];
  const DNS_FIELDS = [
    { section: "Upstream servers", note: "Default for gateways without servers." },
    { shared: true, k: "servers", l: "Servers", t: "rows", rows: "servers", wide: true, hint: "IP, IP:port, tls:// or https://." },
    { shared: true, k: "fallback_servers", l: "Fallback servers", t: "rows", rows: "fallback", wide: true, hint: "Used only while none above is up." },
    { shared: true, k: "bootstrap", l: "Bootstrap servers", t: "rows", rows: "bootstrap", wide: true, hint: "IP addresses only." },
    { shared: true, k: "queries", l: "Probe queries", t: "rows", rows: "queries", wide: true, hint: "A name and a record type." },
    { section: "Load Balancing", cols: 3, note: "For every gateway without its own." },
    { shared: true, k: "spread", l: "Spread queries over servers of similar speed (round-robin)", t: "bool" },
    { shared: true, k: "spread_band", l: "Spread band (% of fastest)", t: "int", def: 20, min: 1, max: 1000 },
    { shared: true, k: "down_percent", l: "Down at (% of tests failing)", t: "int", def: 100, min: 1, max: 100 },
    { shared: true, k: "fail_threshold", l: "Failures before down", t: "int", def: 2, min: 1 },
    { shared: true, k: "max_attempts", l: "Max servers tried", t: "int", def: 3, min: 1 },
    { shared: true, k: "latency_alpha", l: "Latency smoothing (0–1]", t: "float", range: "above 0 up to 1", def: 0.3 },
    { section: "Listeners", cols: 3, note: "0 turns one off." },
    { shared: true, k: "listen_port", l: "DNS port (UDP and TCP)", t: "int", def: 53, min: 1, max: 65535 },
    { shared: true, k: "dot_port", l: "DNS over TLS port", t: "int", def: 0, min: 0, max: 65535, hint: "0 = off." },
    { shared: true, k: "doh_port", l: "DNS over HTTPS port", t: "int", def: 0, min: 0, max: 65535, hint: "0 = off." },
    { shared: true, k: "tls_cert_file", l: "Certificate file (optional)", t: "text" },
    { shared: true, k: "tls_key_file", l: "Key file (optional)", t: "text" },
    { shared: true, k: "listen_local", l: "Local listeners", t: "bool" },
    { shared: true, k: "forward_updates", l: "Forward dynamic DNS updates to the zone's primary server", t: "bool" },
    { section: "Sort List" },
    { shared: true, k: "sortlist_on", l: "Sort list enabled", t: "bool" },
    { shared: true, k: "sortlist", l: "Sort list", t: "rows", rows: "sortlist", wide: true, hint: "Read from the top." },
    { shared: true, k: "familyfilter_on", l: "Family filter enabled", t: "bool" },
    { shared: true, k: "familyfilter", l: "Family filter", t: "rows", rows: "familyfilter", wide: true, hint: "Read from the top." },
    { section: "Fast Lane" },
    { shared: true, k: "fastlane", l: "Fast Lane enabled", t: "bool" },
    { shared: true, k: "fastlane_ttl", l: "Answer TTL (s)", t: "int", zeroDef: true, def: 30, min: 0, max: 3600 },
    { shared: true, k: "fastlane_exclude", l: "Never narrowed", t: "rows", rows: "fastlaneexclude", wide: true, hint: "= in front: that name only." },
    { section: "Policy-Based Resolution" },
    { shared: true, k: "policy_on", l: "Policy-Based Resolution enabled", t: "bool" },
    { shared: true, k: "policy_log", l: "Log policy matches", t: "bool" },
    { shared: true, k: "policy_block_ttl", l: "Blocked answer cache (s)", t: "int", zeroDef: true, def: 14400, min: 0, max: 604800 },
    { shared: true, k: "policy", l: "Policy rows", t: "policy", wide: true },
    { section: "Conditional Forwarding" },
    { shared: true, k: "forward_lists", l: "Zone lists", t: "zones", wide: true },
    { section: "Block Lists", hdr: "blockpause", note: "Tick the lists to block." },
    { shared: true, k: "block_lists", l: "Lists", t: "blocklists", wide: true },
    { shared: true, k: "block_action", l: "Blocked answer", t: "select", options: ["null", "nxdomain", "nodata", "refused"], hint: "null, nxdomain, nodata or refused." },
    { shared: true, k: "block_update_hours", l: "Update every (hours)", t: "int", zeroDef: true, def: 24, min: 0, max: 720 },
    { shared: true, k: "allow_domains", l: "Always allow", t: "rows", rows: "allowdomains", wide: true, hint: "One per row. Never blocked." },
    { section: "Client Rate Limiting", note: "Per node. This node is never limited." },
    { shared: true, k: "allowed_clients", l: "Allowed clients", t: "rows", rows: "allowedclients", wide: true, hint: "One per row. Empty: everyone." },
    { shared: true, k: "client_rate", l: "Queries per second", t: "int", min: 0, max: 10000000, hint: "0 = no limit." },
    { shared: true, k: "client_burst", l: "Burst (queries at once)", t: "int", min: 0, max: 100000000, hint: "0 = twice the rate, at least 10." },
    { shared: true, k: "client_action", l: "Over the limit", t: "select", options: ["drop", "truncate", "refused"] },
    { shared: true, k: "client_limits", l: "Per-client limits", t: "rows", rows: "limits", wide: true, hint: "Address or network, queries/s." },
    { shared: true, k: "domain_limits", l: "Per-domain limits", t: "rows", rows: "domainlimits", wide: true },
    { shared: true, k: "client_exempt", l: "Never limited", t: "rows", rows: "exempt", wide: true, hint: "Exempt from the rate limit." },
    { section: "Client network (ECS)" },
    { shared: true, k: "ecs", l: "Pass the client's network to the servers", t: "bool" },
    { shared: true, k: "ecs_prefix4", l: "IPv4 prefix bits", t: "int", def: 24, min: 1, max: 32 },
    { shared: true, k: "ecs_prefix6", l: "IPv6 prefix bits", t: "int", def: 56, min: 1, max: 128 },
    { section: "Cache" },
    { shared: true, k: "cache", l: "Answer repeated queries from a cache", t: "bool" },
    { shared: true, k: "cache_entries", l: "Most answers kept", t: "int", def: 1000000, min: 100, max: 1000000000 },
    { shared: true, k: "cache_max_ttl", l: "Cache TTL (s)", t: "int", def: 3600, min: 1, max: 604800 },
    { shared: true, k: "failure_cache_seconds", l: "Failure cache (s)", t: "int", def: 60, min: 0, max: 300 },
    { shared: true, k: "cache_prefetch", l: "Refresh popular answers before they expire", t: "bool" },
    { shared: true, k: "cache_prefetch_percent", l: "TTL refresh percentage", t: "int", def: 10, min: 1, max: 50 },
    { shared: true, k: "cache_prefetch_hits", l: "Refresh after this many hits", t: "int", def: 2, min: 1, max: 1000 },
    { section: "Query hardening" },
    { shared: true, k: "randomize_case", l: "Randomize the case of names sent to the servers", t: "bool", hint: "0x20 case randomisation." },
    { section: "Timing" },
    { shared: true, k: "probe_interval_ms", l: "Probe interval (ms)", t: "int", def: 5000, min: 1 },
    { shared: true, k: "probe_timeout_ms", l: "Probe timeout (ms)", t: "int", def: 1000, min: 1 },
    { shared: true, k: "query_timeout_ms", l: "Forward timeout (ms)", t: "int", def: 1500, min: 1 },
    { section: "Client names", note: "Set from Top Clients ▸ Name…" },
    { shared: true, k: "register_key_name", l: "Registration key name", t: "text" },
    { shared: true, k: "register_key", l: "Registration key (base64)", t: "text" },
    { shared: true, k: "register_ttl", l: "Registered record TTL (s)", t: "int", zeroDef: true, def: 300, min: 0, max: 604800 },
  ];
  // Configure ▸ Users ▸ SSO: a tab for the settings every provider shares (the console's address, who may sign in) and one for each provider
  const SSO_TABS = [
    ["General", ["sso_base_url", "sso_users"]],
    ["Google", ["sso_google_client_id", "sso_google_client_secret"]],
    ["Microsoft", ["sso_entra_tenant", "sso_entra_client_id", "sso_entra_client_secret"]],
    ["OpenID Connect", ["sso_oidc_name", "sso_oidc_issuer", "sso_oidc_client_id", "sso_oidc_client_secret", "sso_oidc_skip_verify"]],
  ];
  function ssoTabs(obj) {
    const sets = SSO_TABS.map(([, keys]) => fieldset(SSO_FIELDS.filter((f) => keys.includes(f.k)).map((f) => ({ ...f, brk: false })), obj));
    const panes = sets.map((fs) => h("div", { role: "tabpanel" }, fs.el));
    const buttons = SSO_TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab sub", onclick: () => show(i) }, name));
    function show(i, focus) {
      state.ssoTab = i;
      refreshHelp();
      panes.forEach((pn, j) => { pn.hidden = j !== i; });
      buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
      if (focus) buttons[i].focus();
    }
    const strip = h("div", { class: "dtabs sub", role: "tablist", "aria-label": "Single sign-on" }, buttons);
    strip.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      show((state.ssoTab + d + SSO_TABS.length) % SSO_TABS.length, true);
    });
    show(state.ssoTab >= 0 && state.ssoTab < SSO_TABS.length ? state.ssoTab : 0);
    return { el: h("div", {}, strip, ...panes), get: () => Object.assign({}, ...sets.map((fs) => fs.get())) };
  }

  // Configure ▸ Users ▸ LDAP: sign-in with a directory (Active Directory, Samba 4), and a Test button that says what happens
  const LDAP_FIELDS = [
    { shared: true, k: "ldap_servers", l: "LDAP servers", t: "rows", rows: "ldapservers", wide: true },
    { shared: true, k: "ldap_skip_verify", l: "Do not check the server's certificate", t: "bool" },
    { shared: true, k: "ldap_bind_dn", l: "Bind account", t: "text" },
    { shared: true, k: "ldap_bind_password", l: "Bind password", t: "secret" },
    { shared: true, k: "ldap_base_dn", l: "Search base", t: "text" },
    { shared: true, k: "ldap_rw_group", l: "Full-access group", t: "text" },
    { shared: true, k: "ldap_ro_group", l: "Read-only group", t: "text" },
  ];
  function ldapTab(obj) {
    const fs = fieldset(LDAP_FIELDS, obj);
    // two lines: bind account, bind password and search base; then the full-access and the read-only group
    fs.el.classList.add("ldap6");
    [...fs.el.querySelectorAll(":scope > label.f:not(.check)")].forEach((el, i) => el.classList.add(i < 3 ? "span2" : "span3"));
    const user = h("input", { type: "text", autocomplete: "off", spellcheck: "false", "aria-label": "User name to test", placeholder: "alice" });
    const pass = h("input", { type: "password", autocomplete: "new-password", "aria-label": "Password to test", placeholder: "optional" });
    const out = h("pre", { class: "ldap-out hidden", role: "status", "aria-live": "polite" });
    const btn = h("button", { type: "button", class: "btn" }, "Test");
    const run = async () => {
      btn.disabled = true;
      out.classList.remove("hidden");
      out.textContent = "Trying…";
      try {
        const d = (await api("POST", "/api/ldap/test", { username: user.value.trim(), password: pass.value }, true)).data;
        out.textContent = (d.ok ? "OK" + (d.read_only ? " (read-only access)" : "") : "Not accepted") + "\n" + d.steps.map((x) => "  " + x).join("\n");
      } catch (e) { out.textContent = "Could not test: " + (e.message || e); }
      btn.disabled = false;
    };
    btn.addEventListener("click", run);
    for (const i of [user, pass]) i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });
    const test = h("div", { class: "ldap-test" },
      h("h3", {}, "Test"),
      h("div", { class: "ldap-test-row" },
        h("label", { class: "f" }, "User name", user), h("label", { class: "f" }, "Password", pass), btn),
      out);
    test.addEventListener("change", (e) => e.stopPropagation());   // the test boxes are not settings
    return { el: h("div", {}, fs.el, test), get: fs.get };
  }

  const WEB_FIELDS = [
    { k: "listen", l: "Listen address", t: "port", def: "53853" },
    { shared: true, k: "group", l: "Login groups", t: "text" },
    { shared: true, k: "read_group", l: "Read-only groups", t: "text" },
    { k: "pam_service", l: "PAM service", t: "text" },
    { k: "session_idle_minutes", l: "Session idle timeout (min)", t: "int", def: 30, min: 1 },
    { shared: true, k: "max_failed_logins", l: "Failed logins before lockout", t: "int", max: 1000, def: 3, min: 1 },
    { shared: true, k: "failed_login_window_minutes", l: "…within this many minutes", t: "int", max: 10080, def: 1, min: 1 },
    { shared: true, k: "lockout_minutes", l: "Lockout lasts (minutes)", t: "int", max: 10080, def: 15, min: 1 },
    { shared: true, k: "min_password_length", l: "Minimum password length", t: "int", zeroDef: true, def: 8, min: 0, max: 128 },
  ];
  const SSO_FIELDS = [
    { shared: true, k: "sso_base_url", brk: true, l: "Address of this console", t: "text" },
    { shared: true, k: "sso_google_client_id", brk: true, l: "Google client ID", t: "text" },
    { shared: true, k: "sso_google_client_secret", l: "Google client secret", t: "secret" },
    { shared: true, k: "sso_entra_tenant", brk: true, l: "Microsoft tenant ID", t: "text" },
    { shared: true, k: "sso_entra_client_id", l: "Microsoft client ID", t: "text" },
    { shared: true, k: "sso_entra_client_secret", l: "Microsoft client secret", t: "secret" },
    { shared: true, k: "sso_oidc_name", brk: true, l: "OpenID Connect button name", t: "text" },
    { shared: true, k: "sso_oidc_issuer", l: "OpenID Connect issuer", t: "text" },
    { shared: true, k: "sso_oidc_client_id", l: "OpenID Connect client ID", t: "text" },
    { shared: true, k: "sso_oidc_client_secret", l: "OpenID Connect client secret", t: "secret" },
    { shared: true, k: "sso_oidc_skip_verify", l: "Do not check the provider's certificate", t: "bool" },
    { shared: true, k: "sso_users", l: "Users", t: "rows", rows: "ssousers", wide: true },
  ];
  const SNMP_FIELDS = [
    { k: "location", l: "Location", t: "text" },
    { shared: true, k: "snmp_contact", l: "Contact", t: "text" },
    { shared: true, k: "snmp_communities", l: "Community strings", t: "rows", rows: "community", wide: true },
    { shared: true, k: "snmp_acl", l: "Allowed sources", t: "rows", rows: "snmpacl", wide: true },
  ];
  const PROM_FIELDS = [
    { shared: true, k: "metrics_acl", l: "Allowed sources", t: "rows", rows: "metricsacl", wide: true },
  ];
  // Configure ▸ Settings ▸ General ▸ Neighbor discovery (lldp.go)
  const LLDP_FIELDS = [
    { shared: true, k: "lldp", l: "Run LLDP on every node", t: "bool" },
  ];
  const MCP_FIELDS = [
    { shared: true, k: "mcp_acl", l: "Allowed sources", t: "rows", rows: "mcpacl", wide: true },
    { shared: true, k: "mcp_keys", l: "Keys", t: "mcpkeys", wide: true },
  ];
  const CLUSTER_FIELDS = [
    { k: "listen", l: "Binding address", t: "port", def: "53854" },
    { k: "self", l: "Advertised address", t: "text" },
    { k: "sync_interval_sec", l: "Sync interval (s)", t: "int", def: 5, min: 1, max: 3600 },
  ];
  // Configure ▸ Settings ▸ Logs: where this node sends its log (per node, never replicated)
  const SYSLOG_FIELDS = [
    { k: "enabled", l: "Send the log to a syslog server", t: "bool", hint: "" },
    { k: "protocol", l: "Protocol", t: "select", options: ["tcp", "udp", "tls"] },
    { k: "server", l: "Server", t: "text" },
    { k: "facility", l: "Facility", t: "select", options: ["daemon", "user", "auth", "authpriv", "local0", "local1", "local2", "local3", "local4", "local5", "local6", "local7"] },
    { k: "format", l: "Message format", t: "select", options: ["rfc5424", "rfc3164"] },
    { k: "ca_file", l: "CA certificate file (tls)", t: "text" },
    { k: "tls_insecure", l: "Do not check the server's certificate (tls)", t: "bool" },
  ];
  // Configure ▸ Settings ▸ DNS: this node puts its own addresses into DNS (per node, never replicated)
  const DNSREG_FIELDS = [
    { k: "enabled", l: "Register this node's addresses in DNS", t: "bool" },
    { k: "key", l: "TSIG key", t: "secret", hint: "NAME:SECRET[:ALG], or a key file path." },
    { k: "domain", l: "Domain", t: "text", hint: "Empty: the resolver's search domain." },
    { k: "server", l: "Server", t: "text", hint: "Empty: the zone's primary (from the SOA)." },
    { k: "interval_sec", l: "Check every (s)", t: "int", min: 30, max: 86400, def: 300 },
    { k: "ttl", l: "TTL (s)", t: "int", min: 1, max: 604800, def: 900 },
    { k: "skip_interfaces", l: "Leave out interfaces", t: "text", hint: "Names or patterns, e.g. docker*, veth*" },
  ];
  const LOG_FIELDS = [{ k: "log_level", l: "Log level", t: "select", options: ["debug", "info", "warning", "error"] }];
  const GENERAL_FIELDS = [
    { k: "self_check", l: "Pause this node when its own DNS stops answering", t: "bool", hint: "Asks its own listeners now and then." },
  ];

  // Shown only when this node is part of a multi-node cluster.
  const sharedTag = (f) => (f.shared && state.clustered
    ? h("span", { class: "pill info tiny", title: "Replicated from the cluster's primary. Changes made here are accepted by the primary first." }, "shared") : null);

  // Policy-Based Resolution: a table of rows (source client, source name, destination servers, destination name) edited
  // like a spreadsheet.  The rows live in a list and the table shows one page of it, optionally narrowed by a filter, so
  // thousands of rows stay quick.  The rows are read from the top and the first match wins, so their order is kept and
  // numbered.  Right-click a row for Edit, Copy, Paste, Add, Move and Delete; drag the handle to reorder on a page.
  let policyClip = null;
  const POLICY_LOCAL = /^(A|AAAA|CNAME|TXT|TTL)\s/i;
  function policyTable(rows) {
    const NAMES = ["Source client", "Source name", "Destination servers", "Destination name"];
    // a local answer is shown in the destination name column, wherever it was written
    const data = rows.map((r) => {
      const sv = r.servers || [];
      return sv.length === 1 && POLICY_LOCAL.test(sv[0]) ? { v: [r.client, r.name, "", sv[0]] } : { v: [r.client, r.name, sv.join(", "), r.dest || ""] };
    });
    let page = 0, size = 50, dragging = null;

    const tbody = h("tbody", {});
    const tbl = h("table", { class: "policy" },
      h("thead", {}, h("tr", {}, h("th", { "aria-label": "Row number and order" }, "#"), ...NAMES.map((n) => h("th", {}, n)))), tbody);
    const empty = h("div", { class: "policy-empty" }, "");
    const wrap = h("div", { class: "policy-wrap" }, tbl, empty);

    const filter = h("input", { type: "text", class: "policy-filter", placeholder: "Filter or test rows", title: "Type text to keep the rows with it in any cell. test:NAME keeps the rows that match that name (any client); test:NAME 10.1.1.1 only those that also match that client. The first of them answers the query.", "aria-label": "Filter policy rows", autocomplete: "off", spellcheck: "false" });
    const count = h("span", { class: "policy-count muted" }, "");
    const sizeSel = h("select", { "aria-label": "Rows per page" }, [25, 50, 100, 250, 500].map((n) => h("option", { value: String(n) }, n + " per page")));
    sizeSel.value = String(size);
    const mkBtn = (label, title) => h("button", { type: "button", class: "btn small", title, "aria-label": title }, label);
    const first = mkBtn("«", "First page"), prev = mkBtn("‹", "Previous page"), next = mkBtn("›", "Next page"), last = mkBtn("»", "Last page");
    const pageIn = h("input", { type: "number", min: "1", class: "policy-page", "aria-label": "Page number" });
    const pages = h("span", { class: "muted" }, "");
    const pager = h("span", { class: "policy-pager" }, first, prev, pageIn, pages, next, last);
    const bar = h("div", { class: "policy-bar" }, filter, count, h("span", { class: "grow" }), pager, sizeSel);
    const box = h("div", { class: "policy-box" }, bar, wrap);
    // the filter and paging controls are not settings: they must not trigger a save
    bar.addEventListener("change", (e) => e.stopPropagation());

    const changed = () => tbl.dispatchEvent(new Event("change", { bubbles: true }));
    // test:NAME [CLIENT] keeps the rows a query for NAME (from CLIENT, when given) would match, the way the daemon reads them
    const wild = (p, s) => {   // "*" any run of characters, "?" any one character
      let pi = 0, si = 0, star = -1, mark = 0;
      while (si < s.length) {
        if (pi < p.length && p[pi] === "*") { star = pi; mark = si; pi++; }
        else if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) { pi++; si++; }
        else if (star >= 0) { mark++; si = mark; pi = star + 1; }
        else return false;
      }
      while (pi < p.length && p[pi] === "*") pi++;
      return pi === p.length;
    };
    const nameMatches = (cell, name) => {
      let c = cell.trim().toLowerCase().replace(/\.$/, "");
      if (c === "" || c === "*") return true;
      if (!/[*?]/.test(c.startsWith("*.") ? c.slice(2) : c)) {
        if (c.startsWith("*.")) { const r = c.slice(2); return name === r || name.endsWith("." + r); }
        return name === c;
      }
      const any = c.startsWith("*.");
      let pat = (any ? c.slice(2) : c).split(".");
      if (any) pat = ["**", ...pat];
      const ls = name.split(".");
      const ok = Array.from({ length: pat.length + 1 }, () => new Array(ls.length + 1).fill(false));
      ok[0][0] = true;
      for (let i = 1; i <= pat.length; i++) {
        for (let j = 0; j <= ls.length; j++) {
          if (pat[i - 1] === "**") ok[i][j] = ok[i - 1][j] || (j > 0 && ok[i][j - 1]);
          else if (j > 0) ok[i][j] = ok[i - 1][j - 1] && wild(pat[i - 1], ls[j - 1]);
        }
      }
      return ok[pat.length][ls.length];
    };
    const parseIP = (str) => {   // { bits, n } or null
      str = str.trim();
      if (/^\d+\.\d+\.\d+\.\d+$/.test(str)) {
        const p = str.split(".").map(Number);
        return p.some((x) => x > 255) ? null : { bits: 32, n: p.reduce((a, x) => a * 256n + BigInt(x), 0n) };
      }
      if (!str.includes(":")) return null;
      const halves = str.split("::");
      if (halves.length > 2) return null;
      const g = (x) => (x ? x.split(":") : []);
      const a = g(halves[0]), c = halves.length === 2 ? g(halves[1]) : [];
      if (halves.length === 1 && a.length !== 8) return null;
      const fill = 8 - a.length - c.length;
      if (fill < 0) return null;
      let n = 0n;
      for (const hx of [...a, ...(halves.length === 2 ? Array(fill).fill("0") : []), ...c]) {
        if (!/^[0-9a-f]{1,4}$/i.test(hx)) return null;
        n = (n << 16n) | BigInt(parseInt(hx, 16));
      }
      return { bits: 128, n };
    };
    const inNet = (entry, ip) => {
      const [a, len] = entry.split("/");
      const net = parseIP(a);
      if (!net || net.bits !== ip.bits) return false;
      const l = len === undefined ? net.bits : Number(len);
      if (!(l >= 0 && l <= net.bits)) return false;
      const sh = BigInt(net.bits - l);
      return (ip.n >> sh) === (net.n >> sh);
    };
    const clientMatches = (cell, ip) => {
      const es = cell.split(",").map((x) => x.trim()).filter(Boolean);
      const pos = es.filter((x) => !x.startsWith("!")), neg = es.filter((x) => x.startsWith("!")).map((x) => x.slice(1).trim());
      if (neg.some((x) => inNet(x, ip))) return false;
      if (!pos.length || pos.some((x) => x === "*" || x.toLowerCase() === "any")) return true;
      return pos.some((x) => inNet(x, ip));
    };
    let testing = null;   // while the filter is a test: the name (and client) asked about
    const visible = () => {
      const raw = filter.value.trim();
      const tm = /^test:\s*(\S+)(?:\s+(\S+))?$/i.exec(raw);
      testing = null;
      if (tm) {
        const name = tm[1].toLowerCase().replace(/\.$/, ""), cl = tm[2] ? parseIP(tm[2]) : null;
        testing = { name, client: tm[2] || "", bad: !!tm[2] && !cl };
        if (testing.bad) return [];
        return data.filter((r) => nameMatches(r.v[1] || "", name) && (!cl || clientMatches(r.v[0] || "", cl)));
      }
      const flt = parseFilter(raw);
      return flt.empty ? data : data.filter((r) => flt.match((w) => r.v.some((x) => x.toLowerCase().includes(w))));
    };
    const mark = (tr, row) => { tr.classList.toggle("incomplete", !row.v[2].trim() && !row.v[3].trim()); };
    const copyText = (vals) => vals.join("\t");
    const parseText = (txt) => txt.split(/\r?\n/).map((l) => l.split("\t").map((x) => x.trim())).filter((c) => c.length > 1 && c.some(Boolean))
      .map((c) => [c[0] || "*", c[1] || "*", c[2] || "", c[3] || ""]);
    const clearMarks = () => tbody.querySelectorAll(".drop-above, .drop-below").forEach((x) => x.classList.remove("drop-above", "drop-below"));
    const trOf = (row) => [...tbody.children].find((t) => t._row === row);

    // show the page; with `follow`, the page that holds that row
    function render(follow) {
      const vis = visible();
      const n = Math.max(1, Math.ceil(vis.length / size));
      if (follow) { const i = vis.indexOf(follow); if (i >= 0) page = Math.floor(i / size); }
      page = Math.min(Math.max(page, 0), n - 1);
      const from = page * size;
      tbody.replaceChildren(...vis.slice(from, from + size).map(mk));
      const filtered = vis.length !== data.length;
      count.textContent = vis.length
        ? `${from + 1}–${Math.min(from + size, vis.length)} of ${vis.length}${filtered ? ` (filtered from ${data.length})` : ""}`
        : (filtered ? `0 of ${data.length}` : "0 rows");
      pager.hidden = n < 2;
      pageIn.value = String(page + 1);
      pageIn.max = String(n);
      pages.textContent = "of " + n;
      first.disabled = prev.disabled = page === 0;
      next.disabled = last.disabled = page >= n - 1;
      empty.hidden = vis.length > 0;
      if (testing && vis.length) count.textContent += ` · row ${data.indexOf(vis[0]) + 1} answers ${testing.name}`;
      empty.textContent = testing && testing.bad ? `“${testing.client}” is not an address.` : testing ? "" : data.length ? "No rows match the filter." : "No rows. Right-click here ▸ Add row.";
    }

    function moveTo(row, target, after) {
      if (row === target) return;
      data.splice(data.indexOf(row), 1);
      const j = data.indexOf(target);
      data.splice(after ? j + 1 : j, 0, row);
      render(row);
      changed();
    }
    function mk(row) {
      const tr = h("tr", {});
      tr._row = row;
      const grip = h("span", { class: "grip-h", draggable: "true", title: "Drag to reorder", "aria-hidden": "true" }, "⋮⋮");
      tr.append(h("td", { class: "grip" }, h("span", { class: "rownum" }, String(data.indexOf(row) + 1)), grip));
      for (let i = 0; i < 4; i++) {
        const inp = h("input", { type: "text", autocomplete: "off", spellcheck: "false", "aria-label": NAMES[i] });
        inp.value = row.v[i] || "";
        inp.addEventListener("input", () => { row.v[i] = inp.value; mark(tr, row); });
        tr.append(h("td", {}, inp));
      }
      grip.addEventListener("dragstart", (e) => {
        dragging = row;
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", "policy-row"); e.dataTransfer.setDragImage(tr, 0, 0); } catch (x) { /* a browser without drag images */ }
        tr.classList.add("dragging");
      });
      grip.addEventListener("dragend", () => { dragging = null; tr.classList.remove("dragging"); clearMarks(); });
      tr.addEventListener("dragover", (e) => {
        if (!dragging || dragging === row) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const r = tr.getBoundingClientRect();
        clearMarks();
        tr.classList.add(e.clientY > r.top + r.height / 2 ? "drop-below" : "drop-above");
      });
      tr.addEventListener("drop", (e) => {
        if (!dragging || dragging === row) return;
        e.preventDefault();
        const below = tr.classList.contains("drop-below");
        clearMarks();
        const d = dragging;
        dragging = null;
        moveTo(d, row, below);
      });
      tr.addEventListener("contextmenu", (e) => rowMenu(menuFor(row))(e)); // the items depend on where the row is now
      mark(tr, row);
      return tr;
    }
    // add a row after `after` (the end when none); the filter is cleared so the new row shows
    function insert(vals, after) {
      const row = { v: [vals[0] || "", vals[1] || "", vals[2] || "", vals[3] || ""] };
      data.splice(after ? data.indexOf(after) + 1 : data.length, 0, row);
      filter.value = "";
      render(row);
      return row;
    }
    const focusRow = (row) => { const t = trOf(row); if (t) t.querySelector("input").focus(); };
    async function paste(after) {
      let list = [];
      try { list = parseText(await navigator.clipboard.readText()); } catch (e) { /* no permission: the last copied row is used */ }
      if (!list.length && policyClip) list = [policyClip];
      if (!list.length) return;
      let at = after;
      for (const v of list) at = insert(v, at);
      changed();
    }
    function menuFor(row) {
      const vis = visible(), i = vis.indexOf(row), di = data.indexOf(row);
      return [
        ["Edit", () => focusRow(row)],
        ["Copy", () => { policyClip = row.v.map((x) => x.trim()); try { navigator.clipboard.writeText(copyText(policyClip)); } catch (e) { /* the row stays in the page's own clipboard */ } }],
        ["Paste", () => paste(row)],
        ["Add", () => focusRow(insert(["*", "*", "", ""], row))],
        ...(i > 0 ? [["Move up", () => moveTo(row, vis[i - 1], false)]] : []),
        ...(i >= 0 && i < vis.length - 1 ? [["Move down", () => moveTo(row, vis[i + 1], true)]] : []),
        ...(di > 0 ? [["Move to top", () => moveTo(row, data[0], false)]] : []),
        ...(di < data.length - 1 ? [["Move to bottom", () => moveTo(row, data[data.length - 1], true)]] : []),
        ["Delete", () => { data.splice(data.indexOf(row), 1); render(); changed(); }, "danger"],
      ];
    }
    wrap.addEventListener("contextmenu", rowMenu([
      ["Add", () => focusRow(insert(["*", "*", "", ""], null))],
      ["Paste", () => paste(data[data.length - 1])],
    ]));

    filter.addEventListener("input", () => { page = 0; render(); });
    sizeSel.addEventListener("change", () => { size = +sizeSel.value || 50; page = 0; render(); });
    first.addEventListener("click", () => { page = 0; render(); });
    prev.addEventListener("click", () => { page--; render(); });
    next.addEventListener("click", () => { page++; render(); });
    last.addEventListener("click", () => { page = 1e9; render(); });
    pageIn.addEventListener("change", () => { page = (parseInt(pageIn.value, 10) || 1) - 1; render(); });
    pageIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); pageIn.blur(); } });
    filter.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
    render();
    return {
      el: box,
      // a row with neither servers nor a destination name is not sent (it is marked until it has one); a blank client or source name is "*"
      get: () => data.map((r) => r.v.map((x) => x.trim())).filter((c) => c[2] || c[3])
        .map((c) => ({ client: c[0] || "*", name: c[1] || "*", servers: POLICY_LOCAL.test(c[2]) ? [c[2]] : c[2].split(/[\s,]+/).filter(Boolean), ...(c[3] && c[3] !== "*" ? { dest: c[3] } : {}) })),
    };
  }

  // Configure ▸ DNS ▸ Resolution ▸ Block Lists: the lists on offer, grouped, each with a tick; your own lists (a name and an
  // address) below them.  The tick state is what is saved (block_lists: [{id}] and [{name, url}]); the numbers beside each list
  // are this node's own (it downloads its own copy), read from /api/blocklists.
  // what /api/blocktest says, in a sentence (the saved settings and the lists downloaded on this node; policy rows are not looked at)
  function blockVerdictText(t) {
    if (t.allowed) return t.list ? t.name + " is on the Always allow list, so " + t.title + " does not block it." : t.name + " is on the Always allow list; no block list has it.";
    return t.list ? t.name + " is blocked by " + t.title + " (answer: " + t.action + ")." : t.name + " is on no block list.";
  }
  // The button in the Block Lists header: Pause stops every list blocking on every node for an hour and empties the answer caches;
  // while paused it reads Resume (the time blocking comes back is its tooltip).  The state is read from /api/blocklists.
  function blockPauseButton() {
    let until = 0, busy = false, err = "", timer = 0;
    const btn = h("button", { type: "button", class: "btn hdr" }, "Pause");
    const paint = () => {
      btn.disabled = busy;
      btn.textContent = until ? "Resume" : "Pause";
      btn.title = err || (until ? "Paused until " + new Date(until * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
    };
    const arm = () => {
      clearTimeout(timer);
      if (until) timer = setTimeout(load, Math.max(1000, until * 1000 - Date.now() + 1500));
    };
    async function load() {
      if (!btn.isConnected && timer) return;
      try { until = Number(((await api("GET", "/api/blocklists")).data || {}).paused_until || 0); } catch (e) { /* the editor below shows read errors */ }
      if (until * 1000 <= Date.now()) until = 0;
      paint(); arm();
    }
    btn.addEventListener("click", async () => {
      busy = true; err = ""; paint();
      try {
        const r = (await api("POST", "/api/blocklists/pause", until ? { paused: false } : { paused: true, seconds: 3600 })).data || {};
        until = r.paused ? Number(r.paused_until || 0) : 0;
      } catch (e) { err = e.message; }
      busy = false; paint(); arm();
    });
    paint();
    load();
    return btn;
  }
  function blockListsEditor(refs) {
    const sel = new Set(), urls = {}, customs = [];
    for (const r of refs || []) {
      if (r.id) { sel.add(r.id); if (r.url) urls[r.id] = r.url; } else customs.push({ name: r.name || "", url: r.url || "" });
    }
    let report = null, failed = "";
    const cells = new Map();   // list id (or custom address) -> the cell that shows its state
    const root = h("div", { class: "blocklists" });
    const msg = h("p", { class: "hint" }, "Reading the lists on offer…");
    const num = (n) => Number(n || 0).toLocaleString();
    const stateOf = (l, k) => {
      if (!l) return h("span", { class: "muted" }, sel.has(k) || k.includes("://") ? "not saved yet" : "");
      const bits = [];
      if (l.error) bits.push(h("span", { class: "bl-err" }, (l.entries ? "last download failed, the older copy is in use: " : "download failed: ") + l.error));
      else if (l.updated) bits.push(h("span", { class: "muted" }, "updated " + new Date(l.updated * 1000).toLocaleString()));
      else bits.push(h("span", { class: "muted" }, "waiting for the first download"));
      if (l.entries) bits.push(h("span", { class: "muted" }, " · " + num(l.entries) + " domains"));
      if (l.blocked) bits.push(h("span", { class: "muted" }, " · " + num(l.blocked) + " blocked here"));
      return h("span", {}, ...bits);
    };
    const paint = () => {
      for (const [k, td] of cells) {
        const l = report && report.lists.find((x) => (x.custom ? x.url === k : x.id === k));
        td.replaceChildren(stateOf(l, k));
      }
      if (report) msg.textContent = report.error ? report.error : (report.domains ? num(report.domains) + " different domains are blocked on this node." : "No list is downloaded on this node yet.");
    };
    const risk = { low: "", moderate: "may break some sites", high: "breaks sites" };
    function build() {
      cells.clear();
      const parts = [];
      if (!report) { root.replaceChildren(msg); return; }
      let group = null, box = null;
      for (const c of report.catalog) {
        if (c.group !== group) { group = c.group; box = h("div", { class: "bl-group" }, h("h4", {}, group)); parts.push(box); }
        const cb = h("input", { type: "checkbox", checked: sel.has(c.id), "aria-label": c.name });
        cb.addEventListener("change", () => { if (cb.checked) sel.add(c.id); else sel.delete(c.id); });
        const st = h("div", { class: "bl-state" });
        cells.set(c.id, st);
        box.append(h("label", { class: "bl-row" }, cb,
          h("div", {}, h("b", {}, c.name), c.risk && risk[c.risk] ? h("span", { class: "pill warn" }, risk[c.risk]) : null,
            h("div", { class: "hint" }, c.desc + (c.entries ? " About " + num(c.entries) + " domains." : "")), st)));
      }
      const cbox = h("div", { class: "bl-group" }, h("h4", {}, "Your own lists"));
      const addRow = (c) => {
        const name = h("input", { type: "text", placeholder: "Name", "aria-label": "List name", autocomplete: "off", spellcheck: "false", value: c.name });
        const url = h("input", { type: "text", placeholder: "https://example.com/list.txt (hosts file, domain list or ad-block rules)", "aria-label": "List address", autocomplete: "off", spellcheck: "false", value: c.url });
        name.addEventListener("input", () => { c.name = name.value; });
        url.addEventListener("input", () => { c.url = url.value; });
        const del = h("button", { type: "button", class: "btn small", title: "Remove this list", "aria-label": "Remove this list" }, "✕");
        const st = h("div", { class: "bl-state" });
        if (c.url) cells.set(c.url.trim(), st);
        const row = h("div", { class: "bl-custom" }, name, url, del, st);
        del.addEventListener("click", () => { customs.splice(customs.indexOf(c), 1); row.remove(); row.dispatchEvent(new Event("change", { bubbles: true })); });
        cbox.insertBefore(row, add);
      };
      const add = h("button", { type: "button", class: "btn small" }, "Add a list");
      cbox.append(add);
      add.addEventListener("click", () => { const c = { name: "", url: "" }; customs.push(c); addRow(c); });
      customs.forEach(addRow);
      const upd = h("button", { type: "button", class: "btn small", title: "Download every list now instead of waiting for the next update" }, "Update now");
      upd.addEventListener("click", async () => {
        upd.disabled = true;
        try { await api("POST", "/api/blocklists/update", { name: "" }); msg.textContent = "Downloading…"; } catch (e) { msg.textContent = e.message; }
        for (const ms of [3000, 10000, 30000]) setTimeout(load, ms);
        setTimeout(() => { upd.disabled = false; }, 3000);
      });
      const probe = h("input", { type: "text", class: "bl-probe", placeholder: "Check a name, e.g. ads.example.com", "aria-label": "Check a name against the block lists", autocomplete: "off", spellcheck: "false" });
      const verdict = h("span", { class: "hint" }, "");
      probe.addEventListener("change", (e) => e.stopPropagation());   // not a setting
      probe.addEventListener("keydown", async (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const n = probe.value.trim();
        if (!n) { verdict.textContent = ""; return; }
        try { verdict.textContent = blockVerdictText((await api("GET", "/api/blocktest?name=" + encodeURIComponent(n))).data); } catch (er) { verdict.textContent = er.message; }
      });
      root.replaceChildren(h("div", { class: "bl-bar" }, upd, msg), h("div", { class: "bl-bar" }, probe, verdict), ...parts, cbox);
      paint();
    }
    async function load() {
      try { report = (await api("GET", "/api/blocklists")).data; failed = ""; } catch (e) { failed = e.message; }
      if (!root.isConnected && cells.size) return;
      if (!report) { msg.textContent = "The lists on offer could not be read: " + failed; return; }
      if (!cells.size) build(); else paint();
    }
    root.replaceChildren(msg);
    load();
    return {
      el: root,
      get: () => {
        const out = [];
        // lists on offer in the order they are shown, then your own; when the catalog could not be read the saved ones stay as they were
        const ids = report ? report.catalog.map((c) => c.id) : [...sel];
        for (const id of ids) if (sel.has(id)) out.push(urls[id] ? { id, url: urls[id] } : { id });
        for (const c of customs) if (c.name.trim() || c.url.trim()) out.push({ name: c.name.trim(), url: c.url.trim() });
        return out;
      },
    };
  }

  // A small table for a list of lines made of a few columns (Sort list, single sign-on users): rows to edit in place, drag to
  // reorder, a filter box, paging, a and a right-click menu (Edit, Copy, Paste, Add row, Move, Delete).
  // spec: {cols: [{name, ph, opts?}], parse(line) -> [cell, ...], format(cells) -> [line, ...], mark(cells) -> true when the row is
  // not complete (outlined and not saved), empty: text for no rows}.
  const rowClips = {};
  // the short lists (a handful of rows) have no filter box and no paging; the long ones (clients, domains, users) do
  const SMALL_TABLES = new Set(["ldapservers", "servers", "fallback", "neighbors", "morevip4", "morevip6", "community", "snmpacl", "metricsacl", "mcpacl", "queries", "exempt"]);
  function rowTable(spec, lines) {
    const N = spec.cols.length;
    const small = SMALL_TABLES.has(spec.key);
    const data = (lines || []).map((l) => ({ v: spec.parse(l) }));
    let page = 0, size = small ? 1e9 : 50, dragging = null;
    const tbody = h("tbody", {});
    const tbl = h("table", { class: "policy zones rows" + (N === 1 ? " one" : "") },
      h("thead", {}, h("tr", {}, h("th", { "aria-label": "Row number and order" }, "#"), ...spec.cols.map((c) => h("th", {}, c.name)))), tbody);
    const empty = h("div", { class: "policy-empty" }, "");
    const wrap = h("div", { class: "policy-wrap" }, tbl, empty);
    const canTest = spec.key === "fastlaneexclude";   // this list can be tested: test:NAME keeps the rows that leave NAME alone
    const filter = h("input", { type: "text", class: "policy-filter", placeholder: canTest ? "Filter or test rows" : "Filter rows", title: canTest ? "Type text to keep the rows with it in any cell. test:NAME keeps the rows that stop Fast Lane narrowing that name. =name covers that name only; a name without = covers everything below it too." : "", "aria-label": "Filter rows", autocomplete: "off", spellcheck: "false" });
    const count = h("span", { class: "policy-count muted" }, "");
    const sizeSel = h("select", { "aria-label": "Rows per page" }, [25, 50, 100, 250, 500].map((n) => h("option", { value: String(n) }, n + " per page")));
    sizeSel.value = String(size);
    const mkBtn = (label, title) => h("button", { type: "button", class: "btn small", title, "aria-label": title }, label);
    const first = mkBtn("«", "First page"), prev = mkBtn("‹", "Previous page"), next = mkBtn("›", "Next page"), last = mkBtn("»", "Last page");
    const pageIn = h("input", { type: "number", min: "1", class: "policy-page", "aria-label": "Page number" });
    const pages = h("span", { class: "muted" }, "");
    const pager = h("span", { class: "policy-pager" }, first, prev, pageIn, pages, next, last);
    const bar = h("div", { class: "policy-bar" }, filter, count, h("span", { class: "grow" }), pager, sizeSel);
    const box = h("div", { class: "policy-box rows" }, ...(small ? [] : [bar]), wrap);
    bar.addEventListener("change", (e) => e.stopPropagation());   // the filter and paging controls are not settings
    const changed = () => tbl.dispatchEvent(new Event("change", { bubbles: true }));
    let testing = null;   // while the filter is a test: the name asked about
    const visible = () => {
      const raw = filter.value.trim();
      testing = null;
      const tm = canTest ? /^test:\s*(\S+)$/i.exec(raw) : null;
      if (tm) {
        const name = tm[1].toLowerCase().replace(/\.$/, "");
        testing = { name };
        return data.filter((r) => {
          const e = (r.v[0] || "").trim().toLowerCase().replace(/\.$/, "");
          if (e === "") return false;
          if (e[0] === "=") return e.slice(1) === name;
          return name === e || name.endsWith("." + e);
        });
      }
      const flt = parseFilter(raw);
      return flt.empty ? data : data.filter((r) => flt.match((w) => r.v.some((x) => x.toLowerCase().includes(w))));
    };
    const clearMarks = () => tbody.querySelectorAll(".drop-above, .drop-below").forEach((x) => x.classList.remove("drop-above", "drop-below"));
    const trOf = (row) => [...tbody.children].find((t) => t._row === row);
    const cells = (row) => row.v.map((x) => x.trim());
    const mark = (tr, row) => { tr.classList.toggle("incomplete", !!spec.mark(cells(row))); };

    function render(follow) {
      const vis = visible();
      const n = Math.max(1, Math.ceil(vis.length / size));
      if (follow) { const i = vis.indexOf(follow); if (i >= 0) page = Math.floor(i / size); }
      page = Math.min(Math.max(page, 0), n - 1);
      const from = page * size;
      tbody.replaceChildren(...vis.slice(from, from + size).map(mk));
      const filtered = vis.length !== data.length;
      count.textContent = vis.length
        ? `${from + 1}–${Math.min(from + size, vis.length)} of ${vis.length}${filtered ? ` (filtered from ${data.length})` : ""}`
        : (filtered ? `0 of ${data.length}` : "0 rows");
      pager.hidden = n < 2;
      pageIn.value = String(page + 1);
      pageIn.max = String(n);
      pages.textContent = "of " + n;
      first.disabled = prev.disabled = page === 0;
      next.disabled = last.disabled = page >= n - 1;
      empty.hidden = vis.length > 0;
      if (testing) {
        count.textContent += vis.length ? ` · ${testing.name} keeps all its addresses` : "";
        empty.textContent = vis.length ? "" : `${testing.name} is in no row, so Fast Lane narrows it.`;
        return;
      }
      empty.textContent = data.length ? "No rows match the filter." : (spec.empty || "No rows.") + " Right-click here ▸ Add row.";
    }
    function moveTo(row, target, after) {
      if (row === target) return;
      data.splice(data.indexOf(row), 1);
      const j = data.indexOf(target);
      data.splice(after ? j + 1 : j, 0, row);
      render(row);
      changed();
    }
    function mk(row) {
      const tr = h("tr", {});
      tr._row = row;
      const grip = h("span", { class: "grip-h", draggable: "true", title: "Drag to reorder", "aria-hidden": "true" }, "⋮⋮");
      tr.append(h("td", { class: "grip" }, h("span", { class: "rownum" }, String(data.indexOf(row) + 1)), grip));
      spec.cols.forEach((c, i) => {
        let inp;
        if (c.opts) {
          const opts = c.opts.includes(row.v[i]) || !row.v[i] ? c.opts : [...c.opts, row.v[i]];   // a value this list does not know is kept
          inp = h("select", { "aria-label": c.name }, opts.map((o) => h("option", { value: o }, o)));
          if (!row.v[i]) row.v[i] = c.opts[0];
          inp.value = row.v[i];
          inp.addEventListener("change", () => { row.v[i] = inp.value; mark(tr, row); });
        } else {
          inp = h("input", { type: "text", autocomplete: "off", spellcheck: "false", "aria-label": c.name, placeholder: c.ph || "" });
          inp.value = row.v[i] || "";
          inp.addEventListener("input", () => { row.v[i] = inp.value; mark(tr, row); });
        }
        tr.append(h("td", {}, inp));
      });
      grip.addEventListener("dragstart", (e) => {
        dragging = row;
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", "row"); e.dataTransfer.setDragImage(tr, 0, 0); } catch (x) { /* a browser without drag images */ }
        tr.classList.add("dragging");
      });
      grip.addEventListener("dragend", () => { dragging = null; tr.classList.remove("dragging"); clearMarks(); });
      tr.addEventListener("dragover", (e) => {
        if (!dragging || dragging === row) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const r = tr.getBoundingClientRect();
        clearMarks();
        tr.classList.add(e.clientY > r.top + r.height / 2 ? "drop-below" : "drop-above");
      });
      tr.addEventListener("drop", (e) => {
        if (!dragging || dragging === row) return;
        e.preventDefault();
        const below = tr.classList.contains("drop-below");
        clearMarks();
        const d = dragging;
        dragging = null;
        moveTo(d, row, below);
      });
      tr.addEventListener("contextmenu", (e) => rowMenu(menuFor(row))(e));
      tr.addEventListener("keydown", (e) => { if (e.key === "Escape" && row.fresh && isBlank(row)) { e.stopPropagation(); if (document.activeElement) document.activeElement.blur(); dropBlank(row); } });
      tr.addEventListener("focusout", () => setTimeout(() => { if (!tr.contains(document.activeElement)) dropBlank(row); }, 0));
      mark(tr, row);
      return tr;
    }
    // a row added with Add and left empty (Esc, or a click elsewhere) goes away again; a select counts as empty while it shows its first choice
    const isBlank = (row) => row.v.every((x, i) => (spec.cols[i].opts ? x === spec.cols[i].opts[0] : !x.trim()));
    function dropBlank(row) {
      if (!row.fresh || !data.includes(row) || !isBlank(row)) return false;
      const ae = document.activeElement, atr = ae && ae.closest ? ae.closest("tr") : null;
      const keep = atr && atr._row && atr._row !== row && tbody.contains(atr) ? { row: atr._row, col: [...atr.querySelectorAll("input, select")].indexOf(ae), a: ae.selectionStart, b: ae.selectionEnd } : null;
      data.splice(data.indexOf(row), 1);
      render();
      if (keep) { focusRow(keep.row, keep.col); const el = (trOf(keep.row) || {}).querySelectorAll ? trOf(keep.row).querySelectorAll("input, select")[keep.col] : null; try { if (el && keep.a != null) el.setSelectionRange(keep.a, keep.b); } catch (x) { /* a select */ } }
      return true;
    }
    function insert(vals, after) {
      for (const r of data.filter((x) => x.fresh && isBlank(x))) data.splice(data.indexOf(r), 1);
      if (after && !data.includes(after)) after = null;
      const row = { v: Array.from({ length: N }, (_, i) => vals[i] || ""), fresh: !vals.some((x) => x) };
      data.splice(after ? data.indexOf(after) + 1 : data.length, 0, row);
      filter.value = "";
      render(row);
      return row;
    }
    const focusRow = (row, col) => { const t = trOf(row); const el = t && t.querySelectorAll("input, select")[col || 0]; if (el) el.focus(); };
    // pasted rows: the cells separated by tabs, one row to a line (the lines of a spreadsheet), or one line of the list's own form
    const parseText = (txt) => txt.split(/\r?\n/).filter((l) => l.trim()).map((l) => (l.includes("\t") ? l.split("\t").map((x) => x.trim()) : spec.parse(l.trim())));
    async function paste(after) {
      let list = [];
      try { list = parseText(await navigator.clipboard.readText()); } catch (e) { /* no permission: the last copied row is used */ }
      if (!list.length && rowClips[spec.key]) list = [rowClips[spec.key]];
      if (!list.length) return;
      let at = after;
      for (const v of list) at = insert(v, at);
      changed();
    }
    function menuFor(row) {
      const vis = visible(), i = vis.indexOf(row), di = data.indexOf(row);
      return [
        ["Edit", () => focusRow(row, 0)],
        ["Copy", () => { rowClips[spec.key] = cells(row); try { navigator.clipboard.writeText(cells(row).join("\t")); } catch (e) { /* the row stays in the page's own clipboard */ } }],
        ["Paste", () => paste(row)],
        ["Add", () => focusRow(insert([], row), 0)],
        ...(i > 0 ? [["Move up", () => moveTo(row, vis[i - 1], false)]] : []),
        ...(i >= 0 && i < vis.length - 1 ? [["Move down", () => moveTo(row, vis[i + 1], true)]] : []),
        ...(di > 0 ? [["Move to top", () => moveTo(row, data[0], false)]] : []),
        ...(di < data.length - 1 ? [["Move to bottom", () => moveTo(row, data[data.length - 1], true)]] : []),
        ["Delete", () => { data.splice(data.indexOf(row), 1); render(); changed(); }, "danger"],
      ];
    }
    wrap.addEventListener("contextmenu", rowMenu([
      ["Add", () => focusRow(insert([], null), 0)],
      ["Paste", () => paste(data[data.length - 1])],
    ]));
    filter.addEventListener("input", () => { page = 0; render(); });
    sizeSel.addEventListener("change", () => { size = +sizeSel.value || 50; page = 0; render(); });
    first.addEventListener("click", () => { page = 0; render(); });
    prev.addEventListener("click", () => { page--; render(); });
    next.addEventListener("click", () => { page++; render(); });
    last.addEventListener("click", () => { page = 1e9; render(); });
    pageIn.addEventListener("change", () => { page = (parseInt(pageIn.value, 10) || 1) - 1; render(); });
    pageIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); pageIn.blur(); } });
    filter.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
    render();
    return {
      el: box,
      get: () => (spec.obj ? data.filter((r) => !spec.mark(cells(r))).map((r) => spec.obj(cells(r)))
        : data.flatMap((r) => (spec.mark(cells(r)) ? [] : spec.format(cells(r))))),
    };
  }

  // fallback servers: the rows of the table above (from the list and server_tls of a DNS section), and the list and server_tls to save
  const FB_CERT = ["Check", "Check against a name", "Don't check"];
  const fbRows = (d) => ((d || {}).fallback_servers || []).map((a) => ({ addr: a, ...(((d || {}).server_tls || {})[a] || {}) }));
  const fbMerge = (rows, old) => {
    const list = [], tls = {}, was = new Set((old || {}).fallback_servers || []), normal = new Set((old || {}).servers || []);
    // the table decides for the fallback servers; the settings of the other servers stay as they are
    for (const [k, v] of Object.entries((old || {}).server_tls || {})) if (!(was.has(k) && !normal.has(k))) tls[k] = v;
    for (const r of rows) for (const a of r.addr.split(/[\s,;]+/).filter(Boolean)) {
      list.push(a);
      if (r.cert === FB_CERT[2]) tls[a] = { insecure: true };
      else if (r.cert === FB_CERT[1] && r.name) tls[a] = { name: r.name.toLowerCase().replace(/\.$/, "") };
    }
    return { list, tls: Object.keys(tls).length ? tls : undefined };
  };
  // one value to a row, one row to a list entry (a row with several, separated by commas or spaces, is saved as several entries)
  const oneCol = (key, name, ph, empty) => ({
    key, empty, cols: [{ name, ph }],
    parse: (line) => [String(line).trim()],
    format: (c) => c[0].split(/[\s,]+/).filter(Boolean),
    mark: (c) => !c[0],
  });
  // the lists that are tables
  const ROW_TABLES = {
    // Sort list: "client network: preferred, preferred" (the client is "any" for every client); a line that is only a network is for every client
    sortlist: {
      key: "sortlist", empty: "No sort rules.",
      cols: [{ name: "Client network", ph: "blank = every client" }, { name: "Preferred networks, in order", ph: "10.1.0.0/16, 10.0.0.0/8" }],
      parse: (line) => {
        const t = line.trim(), m = /^any:/i.test(t) ? t.indexOf(":") : t.indexOf(": ");
        return m < 0 ? ["", t] : [t.slice(0, m).trim(), t.slice(m + 1).trim()];
      },
      format: (c) => (c[0] ? [c[0] + ": " + c[1].split(/[\s,]+/).filter(Boolean).join(", ")] : c[1].split(/[\s,]+/).filter(Boolean)),
      mark: (c) => !c[1],
    },
    // Family filter: "client network: no-ipv4" or "no-ipv6" ("any" for every client)
    familyfilter: {
      key: "familyfilter", empty: "No clients filtered.",
      cols: [{ name: "Client network", ph: "any" }, { name: "Leave out", opts: ["IPv4", "IPv6"] }],
      parse: (line) => {
        const t = line.trim(), m = t.indexOf(": "), w = m < 0 ? "" : t.slice(m + 1).trim().toLowerCase();
        return [m < 0 ? t : t.slice(0, m).trim(), w === "no-ipv4" ? "IPv4" : "IPv6"];
      },
      format: (c) => (c[0].trim() ? [c[0].trim() + ": no-" + c[1].toLowerCase()] : []),
      mark: (c) => !c[0].trim(),
    },
    servers: oneCol("servers", "Server", "10.0.0.53, 10.0.1.53:5353, tls://dns.example.com, https://dns.example.com/dns-query", "No servers."),
    // a fallback server and how its certificate is checked (tls:// and https:// only): a row is {addr, insecure, name}, and one
    // row may hold several addresses (the setting then goes to each); fbMerge writes the rows back
    fallback: {
      key: "fallback", empty: "No fallback servers.",
      cols: [{ name: "Fallback server", ph: "8.8.8.8, tls://dns.example.com" }, { name: "Certificate", opts: FB_CERT }, { name: "Check against name", ph: "host name" }],
      parse: (l) => (l && typeof l === "object" ? [l.addr || "", l.insecure ? FB_CERT[2] : l.name ? FB_CERT[1] : FB_CERT[0], l.name || ""] : [String(l).trim(), FB_CERT[0], ""]),
      obj: (c) => ({ addr: c[0].trim(), cert: c[1], name: c[2].trim() }),
      mark: (c) => !c[0].trim(),
    },
    bootstrap: oneCol("bootstrap", "Bootstrap server", "1.1.1.1", "No bootstrap servers: the servers given by IP address do it."),
    neighbors: oneCol("neighbors", "Neighbor IP address", "10.0.0.2", "No neighbors: multicast."),
    morevip4: oneCol("morevip4", "IPv4 address", "10.0.0.11", "No more IPv4 addresses."),
    morevip6: oneCol("morevip6", "IPv6 address", "2001:db8::11", "No more IPv6 addresses."),
    // a community string may contain commas: one string to a row, never split
    community: { ...oneCol("community", "Community string", "", "No community strings: SNMP is off."), format: (c) => [c[0]] },
    snmpacl: oneCol("snmpacl", "Address or network", "10.1.0.0/24, 192.0.2.5, 2001:db8::/32", "Nobody may ask."),
    metricsacl: oneCol("metricsacl", "Address or network", "10.1.0.0/24, 192.0.2.5, 2001:db8::/32", "Nobody may read /metrics."),
    allowdomains: oneCol("allowdomains", "Domain", "example.com", "No always-allowed names."),
    fastlaneexclude: oneCol("fastlaneexclude", "Domain", "example.com, or =www.example.com", "No names are left out."),
    allowedclients: oneCol("allowedclients", "Network", "10.0.0.0/8, 192.168.1.5, 2001:db8::/32", "No restriction: every client may use the proxy."),
    exempt: oneCol("exempt", "Network", "10.0.0.0/8", "Nobody is exempt."),
    // per-client limits: "192.168.1.5 50"
    limits: {
      key: "limits", empty: "No per-client limits.",
      cols: [{ name: "Client address or network", ph: "192.168.1.5" }, { name: "Queries per second", ph: "50" }],
      parse: (line) => { const f = line.trim().split(/\s+/); return [f[0] || "", f[1] || ""]; },
      format: (c) => [c[0] + " " + c[1]],
      mark: (c) => !c[0] || !c[1],
    },
    // per-domain limits: "*.example.com 100"
    domainlimits: {
      key: "domainlimits", empty: "No per-domain limits.",
      cols: [{ name: "Name or pattern", ph: "*.example.com" }, { name: "Queries per second", ph: "100" }],
      parse: (line) => { const f = line.trim().split(/\s+/); return [f[0] || "", f[1] || ""]; },
      format: (c) => [c[0] + " " + c[1]],
      mark: (c) => !c[0] || !c[1],
    },
    // probe queries: a name and a record type
    queries: {
      key: "queries", empty: "No probe queries.",
      cols: [{ name: "Name", ph: "example.com" }, { name: "Type", opts: ["A", "AAAA", "SOA", "NS", "MX", "TXT", "CNAME", "PTR", "SRV"] }],
      parse: (q) => (typeof q === "object" ? [q.name || "", (q.type || "A").toUpperCase()] : (() => { const f = String(q).trim().split(/\s+/); return [f[0] || "", (f[1] || "A").toUpperCase()]; })()),
      obj: (c) => ({ name: c[0], type: c[1] || "A" }),
      mark: (c) => !c[0],
    },
    // MCP access: "10.1.0.0/24" (read-only) or "10.1.1.50 rw"
    mcpacl: {
      key: "mcpacl", empty: "No sources allowed without a key.",
      cols: [{ name: "Address or network", ph: "10.1.1.50, 10.1.0.0/24" }, { name: "Access", opts: ["ro", "rw"] }],
      parse: (line) => { const f = String(line).trim().split(/\s+/); return [f[0] || "", (f[1] || "").toLowerCase() === "rw" ? "rw" : "ro"]; },
      format: (c) => c[0].split(/[\s,]+/).filter(Boolean).map((a) => a + (c[1] === "rw" ? " rw" : "")),
      mark: (c) => !c[0],
    },
    // single sign-on users: "alice@example.com rw"
    ldapservers: oneCol("ldapservers", "Server", "ldaps://dc1.example.lan:636", "No directory servers yet."),
    ssousers: {
      key: "ssousers", empty: "Nobody may sign in with single sign-on yet.",
      cols: [{ name: "E-mail address", ph: "alice@example.com" }, { name: "Access", opts: ["ro", "rw"] }, { name: "Provider", opts: ["any", "google", "microsoft", "oidc"] }],
      parse: (line) => {
        const f = line.trim().split(/\s+/);
        let level = "ro", prov = "any";
        for (const t of f.slice(1).map((x) => x.toLowerCase())) {
          if (["rw", "read-write", "readwrite", "admin"].includes(t)) level = "rw";
          else if (["ro", "read-only", "readonly", "read"].includes(t)) level = "ro";
          else if (t === "google") prov = "google";
          else if (["microsoft", "entra", "azure", "ms"].includes(t)) prov = "microsoft";
          else if (["oidc", "openid", "generic"].includes(t)) prov = "oidc";
          else if (["any", "both"].includes(t)) prov = "any";
        }
        return [f[0] || "", level, prov];
      },
      format: (c) => [c[0] + " " + (c[1] || "ro") + (c[2] && c[2] !== "any" ? " " + c[2] : "")],
      mark: (c) => !c[0],
    },
  };

  // Configure ▸ DNS ▸ Resolution ▸ Conditional Forwarding: the zone lists as a table, one zone to a row (List, Zone).
  // The rows with the same list name are that list; it is stored as one "name: zone, zone" line per list (forward_lists),
  // in the order the lists first appear and the zones in row order (the first zone of a list is the one an Internal server is
  // probed with when it has no probe domain of its own).
  let zoneClip = null;
  function zoneTable(lines) {
    const NAMES = ["List", "Zone"];
    const data = [];
    for (const line of lines || []) {
      const i = line.indexOf(":");
      if (i < 0) continue;
      const name = line.slice(0, i).trim(), zs = line.slice(i + 1).split(/[\s,;]+/).filter(Boolean);
      if (!zs.length) data.push({ v: [name, ""] });   // a list with no zone yet keeps its row
      for (const z of zs) data.push({ v: [name, z] });
    }
    let page = 0, size = 50, dragging = null;

    const tbody = h("tbody", {});
    const tbl = h("table", { class: "policy zones" },
      h("thead", {}, h("tr", {}, h("th", { "aria-label": "Row number and order" }, "#"), ...NAMES.map((n) => h("th", {}, n)))), tbody);
    const empty = h("div", { class: "policy-empty" }, "");
    const wrap = h("div", { class: "policy-wrap" }, tbl, empty);

    const filter = h("input", { type: "text", class: "policy-filter", placeholder: "Filter or test rows", title: "Type text to keep the rows with it in any cell. test:NAME keeps the zone that name falls in (the most specific one it is in) and says where it goes.", "aria-label": "Filter zone rows", autocomplete: "off", spellcheck: "false" });
    const count = h("span", { class: "policy-count muted" }, "");
    const sizeSel = h("select", { "aria-label": "Rows per page" }, [25, 50, 100, 250, 500].map((n) => h("option", { value: String(n) }, n + " per page")));
    sizeSel.value = String(size);
    const mkBtn = (label, title) => h("button", { type: "button", class: "btn small", title, "aria-label": title }, label);
    const first = mkBtn("«", "First page"), prev = mkBtn("‹", "Previous page"), next = mkBtn("›", "Next page"), last = mkBtn("»", "Last page");
    const pageIn = h("input", { type: "number", min: "1", class: "policy-page", "aria-label": "Page number" });
    const pages = h("span", { class: "muted" }, "");
    const pager = h("span", { class: "policy-pager" }, first, prev, pageIn, pages, next, last);
    const bar = h("div", { class: "policy-bar" }, filter, count, h("span", { class: "grow" }), pager, sizeSel);
    const box = h("div", { class: "policy-box" }, bar, wrap);
    bar.addEventListener("change", (e) => e.stopPropagation());   // the filter and paging controls are not settings

    const changed = () => tbl.dispatchEvent(new Event("change", { bubbles: true }));
    const zoneOf = (cell) => cell.trim().toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
    const inZone = (zone, name) => zone !== "" && (name === zone || name.endsWith("." + zone));
    let testing = null;   // while the filter is a test: the name asked about, and the row that decides it
    const visible = () => {
      const raw = filter.value.trim();
      const tm = /^test:\s*(\S+)$/i.exec(raw);
      testing = null;
      if (tm) {
        const name = tm[1].toLowerCase().replace(/\.$/, "");
        const covers = data.filter((r) => inZone(zoneOf(r.v[1]), name));
        const win = covers.reduce((b, r) => (!b || zoneOf(r.v[1]).length > zoneOf(b.v[1]).length ? r : b), null);
        // only the zone that decides is kept (every row of it: the same zone may be in several lists), not the wider zones above it
        const rows = win ? covers.filter((r) => zoneOf(r.v[1]) === zoneOf(win.v[1])) : [];
        testing = { name, win, lists: [...new Set(rows.map((r) => r.v[0].trim().toLowerCase() || "?"))] };
        return rows;
      }
      const flt = parseFilter(raw);
      return flt.empty ? data : data.filter((r) => flt.match((w) => r.v.some((x) => x.toLowerCase().includes(w))));
    };
    const mark = (tr, row) => { tr.classList.toggle("incomplete", !row.v[0].trim() && !!row.v[1].trim()); };
    const copyText = (vals) => vals.join("\t");
    // pasted rows: "list <tab> zone", or just a zone (it goes in the list of the row pasted below)
    const parseText = (txt, dflt) => txt.split(/\r?\n/).map((l) => l.split("\t").map((x) => x.trim())).filter((c) => c.some(Boolean))
      .map((c) => (c.length > 1 ? [c[0], c[1]] : [dflt, c[0]]));
    const clearMarks = () => tbody.querySelectorAll(".drop-above, .drop-below").forEach((x) => x.classList.remove("drop-above", "drop-below"));
    const trOf = (row) => [...tbody.children].find((t) => t._row === row);

    function render(follow) {
      const vis = visible();
      const n = Math.max(1, Math.ceil(vis.length / size));
      if (follow) { const i = vis.indexOf(follow); if (i >= 0) page = Math.floor(i / size); }
      page = Math.min(Math.max(page, 0), n - 1);
      const from = page * size;
      tbody.replaceChildren(...vis.slice(from, from + size).map(mk));
      const filtered = vis.length !== data.length;
      count.textContent = vis.length
        ? `${from + 1}–${Math.min(from + size, vis.length)} of ${vis.length}${filtered ? ` (filtered from ${data.length})` : ""}`
        : (filtered ? `0 of ${data.length}` : "0 rows");
      pager.hidden = n < 2;
      pageIn.value = String(page + 1);
      pageIn.max = String(n);
      pages.textContent = "of " + n;
      first.disabled = prev.disabled = page === 0;
      next.disabled = last.disabled = page >= n - 1;
      empty.hidden = vis.length > 0;
      if (testing && testing.win) count.textContent += ` · ${testing.name} goes to the servers of ${zoneOf(testing.win.v[1])} (list ${testing.lists.join(", ")}), the most specific zone it is in`;
      empty.textContent = testing ? (vis.length ? "" : `${testing.name} is in none of these zones, so it goes to the general servers.`) : data.length ? "No rows match the filter." : "No rows. Right-click here ▸ Add row.";
    }

    function moveTo(row, target, after) {
      if (row === target) return;
      data.splice(data.indexOf(row), 1);
      const j = data.indexOf(target);
      data.splice(after ? j + 1 : j, 0, row);
      render(row);
      changed();
    }
    function mk(row) {
      const tr = h("tr", {});
      tr._row = row;
      const grip = h("span", { class: "grip-h", draggable: "true", title: "Drag to reorder", "aria-hidden": "true" }, "⋮⋮");
      tr.append(h("td", { class: "grip" }, h("span", { class: "rownum" }, String(data.indexOf(row) + 1)), grip));
      for (let i = 0; i < 2; i++) {
        const inp = h("input", { type: "text", autocomplete: "off", spellcheck: "false", "aria-label": NAMES[i], placeholder: i ? "corp.example" : "corp" });
        inp.value = row.v[i] || "";
        inp.addEventListener("input", () => { row.v[i] = inp.value; mark(tr, row); });
        tr.append(h("td", {}, inp));
      }
      grip.addEventListener("dragstart", (e) => {
        dragging = row;
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", "zone-row"); e.dataTransfer.setDragImage(tr, 0, 0); } catch (x) { /* a browser without drag images */ }
        tr.classList.add("dragging");
      });
      grip.addEventListener("dragend", () => { dragging = null; tr.classList.remove("dragging"); clearMarks(); });
      tr.addEventListener("dragover", (e) => {
        if (!dragging || dragging === row) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const r = tr.getBoundingClientRect();
        clearMarks();
        tr.classList.add(e.clientY > r.top + r.height / 2 ? "drop-below" : "drop-above");
      });
      tr.addEventListener("drop", (e) => {
        if (!dragging || dragging === row) return;
        e.preventDefault();
        const below = tr.classList.contains("drop-below");
        clearMarks();
        const d = dragging;
        dragging = null;
        moveTo(d, row, below);
      });
      tr.addEventListener("contextmenu", (e) => rowMenu(menuFor(row))(e));
      mark(tr, row);
      return tr;
    }
    // add a row after `after` (the end when none); the filter is cleared so the new row shows
    function insert(vals, after) {
      const row = { v: [vals[0] || "", vals[1] || ""] };
      data.splice(after ? data.indexOf(after) + 1 : data.length, 0, row);
      filter.value = "";
      render(row);
      return row;
    }
    const focusRow = (row, col) => { const t = trOf(row); if (t) t.querySelectorAll("input")[col || 0].focus(); };
    const listOf = (row) => (row ? row.v[0] : (data.length ? data[data.length - 1].v[0] : ""));
    async function paste(after) {
      let list = [];
      try { list = parseText(await navigator.clipboard.readText(), listOf(after)); } catch (e) { /* no permission: the last copied row is used */ }
      if (!list.length && zoneClip) list = [zoneClip];
      if (!list.length) return;
      let at = after;
      for (const v of list) at = insert(v, at);
      changed();
    }
    function menuFor(row) {
      const vis = visible(), i = vis.indexOf(row), di = data.indexOf(row);
      return [
        ["Edit", () => focusRow(row, 1)],
        ["Copy", () => { zoneClip = row.v.map((x) => x.trim()); try { navigator.clipboard.writeText(copyText(zoneClip)); } catch (e) { /* the row stays in the page's own clipboard */ } }],
        ["Paste", () => paste(row)],
        ["Add", () => focusRow(insert([row.v[0], ""], row), 1)],
        ...(i > 0 ? [["Move up", () => moveTo(row, vis[i - 1], false)]] : []),
        ...(i >= 0 && i < vis.length - 1 ? [["Move down", () => moveTo(row, vis[i + 1], true)]] : []),
        ...(di > 0 ? [["Move to top", () => moveTo(row, data[0], false)]] : []),
        ...(di < data.length - 1 ? [["Move to bottom", () => moveTo(row, data[data.length - 1], true)]] : []),
        ["Delete", () => { data.splice(data.indexOf(row), 1); render(); changed(); }, "danger"],
      ];
    }
    wrap.addEventListener("contextmenu", rowMenu([
      ["Add", () => focusRow(insert([listOf(null), ""], null), listOf(null) ? 1 : 0)],
      ["Paste", () => paste(data[data.length - 1])],
    ]));

    filter.addEventListener("input", () => { page = 0; render(); });
    sizeSel.addEventListener("change", () => { size = +sizeSel.value || 50; page = 0; render(); });
    first.addEventListener("click", () => { page = 0; render(); });
    prev.addEventListener("click", () => { page--; render(); });
    next.addEventListener("click", () => { page++; render(); });
    last.addEventListener("click", () => { page = 1e9; render(); });
    pageIn.addEventListener("change", () => { page = (parseInt(pageIn.value, 10) || 1) - 1; render(); });
    pageIn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); pageIn.blur(); } });
    filter.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });
    render();
    return {
      el: box,
      // the rows with the same list name are one list, "name: zone, zone"; a row with no list name is not saved (it is marked)
      get: () => {
        const order = [], by = new Map();
        for (const r of data) {
          const n = r.v[0].trim().toLowerCase();
          if (!n) continue;
          if (!by.has(n)) { by.set(n, []); order.push(n); }
          const z = r.v[1].trim();
          if (z) by.get(n).push(z);
        }
        return order.map((n) => n + ": " + by.get(n).join(", "));
      },
    };
  }

  // Build inputs for one object; returns {el, get()} where get() reads values back with types.
  // With asCards, every {section} spec starts a card of its own (title in the header, optional note above the fields).
  // the gateway keys everybody knows, and the shortest key not called short (keep in step with gkey.go)
  const WELL_KNOWN_KEYS = ["", "dnsdir", "dgw", "ddgw", "change-me", "changeme", "secret", "password", "key", "test", "default"];
  const isWeakKey = (k) => k.length < 12 || WELL_KNOWN_KEYS.includes(k.trim().toLowerCase());

  // A small eye (struck through while the value is shown), drawn with DOM calls: no innerHTML.
  function eyeIcon(struck) {
    const NS = "http://www.w3.org/2000/svg";
    const el = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
    const svg = el("svg", { viewBox: "0 0 24 24", width: "14", height: "14", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" });
    svg.append(el("path", { d: "M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z" }), el("circle", { cx: "12", cy: "12", r: "3" }));
    if (struck) svg.append(el("path", { d: "M3 3l18 18" }));
    return svg;
  }
  // a password box with an eye beside it: click to read the value, click again to hide it
  function revealBox(inp) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "reveal"; b.title = "Show";
    b.append(eyeIcon(false));
    b.setAttribute("aria-pressed", "false");
    b.setAttribute("aria-label", "Show " + (inp.getAttribute("aria-label") || "value"));
    b.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      const on = inp.type === "password";
      inp.type = on ? "text" : "password";
      b.title = on ? "Hide" : "Show";
      b.replaceChildren(eyeIcon(on));
      b.setAttribute("aria-pressed", String(on));
    });
    const wrap = document.createElement("span");
    wrap.className = "reveal-wrap";
    wrap.append(inp, b);
    return wrap;
  }
  const MCP_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
  function randomKey() {
    const b = new Uint8Array(32);
    crypto.getRandomValues(b);
    return "dnsdir_" + btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function dialog(title, body) {
    const d = h("dialog", { class: "cv-dialog", "aria-label": title });
    const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
    d.addEventListener("close", () => d.remove());
    d.append(h("h2", {}, title), ...body(close));
    root.append(d);
    d.showModal();
    return d;
  }
  // The MCP keys (Configure ▸ Monitoring ▸ MCP): a name, ro or rw, and the key (kept, so Show can display it again; an old key has
  // only its hash).  Add key makes a random key here, shows it, and sends it with the next save.  A change is a "change" event,
  // so the page saves it like any other field.
  function mcpKeysEditor(list) {
    const keys = (list || []).map((k) => ({ ...k }));
    const el = h("div", { class: "mcpkeys" });
    const changed = () => { draw(); el.dispatchEvent(new Event("change", { bubbles: true })); };
    const NAME_RE = MCP_NAME_RE;
    const day = (t) => (t ? new Date(t * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : "");
    const shown = (k) => !!k.key && k.key !== "(hidden)";   // a key made before keys were kept has a hash only; a read-only account is not given it
    // a new key under the same name and access: whatever used the old one is refused from the next save
    function replaceKey(k) {
      if (!confirm("Replace the key " + k.name + "?\n\nWhatever uses the old key can no longer connect to /mcp.")) return;
      const key = randomKey();
      k.key = key; delete k.hash; k.created = Math.floor(Date.now() / 1000);
      changed();
    }
    // the same look as the address list above (rowTable): a numbered table, edited in place, right-click for the rest
    function draw() {
      const tbody = h("tbody", {}, keys.map((k, i) => {
        const name = h("input", { type: "text", autocomplete: "off", spellcheck: "false", maxlength: "40", "aria-label": "Name", value: k.name,
          title: "Who or what holds the key; renaming it does not change the key" });
        name.addEventListener("change", (ev) => {
          const n = name.value.trim();
          if (!NAME_RE.test(n) || keys.some((x) => x !== k && x.name.toLowerCase() === n.toLowerCase())) { ev.stopPropagation(); name.value = k.name; return; }   // not saved: the old name comes back
          k.name = n;
        });
        const acc = h("select", { "aria-label": "Access of " + k.name }, ["ro", "rw"].map((a) => h("option", { value: a }, a)));
        acc.value = k.access || "ro";
        acc.addEventListener("change", () => { k.access = acc.value; });
        // the key in a password box like every other secret with an eye beside it; an old key has none to show
        const keyIn = h("input", { type: shown(k) ? "password" : "text", readonly: true, autocomplete: "off", spellcheck: "false", "aria-label": "Key of " + k.name, class: "mono",
          value: shown(k) ? k.key : k.key || "", placeholder: "not kept: Replace key" });
        const tr = h("tr", {},
          h("td", { class: "grip" }, h("span", { class: "rownum" }, String(i + 1))),
          h("td", {}, name),
          h("td", {}, acc),
          h("td", { class: "ctext" }, day(k.created)),
          h("td", {}, shown(k) ? revealBox(keyIn) : keyIn));
        tr.addEventListener("contextmenu", rowMenu([
          ["Add key", addKey],
          ["Copy key", () => { try { navigator.clipboard.writeText(k.key); } catch (_) { /* nothing to copy to */ } }, "", null, shown(k) ? "" : "No key is kept for this row: Replace key"],
          ["Replace key", () => replaceKey(k)],
          ["Delete", () => { if (confirm("Delete the key " + k.name + "?\n\nWhatever uses it can no longer connect to /mcp.")) { keys.splice(keys.indexOf(k), 1); changed(); } }, "danger"],
        ]));
        return tr;
      }));
      const tbl = h("table", { class: "policy zones rows mcpkeytab" },
        h("thead", {}, h("tr", {}, h("th", { "aria-label": "Row number" }, "#"), h("th", {}, "Name"), h("th", {}, "Access"), h("th", {}, "Added"), h("th", {}, "Key"))), tbody);
      const empty = h("div", { class: "policy-empty" }, "No keys: only the sources above may use /mcp. Right-click here ▸ Add key.");
      empty.hidden = keys.length > 0;
      const wrap = h("div", { class: "policy-wrap" }, tbl, empty);
      wrap.addEventListener("contextmenu", (e) => { if (!e.target.closest("tbody tr")) rowMenu([["Add key", addKey]])(e); });
      clear(el).append(h("div", { class: "policy-box rows wide" }, wrap));
    }
    function addKey() {
      const name = h("input", { type: "text", autocomplete: "off", spellcheck: "false", maxlength: "40", placeholder: "e.g. laptop, claude-ops", "aria-label": "Name" });
      const access = h("select", { "aria-label": "Access" }, h("option", { value: "ro" }, "ro — read only"), h("option", { value: "rw" }, "rw — read and change"));
      const err = h("div", { "aria-live": "polite" });
      dialog("Add an MCP key", (close) => [h("form", { onsubmit: (ev) => {
        ev.preventDefault();
        const n = name.value.trim();
        if (!NAME_RE.test(n)) { errorBox(err, "Give it a name of up to 40 letters, digits, dots, dashes and underscores: who or what will hold it."); return; }
        if (keys.some((k) => k.name.toLowerCase() === n.toLowerCase())) { errorBox(err, "There is already a key named " + n + "."); return; }
        const key = randomKey();
        const entry = { name: n, access: access.value, key, created: Math.floor(Date.now() / 1000) };
        keys.push(entry);
        close();
        changed();
      } },
      h("label", { class: "f wide" }, "Name", name, h("span", { class: "hint" }, "Who or what holds the key. Its changes are logged and kept in the configuration history as mcp:NAME@ADDRESS.")),
      h("label", { class: "f wide" }, "Access", access),
      err,
      h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, "Create key"), h("button", { class: "btn", type: "button", onclick: close }, "Cancel")))]);
      name.focus();
    }
    draw();
    return { el, get: () => keys.map((k) => (k.key ? { name: k.name, access: k.access || "ro", key: k.key, created: k.created } : { name: k.name, access: k.access || "ro", hash: k.hash, created: k.created })) };
  }

  // the range under a number field, with its default, on one line: "10 to 600 s. Default 30."
  function rangeText(f) {
    if (f.t !== "int" && f.t !== "float") return "";
    const u = f.unit ? " " + f.unit : "";
    const r = f.range ? f.range : f.min != null && f.max != null ? f.min + " to " + f.max + u : f.min != null ? f.min + " or more" + u : f.max != null ? "up to " + f.max + u : "";
    const d = f.def != null ? "Default " + f.def + "." : "";
    return [r ? r + "." : "", d].filter(Boolean).join(" ");
  }
  function fieldset(specs, obj, asCards) {
    const getters = {};
    let grid = h("div", { class: "grid" });
    const wrap = asCards ? h("div", {}) : grid;
    for (const f of specs) {
      if (f.section) {
        if (!asCards) { // a heading inside the one grid
          grid.append(h("div", { class: "fsec" }, h("h3", {}, tc(f.section)), f.note ? h("p", { class: "hint nomargin" }, f.note) : null));
          continue;
        }
        grid = h("div", { class: f.cols === 3 ? "grid c3" : "grid" });
        wrap.append(h("div", { class: "card" }, f.hdr === "blockpause" ? h("header", { class: "bar" }, h("h2", {}, tc(f.section)), h("span", { class: "grow" }), blockPauseButton()) : h("header", {}, h("h2", {}, tc(f.section))),
          h("div", { class: "body" }, f.note ? h("p", { class: "hint" }, f.note) : null, grid)));
        continue;
      }
      if (f.br) { grid.append(h("div", { class: "fbreak" })); continue; }   // the next field starts a new row
      const v = obj[f.k];
      let input, get;
      if (f.t === "bool") {
        input = h("input", { type: "checkbox", checked: !!v });
        get = () => input.checked;
        grid.append(h("label", { class: "f check" }, input, f.l, sharedTag(f)));
        getters[f.k] = get;
        continue;
      }
      if (f.t === "zones") {
        const zt = zoneTable(v || []);
        getters[f.k] = zt.get;
        grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), zt.el,
          h("span", { class: "hint" }, "One zone to a row; the rows with the same list name are that list. A zone covers itself and every name below it. Give servers their lists on the Topology page. Type test:NAME in the filter to see which zone a name falls in.")));
        continue;
      }
      if (f.t === "rows") {
        const rt = rowTable(ROW_TABLES[f.rows], f.rows === "fallback" ? fbRows(obj) : v || []);
        getters[f.k] = rt.get;
        grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), rt.el, f.hint ? h("span", { class: "hint" }, f.hint) : null));
        continue;
      }
      if (f.t === "mcpkeys") {
        const mk = mcpKeysEditor(v || []);
        getters[f.k] = mk.get;
        grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), mk.el));   // what keys are and do is in the help, like the address list above
        continue;
      }
      if (f.t === "blocklists") {
        const bl = blockListsEditor(v || []);
        getters[f.k] = bl.get;
        grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), bl.el));
        continue;
      }
      if (f.t === "policy") {
        const pol = policyTable(v || []);
        getters[f.k] = pol.get;
        grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), pol.el));
        continue;
      }
      if (f.t === "select") {
        input = h("select", {}, f.options.map((o) => h("option", { value: o, selected: o === v }, o)));
        get = () => input.value;
      } else if (f.t === "list" || f.t === "queries") {
        const lines = f.t === "queries" ? (v || []).map((q) => q.name + " " + q.type) : (v || []);
        input = h("textarea", { rows: 3, spellcheck: "false" });
        input.value = lines.join("\n");
        get = () => {
          const ls = input.value.split("\n").map((s) => s.trim()).filter(Boolean);
          if (f.t === "list") return ls;
          return ls.map((s) => { const p = s.split(/\s+/); return { name: p[0], type: (p[1] || "A").toUpperCase() }; });
        };
      } else if (f.t === "secret") {
        input = h("input", { type: "password", autocomplete: "new-password", spellcheck: "false" });
        input.value = v == null ? "" : v;
        get = () => (f.raw ? input.value : input.value.trim());   // raw: kept exactly as typed
      } else if (f.t === "port") {
        // a listen address kept as ":53853" in the file is shown as the port alone; one with a host in front is shown as it is
        input = h("input", { type: "text", inputmode: "numeric", autocomplete: "off", spellcheck: "false" });
        input.value = v == null || v === "" ? (f.def || "") : String(v).replace(/^:(\d+)$/, "$1");
        get = () => { const t = input.value.trim(); return /^\d+$/.test(t) ? ":" + t : t; };
      } else if (f.t === "int" || f.t === "float") {
        input = h("input", { type: "number", step: f.t === "float" ? "any" : "1", min: f.min, max: f.max });
        input.value = v == null || v === "" || (v === 0 && f.def != null && (f.min > 0 || f.zeroDef)) ? (f.def == null ? "" : f.def) : v;   // empty or "the default" is shown as the default itself
        get = () => (input.value === "" ? 0 : Number(input.value));
      } else {
        input = h("input", { type: "text", autocomplete: "off", spellcheck: "false" });
        input.value = v == null ? "" : v;
        get = () => input.value.trim();
      }
      getters[f.k] = get;
      // a well-known or short gateway key: a few words of red text beside the field, no more (it follows what is typed)
      const weak = f.weakKey ? h("span", { class: "hint weak-key" }) : null;
      if (weak) {
        const upd = () => { weak.textContent = isWeakKey(input.value) ? "Well known or short: anyone on the network can take over this gateway." : ""; };
        input.addEventListener("input", upd); upd();
      }
      grid.append(h("label", { class: "f" + (f.wide ? " wide" : "") + (f.brk ? " brk" : "") }, h("span", {}, f.l, sharedTag(f)), input, (f.hint || rangeText(f)) ? h("span", { class: "hint" }, [f.hint, rangeText(f)].filter(Boolean).join(" ")) : null, weak));
    }
    return { el: wrap, get: () => Object.fromEntries(Object.entries(getters).map(([k, g]) => [k, g()])) };
  }

  // Configure ▸ General, Gateway groups, DNS proxy, Web GUI and Cluster: one page each, all made from the one form
  // (every page shows its own panel and saves through the same call).

  // Configure ▸ Alerts: where alerts are sent, and the rules.  The rules come from the node (its catalog), the settings go back
  // in the dns.alerts block; only a rule that was touched is written out in full, so the others keep following the defaults.
  const ALERT_FIX = { recheck: "Check the upstream servers now", flush_cache: "Empty the answer cache", restart_dns: "Restart the DNS listeners", renew_certificate: "Renew the automatic certificate" };
  const alertsForm = (acfg) => {
    acfg = acfg || {};
    const saved = acfg.rules || {}, dirty = new Set(), rows = {};
    const webhook = h("input", { type: "text", value: acfg.webhook || "", placeholder: "https://hooks.example.com/…", spellcheck: "false", autocomplete: "off", "aria-label": "Webhook address" });
    const repeat = h("input", { type: "number", min: "0", max: "720", value: String(acfg.repeat_hours || 0), "aria-label": "Repeat every (hours)" });
    const testOut = h("span", { class: "hint" });
    const test = h("button", { type: "button", class: "btn", onclick: async () => {
      testOut.textContent = "Sending…";
      try { await api("POST", "/api/alerts/test", {}); testOut.textContent = "The webhook took the message."; } catch (e) { testOut.textContent = "Not sent: " + e.message; }
    } }, "Send test");
    const rulesBox = h("div", {});
    const num = (v, max) => h("input", { type: "number", min: "0", max: String(max || 100000), step: "any", value: String(v), class: "arule-n" });
    const sel = (opts, v) => h("select", {}, opts.map(([k, l]) => h("option", { value: k, selected: k === v }, l)));
    async function fill() {
      let rules;
      try { rules = (await api("GET", "/api/alerts")).data.rules; } catch (e) { clear(rulesBox).append(h("div", { class: "hint" }, "The rules could not be read from this node: " + e.message)); return; }
      const tbody = h("tbody", {});
      const GROUPS = [["dns", "DNS servers"], ["ntp", "NTP"], ["gateways", "Gateways"], ["stats", "Traffic"], ["cfg", "Certificates and backups"], ["host", "Host"]];
      const groupOf = (r) => (r.go === "cfg_web" || r.go === "cfg_backup" ? "cfg" : r.go || "host");
      const unitSpan = (t) => h("span", { class: "arule-u" }, t);
      const cell = (...k) => h("td", {}, h("div", { class: "arule-c" }, ...k));
      const dash = () => h("td", {}, h("span", { class: "muted", "aria-label": "Not used" }, "–"));
      for (const [gk, gname] of GROUPS) {
        const list = rules.filter((r) => groupOf(r) === gk);
        if (!list.length) continue;
        tbody.append(h("tr", { class: "agroup" }, h("th", { colspan: "7", scope: "colgroup" }, gname)));
        for (const r of list) {
          const c = { en: h("input", { type: "checkbox", checked: r.enabled, "aria-label": "On: " + r.title }), sev: sel([["info", "Info"], ["warning", "Warning"], ["critical", "Critical"]], r.severity_now),
            clearMode: sel([["checks", "checks"], ["minutes", "min"]], r.clear_mode), clear: num(r.clear) };
          c.sev.setAttribute("aria-label", "Severity: " + r.title); c.clear.setAttribute("aria-label", "Clear after: " + r.title);
          c.clearMode.setAttribute("aria-label", "Clear after, counted in: " + r.title);
          c.sev.className = "arule-sev";
          const sevSync = () => { c.sev.dataset.sev = c.sev.value; };
          c.sev.addEventListener("change", sevSync); sevSync();
          let when, thr, forc;
          if (r.kind === "updown") {
            c.mode = sel([["in_a_row", "Checks in a row"], ["minutes", "Minutes down"], ["m_of_n", "Checks of last"]], r.mode);
            c.mode.setAttribute("aria-label", "Alert when: " + r.title);
            c.after = num(r.after); c.of = num(r.of, 100);
            c.after.setAttribute("aria-label", "Threshold: " + r.title); c.of.setAttribute("aria-label", "Of the last checks: " + r.title);
            const ofBox = h("span", { class: "arule-c" }, unitSpan("of"), c.of);
            const unit = unitSpan("");
            const sync = () => { ofBox.hidden = c.mode.value !== "m_of_n"; unit.textContent = c.mode.value === "minutes" ? "min" : "checks"; };
            c.mode.addEventListener("change", sync); sync();
            when = cell(c.mode); thr = cell(c.after, ofBox, unit); forc = dash();
          } else {
            c.thr = num(r.threshold_now); c.forMin = num(r.for_minutes_now, 10080);
            c.thr.setAttribute("aria-label", "Threshold: " + r.title); c.forMin.setAttribute("aria-label", "For minutes: " + r.title);
            when = h("td", {}, h("span", { class: "arule-dir" }, r.below ? "Value below" : "Value above")); thr = cell(c.thr, unitSpan(r.unit)); forc = cell(c.forMin, unitSpan("min"));
          }
          const tr = h("tr", { "data-rule": r.id }, h("td", { class: "arule-on" }, c.en),
            h("td", {}, h("div", { class: "arule-t" }, r.title), h("div", { class: "muted small" }, r.subject ? "One alert per " + r.subject : "This node")),
            h("td", {}, c.sev), when, thr, forc, cell(c.clear, c.clearMode));
          const offSync = () => tr.classList.toggle("off", !c.en.checked);
          c.en.addEventListener("change", offSync); offSync();
          tr.addEventListener("change", () => dirty.add(r.id));
          rows[r.id] = { r, c };
          tbody.append(tr);
        }
      }
      const cols = ["2.4rem", "", "8.6rem", "10.5rem", "12.5rem", "6rem", "11rem"];
      clear(rulesBox).append(h("div", { class: "scroll" }, h("table", { class: "arules" },
        h("colgroup", {}, cols.map((w) => h("col", w ? { class: "w-" + w.replace(".", "_") } : {}))),
        h("thead", {}, h("tr", {}, ["On", "Rule", "Severity", "Alert when", "Threshold", "For", "Clear after"].map((x) => h("th", {}, x)))), tbody)));
      if (state.alertRule && rows[state.alertRule]) {
        const tr = rulesBox.querySelector('tr[data-rule="' + state.alertRule + '"]');
        if (tr) { tr.classList.add("flash"); tr.scrollIntoView({ block: "center" }); }
      }
      state.alertRule = null;
    }
    fill();
    const ruleOf = (id) => {
      const { r, c } = rows[id];
      const o = { enabled: c.en.checked, severity: c.sev.value, clear_mode: c.clearMode.value, clear: Number(c.clear.value) };
      if (r.kind === "updown") { o.mode = c.mode.value; o.after = Number(c.after.value); if (o.mode === "m_of_n") o.of = Number(c.of.value); }
      else { o.threshold = Number(c.thr.value); o.for_minutes = Number(c.forMin.value); }
      return o;
    };
    return {
      el: h("div", {},
        h("div", { class: "grid" }, h("label", { class: "f wide" }, "Webhook address", webhook), h("label", { class: "f" }, "Repeat every (hours)", repeat)),
        h("div", { class: "toolbar" }, test, testOut), rulesBox),
      get() {
        const rules = {};
        for (const [id, old] of Object.entries(saved)) if (!dirty.has(id)) rules[id] = old;
        for (const id of dirty) if (rows[id]) rules[id] = ruleOf(id);
        const a = {};
        if (webhook.value.trim()) a.webhook = webhook.value.trim();
        if (Number(repeat.value) > 0) a.repeat_hours = Number(repeat.value);
        if (Object.keys(rules).length) a.rules = rules;
        return Object.keys(a).length ? a : undefined;
      },
    };
  };


  // Configure ▸ Backup: three cards.  The servers are the shared settings (the dns.backup block); when backups run is a
  // Scheduler task (action "backup"), shown and created from the first card.  There is no archive password (since v592):
  // an old one in the settings is kept as it is, to open the archives it made.  The status and the restore
  // are those of the node picked in the top bar.  Every explanation is in the help.
  // the task the "Schedule daily backups" button adds (02:30 UTC; each node at its own time within five minutes)
  const BACKUP_TASK = { id: "backup", name: "Back up every node", action: "backup", freq: "daily", at: "02:30", until: "02:35" };
  // the columns of the table of backup servers (the server entries are part of the same shared block)
  const BACKUP_COLS = [
    ["name", "Name", "text", "Backup 1"], ["host", "Server", "text", "backup.example.com"], ["port", "Port", "int", "22"],
    ["user", "User", "text", "dnsdir"], ["dir", "Directory", "text", "backups/dns"], ["keep", "Keep", "int", "14"],
  ];
  // setSchedule(list) tells the config page the Scheduler's task list changed, so its next save carries the new one
  const backupForm = (bcfg, setSchedule) => {
    bcfg = bcfg || {};
    const notSetting = (el) => { el.addEventListener("change", (e) => e.stopPropagation()); return el; };
    const at = (u) => (u ? new Date(u * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "never");
    const bytes = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " kB");
    let last = null;   // the last /api/backup answer

    // ── Schedule: when this node last backed up and will next; the buttons under it ──
    const lastEl = h("dd", {}, "");
    const nextEl = h("dd", {}, "");
    const runBtn = h("button", { type: "button", class: "btn" }, "Back up now");
    const runErr = h("span", { class: "bad-text small" });
    runBtn.addEventListener("click", async () => {
      runBtn.disabled = true; runErr.textContent = "";
      try { await api("POST", "/api/backup/run", {}); start(); show(); } catch (e) { runBtn.disabled = false; runErr.textContent = e.message; }
    });
    const toSched = h("button", { type: "button", class: "btn" }, "Open Scheduler");
    toSched.addEventListener("click", () => selectTab("scheduler"));
    const addTask = h("button", { type: "button", class: "btn", hidden: true }, "Schedule daily backups");
    addTask.addEventListener("click", async () => {
      addTask.disabled = true; addTask.textContent = "Scheduling…"; runErr.textContent = "";
      try {
        await api("POST", "/api/schedule/task", { task: BACKUP_TASK });
        try { const c = await api("GET", "/api/config"); if (setSchedule) setSchedule(c.config.dns.schedule); } catch (_) { /* the next load reads it */ }
        show();
      } catch (e) { runErr.textContent = e.message; }
      finally { addTask.disabled = false; addTask.textContent = "Schedule daily backups"; }
    });
    async function showWhen() {
      let tasks;
      try { tasks = ((await api("GET", "/api/schedule")).data.tasks || []).filter((t) => t.action === "backup"); } catch (_) { return; }
      const on = tasks.filter((t) => !t.disabled && t.applies);
      const next = on.map((t) => t.next_run).filter(Boolean).sort((a, b) => a - b)[0];
      clear(nextEl).append(on.length ? at(next) + " · " + on.map((t) => t.describe).join("; ")
        : h("span", { class: "bad-text" }, tasks.length ? "Not scheduled (the task is off)" : "Not scheduled"));
      addTask.hidden = tasks.length > 0;
    }
    const schedule = section("Schedule",
      h("dl", { class: "kv" }, h("dt", {}, "Last backup"), lastEl, h("dt", {}, "Next backup"), nextEl),
      h("div", { class: "toolbar nomargin" }, runBtn, addTask, toSched, runErr));
    // ── Servers: one row per server with its status under it; click a row to pick it, the toolbar acts on that one ──
    const initial = (bcfg.targets || []).slice();
    if (bcfg.host || bcfg.user || bcfg.dir) initial.unshift({ host: bcfg.host, port: bcfg.port, user: bcfg.user, dir: bcfg.dir, keep: bcfg.keep });   // the single server of older versions
    const tbody = h("tbody", {});
    const rows = () => [...tbody.children].filter((tr) => tr._get);
    let sel = null;   // the picked row
    const addBtn = h("button", { type: "button", class: "btn" }, "Add a server");
    const testBtn = h("button", { type: "button", class: "btn" }, "Test");
    const keyBtn = h("button", { type: "button", class: "btn", "aria-expanded": "false" }, "Install key…");
    const delBtn = h("button", { type: "button", class: "btn" }, "Remove");
    // Install key: the account's password, used once and kept nowhere
    const pw = h("input", { type: "password", autocomplete: "new-password", "aria-label": "Password of the account on the server" });
    const installBtn = h("button", { type: "button", class: "btn" }, "Install");
    const keyOut = h("span", { class: "small" });
    const keyForm = h("div", { class: "toolbar tight bk-keyform", hidden: true }, pw, installBtn, keyOut);
    const closeKey = () => { keyForm.hidden = true; keyBtn.setAttribute("aria-expanded", "false"); pw.value = ""; keyOut.textContent = ""; };
    const pickRow = (tr) => {
      if (sel !== tr) {
        if (sel) { sel.classList.remove("sel"); sel._statRow.classList.remove("sel"); }
        sel = tr && tr.isConnected ? tr : null;
        if (sel) { sel.classList.add("sel"); sel._statRow.classList.add("sel"); }
        closeKey();
      }
      testBtn.disabled = keyBtn.disabled = delBtn.disabled = !sel;
      addBtn.disabled = rows().length >= 8;
    };
    const addRow = (t) => {
      t = t || {};
      const ins = {};
      const tr = h("tr", {});
      for (const [k, l, ty, ph] of BACKUP_COLS) {
        ins[k] = h("input", { type: ty === "int" ? "number" : "text", min: ty === "int" ? "0" : undefined, max: k === "port" ? "65535" : k === "keep" ? "365" : undefined,
          placeholder: ph, spellcheck: "false", autocomplete: "off", "aria-label": l, class: "bk-" + k });
        ins[k].value = t[k] == null || t[k] === 0 ? "" : t[k];
        tr.append(h("td", {}, ins[k]));
      }
      const stat = h("span", {});
      const msg = h("span", {});
      const statRow = h("tr", { class: "bk-statrow" }, h("td", { colspan: String(BACKUP_COLS.length), class: "small" }, stat, msg));
      tr._statRow = statRow;
      tr._ins = ins;
      tr._index = () => rows().indexOf(tr);
      tr._say = (bad, x) => { msg.textContent = x; msg.className = bad ? "bad-text" : ""; };
      for (const r of [tr, statRow]) {
        r.addEventListener("focusin", () => pickRow(tr));
        r.addEventListener("mousedown", () => pickRow(tr));
      }
      tr._get = () => {
        const o = {};
        for (const [k, , ty] of BACKUP_COLS) {
          const v = ins[k].value.trim();
          if (v === "" || (ty === "int" && Number(v) === 0)) continue;
          o[k] = ty === "int" ? Number(v) : v;
        }
        return o;
      };
      // the status of the saved server at this place in the list (nothing while the row is not saved yet)
      tr._status = (ts) => {
        const t = ts[tr._index()];
        clear(stat);
        if (!t || t.host !== ins.host.value.trim() || t.user !== ins.user.value.trim()) return;
        const s = t.status || {};
        if (s.last_ok) stat.append(h("span", { class: "muted", title: (s.last_file || "") + (s.last_size ? ", " + bytes(s.last_size) : "") }, "Last: " + at(s.last_ok)));
        else stat.append(h("span", { class: "muted" }, "No backup yet"));
        const n = (s.remote || []).length;
        if (n) stat.append(h("span", { class: "muted", title: s.remote.slice().reverse().join("\n") }, " · " + n + " on the server"));
        if (s.last_error && !(msg.className === "bad-text" && msg.textContent)) stat.append(h("span", { class: "bad-text" }, " · Failed: " + s.last_error));
      };
      tbody.append(tr, statRow);
      if (last) tr._status(last.targets || []);
      return tr;
    };
    initial.forEach(addRow);
    if (!initial.length) addRow();
    addBtn.addEventListener("click", () => { if (rows().length < 8) { const tr = addRow(); pickRow(tr); tr._ins.name.focus(); } });
    testBtn.addEventListener("click", async () => {
      const tr = sel; if (!tr) return;
      testBtn.disabled = true; testBtn.textContent = "Testing…"; tr._say(false, "");
      try { await api("POST", "/api/backup/test", { index: tr._index() }); tr._say(false, " · Connected"); show(); }
      catch (e) { tr._say(true, " · Failed: " + e.message); show(); }
      finally { testBtn.textContent = "Test"; testBtn.disabled = !sel; }
    });
    keyBtn.addEventListener("click", () => {
      if (!sel) return;
      if (!keyForm.hidden) { closeKey(); return; }
      keyForm.hidden = false; keyBtn.setAttribute("aria-expanded", "true");
      pw.placeholder = "Password of " + (sel._ins.user.value.trim() || "the user") + "@" + (sel._ins.host.value.trim() || "the server");
      pw.focus();
    });
    installBtn.addEventListener("click", async () => {
      const tr = sel; if (!tr) return;
      installBtn.disabled = true; installBtn.textContent = "Installing…"; keyOut.textContent = ""; keyOut.className = "small";
      try {
        const r = (await api("POST", "/api/backup/install", { index: tr._index(), password: pw.value })).data;
        pw.value = "";
        keyOut.textContent = (r.added ? "Installed for " + r.added + " of " + r.nodes + " node(s)." : "Already installed.") + (r.connected ? "" : " Login still fails: " + r.test_error) + ((r.missing || []).length ? " No key from " + r.missing.join(", ") + "." : "");
        if (!r.connected || (r.missing || []).length) keyOut.className = "small bad-text";
        show();
      } catch (e) { keyOut.textContent = e.message; keyOut.className = "small bad-text"; }
      finally { installBtn.disabled = false; installBtn.textContent = "Install"; }
    });
    pw.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); installBtn.click(); } else if (e.key === "Escape") { closeKey(); keyBtn.focus(); } });
    delBtn.addEventListener("click", () => {
      const tr = sel; if (!tr) return;
      pickRow(null);
      tr._statRow.remove(); tr.remove();
      tbody.dispatchEvent(new Event("change", { bubbles: true }));
      pickRow(null);   // the Add button again
    });
    // Use the cluster nodes: every node makes the account, the directory and the keys itself and becomes a server of the list
    const clusterBtn = h("button", { type: "button", class: "btn", title: "Every node keeps the backups of the others. The account, keys and directory are made on each." }, "Use the cluster nodes");
    const clusterOut = h("span", { class: "small bad-text" });
    clusterBtn.addEventListener("click", async () => {
      clusterBtn.disabled = true; clusterBtn.textContent = "Setting up…"; clusterOut.textContent = "";
      try {
        const r = (await api("POST", "/api/backup/cluster", {})).data;
        // the server saved the new list: show it, and make it what this page holds, without another save
        pickRow(null);
        clear(tbody);
        (r.targets || []).forEach(addRow);
        if (!rows().length) addRow();
        pickRow(null);
        if (state.cfg && state.cfg.dns) state.cfg.dns.backup = { ...(state.cfg.dns.backup || {}), targets: r.targets || [] };
        const bad = (r.nodes || []).filter((n) => n.error).map((n) => n.node + ": " + n.error);
        if (r.full) bad.push(r.full + " node(s) not added: at most 8 servers");
        clusterOut.textContent = bad.join(" · ");
        show();
      } catch (e) { clusterOut.textContent = e.message; }
      finally { clusterBtn.disabled = false; clusterBtn.textContent = "Use the cluster nodes"; }
    });
    pickRow(null);
    const bar = notSetting(h("div", { class: "toolbar tight" }, addBtn, testBtn, keyBtn, delBtn, ...(state.clustered ? [clusterBtn, clusterOut] : [])));
    notSetting(keyForm);
    const table = h("div", { class: "scroll" }, h("table", { class: "tight bk-table" },
      h("thead", {}, h("tr", {}, BACKUP_COLS.map((c) => h("th", {}, c[1])))), tbody));
    const servers = section("Servers", bar, keyForm, table);
    { const tag = sharedTag({ shared: true }); if (tag) servers.querySelector("h2").append(" ", tag); }   // the list is the cluster's

    // ── this node's status, in the two cards above ──
    let timer = null;
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    function start() { if (!timer) timer = setInterval(() => show(true), 3000); }
    async function show(fromTimer) {
      if (fromTimer === true && !schedule.isConnected) { stop(); return; }
      let v;
      try { v = (await api("GET", "/api/backup")).data; } catch (e) { runErr.textContent = e.message; stop(); return; }
      last = v;
      const st = v.status || {};
      runBtn.disabled = !!v.running; runBtn.textContent = v.running ? "Backing up…" : "Back up now";
      lastEl.textContent = at(st.last_ok) + (v.retry ? " · a failed server is tried again " + at(v.retry) : "");
      showWhen();
      rows().forEach((tr) => tr._status(v.targets || []));
      restoreFrom(v);
      if (v.running) start(); else stop();
    }
    // a saved edit can change the servers: read their status again once the save is through
    let again = null;
    const later = () => { clearTimeout(again); again = setTimeout(show, 1500); };

    // ── Restore: pick where the backup is and which one, then Restore (one confirmation, then the node restarts) ──
    const rbody = h("div", {});
    const restore = notSetting(section("Restore", rbody));
    // the configured servers are the first choices and are read from the status, so a server added on this page shows up
    // here at once; picking one lists its backups straight away (only Another server… needs List backups)
    let restoreFrom = () => {};
    function restoreUI() {
      // why the backups could not be listed, or the restore failed: a line of its own under the controls
      const rerr = h("span", {});
      const lerr = h("span", {});
      const errLine = h("div", { class: "bad-text small bk-err" }, lerr, rerr);
      const otherOpt = h("option", { value: "other" }, "Another server…");
      const src = h("select", { "aria-label": "Where the backup is" }, otherOpt, h("option", { value: "upload" }, "A file from this computer"));
      let chosen = false;   // the person picked a source: do not move it
      const o = { host: h("input", { type: "text", placeholder: "Server", spellcheck: "false", "aria-label": "Server" }), port: h("input", { type: "number", placeholder: "22", class: "arule-n", "aria-label": "SSH port" }),
        user: h("input", { type: "text", placeholder: "User", spellcheck: "false", "aria-label": "User" }), dir: h("input", { type: "text", placeholder: "Directory", spellcheck: "false", "aria-label": "Directory" }),
        pw: h("input", { type: "password", autocomplete: "new-password", placeholder: "Account password", "aria-label": "Password of the account on that server" }) };
      const otherBox = h("div", { class: "toolbar tight", hidden: true }, o.host, o.port, o.user, o.dir, o.pw);
      const fileIn = h("input", { type: "file", accept: ".dnsbak", hidden: true, "aria-label": "Backup file" });
      const list = h("select", { "aria-label": "Backup to restore", hidden: true });
      const listBtn = h("button", { type: "button", class: "btn" }, "List backups");
      // the list shows this node's backups; "All nodes" adds the other nodes' (to rebuild a lost node on this one)
      const allIn = h("input", { type: "checkbox" });
      const allBox = h("label", { class: "check", hidden: true }, allIn, " All nodes");
      let files = [], myNode = "";
      const showFiles = () => {
        const mine = files.filter((f) => allIn.checked || f.node === myNode);
        clear(list).append(...mine.map((f) => h("option", { value: f.name }, (allIn.checked ? f.node + " — " : "") + new Date(f.time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))));
        list.hidden = !mine.length;
        allBox.hidden = !files.length;   // only once there is a list to widen
        lerr.textContent = mine.length ? "" : files.length ? "No backups of this node there: tick All nodes to see the others." : "No backups there.";
        canGo();
      };
      allIn.addEventListener("change", showFiles);
      const go = h("button", { type: "button", class: "btn danger", disabled: true }, "Restore");
      // Restore is for a picked backup: a listed one, or a chosen file
      const canGo = () => { go.disabled = src.value === "upload" ? !fileIn.files.length : (list.hidden || list.disabled || !list.value); };
      fileIn.addEventListener("change", canGo);
      list.addEventListener("change", canGo);
      let seq = 0;
      async function listFiles() {
        const n = ++seq;
        rerr.textContent = ""; lerr.textContent = "";
        listBtn.disabled = true; listBtn.textContent = "Listing…";
        clear(list).append(h("option", { value: "" }, "Listing…")); list.disabled = true; list.hidden = false; canGo();
        try {
          const r = (await api("POST", "/api/backup/files", serverArg())).data.files || [];
          if (n !== seq) return;
          files = r;
          list.disabled = false;
          showFiles();
        } catch (e) { if (n === seq) { files = []; list.hidden = true; allBox.hidden = true; lerr.textContent = "Cannot list the backups: " + e.message; } }
        finally { if (n === seq) { list.disabled = false; listBtn.disabled = false; listBtn.textContent = "List backups"; canGo(); } }
      }
      listBtn.addEventListener("click", listFiles);
      go.addEventListener("click", async () => {
        go.disabled = true; go.textContent = "Opening…"; rerr.textContent = "";
        let prepared = false;
        try {
          let body;
          if (src.value === "upload") {
            if (!fileIn.files[0]) throw new Error("Choose the backup file first.");
            await apiUpload("/api/backup/upload", fileIn.files[0]);
            body = { source: "upload" };
          } else {
            if (list.hidden || list.disabled || !list.value) throw new Error(src.value === "other" ? "List the backups and pick one." : "Pick a backup.");
            body = { source: "server", file: list.value, ...serverArg() };
          }
          const r = (await api("POST", "/api/backup/restore/prepare", body)).data;
          prepared = true;
          o.pw.value = "";
          // one question; for another node's backup it is the "are you sure" one
          const newer = r.newer ? "\n\nIt was made by a newer version (" + r.version + ") than this node runs." : "";
          const ok = confirm(r.same_node
            ? "Restore the backup of " + r.node + " made " + r.created + "?\n\nThis node's settings and keys are replaced and it restarts. The old ones are kept next to its state directory." + newer
            : "Are you sure? This is a backup of " + r.node + " (made " + r.created + "), not of this node (" + (myNode || "this node") + ").\n\nThis node becomes " + r.node + ": its identity, keys and certificates, and it restarts. Do this only to replace " + r.node + " when it is gone, never while it is still running." + newer);
          if (!ok) throw new Error("");   // declined: drop what was opened
          await api("POST", "/api/backup/restore/apply", {});
          go.textContent = "Restarting…";
          const wait = async () => { try { const r2 = await fetch("/api/session", { credentials: "same-origin" }); if (r2.status < 500) { location.reload(); return; } } catch (_) { /* still down */ } setTimeout(wait, 3000); };
          setTimeout(wait, 6000);
          return;   // the button stays as it is until the page reloads
        } catch (e) {
          rerr.textContent = e.message;
          if (prepared) api("POST", "/api/backup/restore/cancel", {}).catch(() => {});
        }
        go.textContent = "Restore"; canGo();
      });
      function serverArg() {
        if (src.value.startsWith("s")) return { index: Number(src.value.slice(1)) };
        return { host: o.host.value.trim(), port: Number(o.port.value) || 0, user: o.user.value.trim(), dir: o.dir.value.trim(), server_password: o.pw.value };
      }
      const sync = () => {
        const other = src.value === "other";
        seq++;
        otherBox.hidden = !other; fileIn.hidden = src.value !== "upload"; listBtn.hidden = !other; list.hidden = true; list.disabled = false; rerr.textContent = ""; lerr.textContent = "";
        allBox.hidden = true; files = [];
        canGo();
        if (src.value.startsWith("s")) listFiles();
      };
      src.addEventListener("change", () => { chosen = true; sync(); });
      let known = null;
      restoreFrom = (v) => {
        myNode = v.node || "";
        const tl = v.targets || [];
        const sig = JSON.stringify(tl.map((t) => [t.label, t.host, t.user]));
        if (sig === known) return;
        known = sig;
        const was = src.value;
        [...src.options].filter((op) => op.value.startsWith("s")).forEach((op) => op.remove());
        tl.forEach((t, i) => src.insertBefore(h("option", { value: "s" + i }, t.label), otherOpt));
        if (chosen && [...src.options].some((op) => op.value === was)) src.value = was;
        else { chosen = chosen && !was.startsWith("s"); src.value = !chosen && tl.length ? "s0" : (was.startsWith("s") ? "other" : was); }
        sync();
      };
      sync();
      rbody.replaceChildren(h("div", { class: "bk-restore" }, h("div", { class: "toolbar nomargin" }, src, listBtn, list, fileIn, allBox, go), otherBox, errLine));
    }
    restoreUI();
    show();

    const el = h("div", {}, schedule, servers, restore);
    el.addEventListener("change", later);
    return {
      el,
      get() {
        const b = bcfg.password ? { password: bcfg.password } : {};   // the old archive password, kept to open old archives
        const ts = rows().map((tr) => tr._get()).filter((t) => Object.keys(t).length);
        if (ts.length) b.targets = ts;
        return Object.keys(b).length ? b : undefined;
      },
    };
  };

  const makeConfigView = (only) => {
    let holder, status, collect = null, refreshSNMP = () => {}, refreshSyslog = () => {}, refreshDNSReg = () => {}, refreshLLDP = () => {};
    const tab = only;

    // Action results ("Saved", "Restored" …) are not announced; only errors, warnings and hints are.
    const say = (kind, ...msg) => kind !== "bad" ? clear(status) : clear(status).append(h("div", { class: "notice " + kind, role: kind === "bad" ? "alert" : "status" }, ...msg));

    function renderForm(cfg) {
      const general = fieldset(GENERAL_FIELDS, cfg);
      const logs = fieldset(LOG_FIELDS, cfg);
      const syslog = fieldset(SYSLOG_FIELDS, cfg.syslog || {});
      const dnsreg = fieldset(DNSREG_FIELDS, Object.assign({}, cfg.dns_register || {}, { skip_interfaces: ((cfg.dns_register || {}).skip_interfaces || []).join(", ") }));
      const web = fieldset(WEB_FIELDS, cfg.web);
      const sso = ssoTabs(cfg.web);
      const ldap = ldapTab(cfg.web);
      const dns = fieldset(DNS_FIELDS, cfg.dns, true);
      const snmp = fieldset(SNMP_FIELDS, { snmp_communities: cfg.dns.snmp_communities, snmp_acl: cfg.dns.snmp_acl, snmp_contact: cfg.dns.snmp_contact, location: (cfg.snmp || {}).location });
      const prom = fieldset(PROM_FIELDS, { metrics_acl: cfg.dns.metrics_acl });
      const mcp = fieldset(MCP_FIELDS, { mcp_acl: cfg.dns.mcp_acl, mcp_keys: cfg.dns.mcp_keys });
      const lldp = fieldset(LLDP_FIELDS, { lldp: !!cfg.dns.lldp });
      const lldpShared = () => ({ lldp: lldp.get().lldp });
      // what lldpd is doing on this node, beside the box (refreshed after every save); a few words, never a banner
      const lldpState = h("span", { class: "muted small" });
      refreshLLDP = async () => {
        try {
          const st = (await api("GET", "/api/lldp")).data;
          const words = lldpWords(st);
          clear(lldpState).append(...(st.running ? [pill("ACTIVE", "ok tiny")] : []), words === "Running" ? "" : " " + words);
        } catch (_) { clear(lldpState); }
      };
      refreshLLDP();
      // lldpd starts or stops a moment after a save, and can be changed behind the page's back: ask again every few seconds
      // while the card is on screen (the tab shown, the window visible); the timer ends once the page is drawn again or left
      const lldpTimer = setInterval(() => {
        if (!lldpState.isConnected) { clearInterval(lldpTimer); return; }
        if (lldpState.offsetParent !== null && !document.hidden) refreshLLDP();
      }, 3000);
      const alerts = alertsForm(cfg.dns.alerts);
      const alertsShared = () => { const a = alerts.get(); return a ? { alerts: a } : {}; };
      const backup = backupForm(cfg.dns.backup, (sch) => { cfg.dns.schedule = sch; if (state.cfg && state.cfg.dns) state.cfg.dns.schedule = sch; });
      const backupShared = () => { const b = backup.get(); return b ? { backup: b } : {}; };
      // what snmpd is doing, under the form (refreshed after every save)
      const snmpShared = () => { const v = snmp.get(), m = prom.get(); return { snmp_communities: v.snmp_communities, snmp_acl: v.snmp_acl, snmp_contact: v.snmp_contact, metrics_acl: m.metrics_acl, mcp_acl: mcp.get().mcp_acl, mcp_keys: mcp.get().mcp_keys }; };
      const snmpLocal = () => { const v = snmp.get(); return { location: v.location }; };
      const snmpPill = h("span");   // ACTIVE beside the heading while snmpd is running
      refreshSNMP = async () => {
        try {
          const st = (await api("GET", "/api/snmp")).data;
          clear(snmpPill);
          if (st.enabled && st.installed && st.running) snmpPill.append(pill("ACTIVE", "ok tiny"));
        } catch (_) { clear(snmpPill); }  // no tag when the node cannot be asked
      };
      refreshSNMP();
      const cluster = fieldset(CLUSTER_FIELDS, cfg.cluster || {});
      // the DNS proxy page is six tabs; every card stays in the page (a hidden one is still read when saving)
      const dnsTabs = () => {
        const TABS = [
          ["Servers", ["Upstream servers"]],
          ["Health & balancing", ["Load Balancing", "Timing"]],
          ["Listeners", ["Listeners"]],
          ["Resolution", ["Policy-Based Resolution", "Sort List", "Conditional Forwarding", "Block Lists", "Fast Lane"]],
          ["Cache & ECS", ["Cache", "Query hardening", "Client network (ECS)"]],
          ["Clients", ["Client Rate Limiting"]],
        ];
        const titleOf = (c) => ((c.querySelector("header h2") || {}).textContent || "");
        const panes = TABS.map(() => h("div", { role: "tabpanel" }));
        for (const c of [...dns.el.children]) {
          const i = TABS.findIndex(([, names]) => names.some((n) => n.toLowerCase() === titleOf(c).toLowerCase()));   // the headings are in title case ("Upstream Servers"), the lists here are not
          panes[i < 0 ? TABS.length - 1 : i].append(c);
        }
        panes[2].append(h("div", { class: "card" }, h("header", {}, h("h2", {}, tc("Certificate for DNS over TLS and HTTPS"))), h("div", { class: "body" }, dnsCertBox)));
        panes[2].append(h("div", { class: "card" }, h("header", {}, h("h2", {}, tc("Get the certificate automatically"))), h("div", { class: "body" }, acmeBox)));
        // Resolution holds five functions: each gets a tab of its own under the main ones (every card stays in the page)
        const resI = TABS.findIndex(([n]) => n === "Resolution");
        const subCards = TABS[resI][1].map((n) => [...panes[resI].children].find((c) => titleOf(c).toLowerCase() === n.toLowerCase())).filter(Boolean);
        const subBtns = subCards.map((c, j) => h("button", { type: "button", role: "tab", class: "dtab sub", onclick: () => showSub(j) }, titleOf(c)));
        function showSub(j, focus) {
          state.resTab = j;
          refreshHelp();
          subCards.forEach((c, k) => { c.hidden = k !== j; });
          subBtns.forEach((b, k) => { b.setAttribute("aria-selected", k === j ? "true" : "false"); b.tabIndex = k === j ? 0 : -1; b.classList.toggle("on", k === j); });
          if (focus) subBtns[j].focus();
        }
        const subStrip = h("div", { class: "dtabs sub", role: "tablist", "aria-label": "Resolution functions" }, subBtns);
        subStrip.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          showSub((state.resTab + d + subCards.length) % subCards.length, true);
        });
        panes[resI].prepend(subStrip);
        showSub(state.resTab >= 0 && state.resTab < subCards.length ? state.resTab : 0);
        const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
        function show(i, focus) {
          state.dnsTab = i;
          panes.forEach((p, j) => { p.hidden = j !== i; });
          buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
          if (focus) buttons[i].focus();
          if (document.getElementById("help-panel") && document.getElementById("help-panel").classList.contains("open")) fillHelp();
        }
        const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "DNS settings" }, buttons);
        strip.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          show((state.dnsTab + d + TABS.length) % TABS.length, true);
        });
        show(state.dnsTab >= 0 && state.dnsTab < TABS.length ? state.dnsTab : 0);
        return h("div", {}, strip, ...panes);
      };
      const groupsEl = h("div", {});
      const groups = []; // {el, get}
      const addGroup = (g) => {
        const fs = fieldset(GROUP_FIELDS, g);
        const entry = { fs, orig: g };
        const title = h("h3", {}, "Group");
        const card = h("div", { class: "card" },
          h("header", {}, title),
          h("div", { class: "body" },
            g.dns ? h("p", { class: "hint" }, "This gateway has its own DNS servers and domains — edit them on the Topology page.") : null,
            fs.el));
        entry.card = card;
        const gid = fs.el.querySelector("input[type=number]");
        const retitle = () => { title.textContent = "Group " + gid.value; };
        gid.addEventListener("input", retitle); retitle();
        groups.push(entry);
        groupsEl.append(card);
      };
      cfg.groups.forEach(addGroup);
      const section = (title, ...kids) => h("div", { class: "card" }, h("header", {}, h("h2", {}, tc(title))), h("div", { class: "body" }, ...kids));
      collect = () => ({
        ...logs.get(),
        ...general.get(),
        // keep what this form has no fields for (a gateway's own DNS pool, per-server domains)
        groups: groups.map((g) => ({ ...(g.orig.dns ? { dns: g.orig.dns } : {}), ...(g.orig.paused ? { paused: true } : {}), ...(g.orig.paused_all ? { paused_all: true } : {}), ...(g.orig.excluded_nodes ? { excluded_nodes: g.orig.excluded_nodes } : {}), ...(g.orig.node_order ? { node_order: g.orig.node_order } : {}), ...(g.orig.paused_vips ? { paused_vips: g.orig.paused_vips } : {}), ...(g.orig.paused_vips_here ? { paused_vips_here: g.orig.paused_vips_here } : {}), ...(g.orig.extra_vips ? { extra_vips: g.orig.extra_vips } : {}), ...g.fs.get() })),
        dns: { ...(cfg.dns.schedule ? { schedule: cfg.dns.schedule } : {}), ...(cfg.dns.server_queries ? { server_queries: cfg.dns.server_queries } : {}), ...(cfg.dns.server_names ? { server_names: cfg.dns.server_names } : {}), ...(cfg.dns.server_forward ? { server_forward: cfg.dns.server_forward } : {}), ...(cfg.dns.paused_servers ? { paused_servers: cfg.dns.paused_servers } : {}), ...(cfg.dns.paused_queries ? { paused_queries: cfg.dns.paused_queries } : {}), ...(() => { const v = dns.get(), m = fbMerge(v.fallback_servers || [], cfg.dns); return { ...v, fallback_servers: m.list, ...(m.tls ? { server_tls: m.tls } : {}) }; })(), ...snmpShared(), ...lldpShared(), ...alertsShared(), ...backupShared() },
        // the certificate is managed under Web GUI; keep any file paths already in the config
        web: { cert_file: cfg.web.cert_file || "", key_file: cfg.web.key_file || "", ...web.get(), ...sso.get(), ...ldap.get() },
        cluster: cluster.get(),
        snmp: snmpLocal(),
        ...(() => { const v = syslog.get(); return v.enabled || v.server ? { syslog: v } : {}; })(), // empty settings leave no key
        ...(() => {
          const v = dnsreg.get();
          const o = { enabled: v.enabled, key: v.key, domain: v.domain, server: v.server, interval_sec: v.interval_sec === 300 ? 0 : v.interval_sec, ttl: v.ttl === 900 ? 0 : v.ttl,
            skip_interfaces: String(v.skip_interfaces || "").split(",").map((x) => x.trim()).filter(Boolean) };   // the defaults are not written
          return o.enabled || o.key || o.domain || o.server || o.interval_sec || o.ttl || o.skip_interfaces.length ? { dns_register: o } : {};
        })(),
        ...(cfg.bgp ? { bgp: cfg.bgp } : {}), // edited on the Anycast page
        ...(cfg.ospf ? { ospf: cfg.ospf } : {}), // likewise
        ...(cfg.node_paused ? { node_paused: true } : {}), // set on the Node page
        ...(cfg.paused_servers_here ? { paused_servers_here: cfg.paused_servers_here } : {}), // set on the Topology page
        ...(cfg.paused_queries_here ? { paused_queries_here: cfg.paused_queries_here } : {}),
      });
      // every committed edit (leaving a field, picking an option, ticking a box) is saved and applied
      // Automatic updates are not part of the config file: switching them is its own call, made at once
      const updatesCard = () => {
        if (state.autoUpdate == null) return null;
        const cb = h("input", { type: "checkbox", checked: state.autoUpdate });
        cb.addEventListener("change", async (ev) => {
          ev.stopPropagation(); // not a config edit
          const on = cb.checked;
          if (on && !confirm("Turn automatic updates on?\n\nEvery node will build and install any newer staged release, one node at a time.")) { cb.checked = false; return; }
          try { await api("POST", "/api/update/auto", { enabled: on }); state.autoUpdate = on; say("ok"); }
          catch (e) { cb.checked = !on; say("bad", "Not changed: " + (e.message || e)); }
        });
        // the repository "Fetch from online" downloads from: shared, saved when the field is left; empty goes back to the default
        const DEFAULT_REPO = "https://github.com/micush/dnsdir";
        // a read-only account is sent "(hidden)" for the repository and sees its host name only
        const repoHidden = state.updateRepo === "(hidden)";
        const repoIn = h("input", { type: "text", value: repoHidden ? "https://github.com" : state.updateRepo ? "https://github.com/" + state.updateRepo : DEFAULT_REPO, readonly: repoHidden, spellcheck: "false", autocomplete: "off", "aria-label": "Online repository" });
        const repoErr = h("span", { class: "notice bad", role: "alert" });
        repoIn.addEventListener("change", async (ev) => {
          ev.stopPropagation(); // not a config edit
          clear(repoErr);
          try {
            await api("POST", "/api/update/repo", { repo: repoIn.value.trim() });
            state.updateRepo = ((await api("GET", "/api/update")).data.intent.repo) || "";
            repoIn.value = state.updateRepo ? "https://github.com/" + state.updateRepo : DEFAULT_REPO;
          } catch (e) { repoErr.textContent = e.message || String(e); }
        });
        return section("Upgrades", h("label", { class: "f check" }, cb, "Update every node automatically when a newer release is staged (one node at a time)"),
          h("label", { class: "f repo" }, h("span", {}, "Online repository"), repoIn, repoErr),
          h("p", { class: "hint" }, "Upload a release on the Upgrade page; with this on, each node then builds and installs it in turn and rolls back by itself if the new version does not stay up."));
      };
      // the GUI certificate lives under Web GUI; its own controls save through their own calls, never through the settings form
      const certBox = h("div", {});
      certBox.addEventListener("change", (e) => e.stopPropagation());
      VIEWS.certificate.mount(certBox);
      // the certificate DNS over TLS / HTTPS present: a card under the Listeners; its controls save through their own calls too
      const dnsCertBox = h("div", {});
      dnsCertBox.addEventListener("change", (e) => e.stopPropagation());
      VIEWS.dnscertificate.mount(dnsCertBox);
      const acmeBox = h("div", {});
      acmeBox.addEventListener("change", (e) => e.stopPropagation());
      VIEWS.acme.mount(acmeBox);
      // the Web GUI page is two tabs: General and Certificates (every card stays in the page, so a save reads all of them)
      const webTabs = () => {
        const TABS = [
          ["General", section("Web GUI", web.el)],
          ["Certificates", certBox],
        ];
        const panes = TABS.map(([, el]) => h("div", { role: "tabpanel" }, el));
        const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
        function show(i, focus) {
          state.webTab = i;
          refreshHelp();
          panes.forEach((p, j) => { p.hidden = j !== i; });
          buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
          if (focus) buttons[i].focus();
        }
        const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Web GUI settings" }, buttons);
        strip.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          show((state.webTab + d + TABS.length) % TABS.length, true);
        });
        show(state.webTab >= 0 && state.webTab < TABS.length ? state.webTab : 0);
        return h("div", {}, strip, ...panes);
      };
      // the Monitoring page is three tabs: SNMP, Metrics and MCP (every card stays in the page, so a save reads both)
      const monitoringTabs = () => {
        const TABS = [
          ["SNMP", (() => { const c = section("SNMP", snmp.el); c.querySelector("h2").append(snmpPill); return c; })()],
          ["Metrics", section("Metrics", prom.el, h("p", { class: "muted small" },
            h("a", { href: "/api/metrics/dashboard.json", download: "dnsdir-grafana-dashboard.json" }, "Grafana dashboard example"), "\u00a0\u00a0-\u00a0\u00a0",
            h("a", { href: "/api/metrics/alerts.yml", download: "dnsdir-prometheus-alerts.yml" }, "Prometheus alert rules example")))],
          ["MCP", section("MCP", mcp.el, h("p", { class: "muted small mono" }, location.origin + "/mcp"))],
        ];
        const panes = TABS.map(([, el]) => h("div", { role: "tabpanel" }, el));
        const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
        function show(i, focus) {
          state.monTab = i;
          refreshHelp();
          panes.forEach((p, j) => { p.hidden = j !== i; });
          buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
          if (focus) buttons[i].focus();
        }
        const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Monitoring settings" }, buttons);
        strip.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          show((state.monTab + d + TABS.length) % TABS.length, true);
        });
        show(state.monTab >= 0 && state.monTab < TABS.length ? state.monTab : 0);
        return h("div", {}, strip, ...panes);
      };
      // Syslog: the state of the connection is shown under the settings, with a button that sends a test message
      const syslogState = h("div", { class: "hint" });
      const syslogMsg = h("span", { class: "hint" });
      refreshSyslog = async () => {
        try {
          const st = (await api("GET", "/api/syslog")).data.status;
          clear(syslogState);
          if (!st.enabled) { syslogState.append("Forwarding is off."); return; }
          syslogState.append(pill(st.connected ? "connected" : "not connected", st.connected ? "ok tiny" : "bad tiny"),
            " " + st.protocol + " to " + st.address + " · " + st.sent + " sent, " + st.dropped + " dropped" + (st.last_error ? " · " + st.last_error : ""));
        } catch (_) { clear(syslogState); }
      };
      refreshSyslog();
      const syslogTest = h("button", { class: "btn", type: "button" }, "Send test message");
      syslogTest.addEventListener("click", async (ev) => {
        ev.stopPropagation(); // not a config edit
        clear(syslogMsg); syslogTest.disabled = true;
        try { await api("POST", "/api/syslog/test", {}); syslogMsg.textContent = "Delivered."; }
        catch (e) { if (e.message === "unauthenticated") throw e; syslogMsg.textContent = "Not delivered: " + (e.message || e); }
        syslogTest.disabled = false;
        refreshSyslog();
      });
      // DNS registration: what the last run did is shown under the settings, with buttons that run it now or take the records out
      const dnsState = h("div", { class: "hint" });
      const dnsMsg = h("span", { class: "hint" });
      refreshDNSReg = async () => {
        try {
          const st = (await api("GET", "/api/dnsreg")).data.status;
          clear(dnsState);
          if (!st.last_run) { dnsState.append(st.enabled ? "Registering shortly." : "Registration is off."); return; }
          const when = new Date(st.last_run).toLocaleString();
          dnsState.append(pill(st.failed ? "failed" : "ok", st.failed ? "bad tiny" : "ok tiny"),
            " " + (st.action === "remove" ? "Removal" : "Last check") + " " + when + " · " + st.existing + " right, " + st.updated + " updated" + (st.removed ? ", " + st.removed + " removed" : "") + ", " + st.failed + " failed" + (st.server ? " · server " + st.server : ""));
          const bad = (st.records || []).filter((x) => x.result === "failed").slice(0, 5);
          if (st.last_error && !bad.length) dnsState.append(h("div", {}, st.last_error));   // a run that failed before any record: the one error
          for (const r of bad) dnsState.append(h("div", {}, r.type + " " + r.name + ": " + (r.error || "failed")));
        } catch (_) { clear(dnsState); }
      };
      refreshDNSReg();
      const dnsBtn = (label, path, done) => {
        const b = h("button", { class: "btn", type: "button" }, label);
        b.addEventListener("click", async (ev) => {
          ev.stopPropagation(); // not a config edit
          if (path.endsWith("/remove") && b.dataset.sure !== "1") {   // a second click confirms
            b.dataset.sure = "1"; b.textContent = "Click again to remove";
            setTimeout(() => { b.dataset.sure = ""; b.textContent = label; }, 4000);
            return;
          }
          b.dataset.sure = ""; b.textContent = label;
          clear(dnsMsg); b.disabled = true; dnsMsg.textContent = "Working…";
          try { await api("POST", path, {}); dnsMsg.textContent = done; }
          catch (e) { if (e.message === "unauthenticated") throw e; dnsMsg.textContent = "Not done: " + (e.message || e); }
          b.disabled = false;
          refreshDNSReg();
        });
        return b;
      };
      // the Settings page is tabs (every card stays in the page, so a save reads all of them)
      const settingsTabs = () => {
        const TABS = [
          ["general", "General", h("div", {}, section("General", general.el), section("Neighbor discovery", lldp.el, h("p", { class: "f" }, lldpState)))],
          ["logs", "Logs", h("div", {}, section("Log level", logs.el),
            section("Syslog", syslog.el, h("div", { class: "toolbar" }, syslogTest, syslogMsg, syslogState),
              h("p", { class: "hint" }, "Every line the log shows is also sent to the server, from this node only: the setting is not copied to the other nodes. A server that is down never holds anything up; the newest messages wait in a queue and the oldest are dropped if it fills.")))],
          ["dns", "DNS", h("div", {}, section("DNS registration", dnsreg.el, h("div", { class: "toolbar" }, dnsBtn("Register now", "/api/dnsreg/now", "Checked."), dnsBtn("Remove records", "/api/dnsreg/remove", "Removed."), dnsMsg, dnsState),
            h("p", { class: "hint" }, "This node puts its own addresses into DNS: its first address of each family as its host name, every interface as host-interface, and a PTR record for each address. The names given to the gateways are registered too: a gateway's VIP FQDN holds its shared addresses and its Anycast FQDN its anycast addresses, each address with a PTR record back to its name (set them under Topology ▸ Edit gateway); the shared addresses are never registered under this node's own name. Register now and Remove records use the saved settings. Turning this off leaves the records where they are; Remove records takes them out (turn this off first, or the next check puts them back). The setting is not copied to the other nodes.")))],
          ["upgrades", "Upgrades", updatesCard() || section("Upgrades", h("p", { class: "hint" }, "The upgrade settings cannot be read right now."))],
          ["cluster", "Cluster", section("Cluster", cluster.el)],
        ];
        const panes = TABS.map(([, , el]) => h("div", { role: "tabpanel" }, el));
        const buttons = TABS.map(([, name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
        function show(i, focus) {
          state.settingsTab = TABS[i][0];
          refreshHelp();
          panes.forEach((p, j) => { p.hidden = j !== i; });
          buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
          if (focus) buttons[i].focus();
        }
        const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Settings" }, buttons);
        strip.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          const cur = Math.max(0, TABS.findIndex((t) => t[0] === state.settingsTab));
          show((cur + d + TABS.length) % TABS.length, true);
        });
        show(Math.max(0, TABS.findIndex((t) => t[0] === state.settingsTab)));
        return h("div", {}, strip, ...panes);
      };
      // one card per tab; every tab stays in the page (the hidden ones are just not shown) so a save reads all of them
      const panels = [
        ["general", "Settings", settingsTabs()],
        ["groups", "Gateway groups", h("div", {}, groupsEl)],
        ["dns", "DNS", dnsTabs()],
        ["web", "Web GUI", webTabs()],
        ["sso", "SSO", section("Single sign-on",
          sso.el)],
        ["ldap", "LDAP", section("LDAP sign-in", ldap.el)],
        ["monitoring", "Monitoring", monitoringTabs()],
        ["alerts", "Alerts", section("Alerts", alerts.el)],
        ["backup", "Backup", backup.el],
      ];
      for (const [pid, , el] of panels) el.hidden = pid !== tab;
      const form = h("div", {}, ...panels.map((p) => p[2]));
      form.addEventListener("change", () => autosave());
      return form;
    }

    function draw() {
      clear(holder).append(renderForm(state.cfg));
    }

    async function load() {
      try {
        const c = await api("GET", "/api/cluster");
        state.clustered = !!(c.data.enabled && c.data.peers.length > 1);
      } catch (e) { if (e.message === "unauthenticated") throw e; }
      try { const u = (await api("GET", "/api/update")).data.intent; state.autoUpdate = !!u.auto_all; state.updateRepo = u.repo || ""; } catch (e) { if (e.message === "unauthenticated") throw e; state.autoUpdate = null; }
      const r = await api("GET", "/api/config");
      state.cfg = r.config;
      state.cfgInfo = r;
      clear(status);
      if (!r.exists) say("info", "No config file at " + r.path + " yet — the first change creates it.");
      draw();
    }

    // Saving is automatic: there is no Save or Apply button.  One save runs at a
    // time; an edit made while one is running triggers another straight after.
    let busy = false, again = false;
    async function autosave() {
      if (busy) { again = true; return; }
      busy = true;
      try { do { again = false; await save(); } while (again); } finally { busy = false; }
    }

    async function save() {
      let cfg;
      try { cfg = collect(); } catch (e) { say("bad", e.message); return; }
      const was = state.cfg && state.cfg.web ? state.cfg.web : {};
      if (cfg.web.listen !== was.listen &&
        !confirm("Change the GUI listen address to " + cfg.web.listen + "?\n\nThe GUI restarts and every session ends. If the address is wrong you will lose access to this page.")) {
        draw(); // put the old value back
        return;
      }
      try {
        const r = await api("PUT", "/api/config", { config: cfg });
        state.cfg = r.config;
        clear(status);
        state.cfgInfo.exists = true;
        setTimeout(() => refreshSNMP(), 1500);   // snmpd was (re)started by the save
        setTimeout(() => refreshDNSReg(), 6000); // and the DNS registration loop checks a few seconds after it starts
        setTimeout(() => refreshSyslog(), 800);  // so was the connection to the syslog server
        setTimeout(() => refreshLLDP(), 1500);   // and lldpd started or stopped
      } catch (e) { if (e.message !== "unauthenticated") say("bad", "Not saved: " + e.message); }
    }

    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        holder = h("div", {});
        main.append(status, holder);
        load().catch((e) => { if (e.message !== "unauthenticated") say("bad", e.message); });
      },
    };
  };
  for (const id of ["general", "groups", "dns", "web", "sso", "ldap", "monitoring", "alerts", "backup"]) VIEWS["cfg_" + id] = makeConfigView(id);

  // ── shared helpers for the management pages ───────────────────────────────
  // Nothing is said when every node answered (the Node menu says "Cluster"); when one could not, which and why, since the
  // numbers are then missing its share
  const clusterNote = (c) => {
    const lost = c && c.nodes ? c.nodes.filter((n) => !n.ok) : [];
    if (!lost.length) return [];
    return [h("div", { class: "notice bad", role: "alert" }, "Not included in these numbers: " + lost.map((n) => n.name + " (" + n.error + ")").join(", "))];
  };
  // A right-click menu for a table row: items are [label, handler, "danger"?]. Reuses the Topology menu's look.
  let rowMenuEl = null, rowSubEl = null;
  const closeRowSub = () => { if (rowSubEl) { rowSubEl.remove(); rowSubEl = null; } if (rowMenuEl) rowMenuEl.querySelectorAll(".has-sub.open").forEach((b) => b.classList.remove("open")); };
  // an item whose handler is an array is a sub-menu: [label, [[label, handler], ...]]; it opens beside the item
  const openRowSub = (btn, subItems) => {
    closeRowSub();
    btn.classList.add("open");
    rowSubEl = h("div", { class: "cv-menu", role: "menu" }, subItems.map((it) => h("button", { type: "button", role: "menuitem", onclick: () => { closeRowMenu(); it[1](); } }, plain(it[0]))));
    document.body.append(rowSubEl);
    const br = btn.getBoundingClientRect(), r = rowSubEl.getBoundingClientRect();
    const left = br.right + r.width + 4 <= window.innerWidth ? br.right - 2 : Math.max(4, br.left - r.width + 2);
    rowSubEl.style.left = left + "px";
    rowSubEl.style.top = Math.max(4, Math.min(br.top - 4, window.innerHeight - r.height - 4)) + "px";
  };
  const rowMenuClick = (e) => {
    const b = e.target.closest ? e.target.closest("button.has-sub") : null;
    if (b && rowMenuEl && rowMenuEl.contains(b)) { e.stopPropagation(); e.preventDefault(); b.dispatchEvent(new Event("opensub")); return; }
    closeRowMenu();
  };
  const closeRowMenu = () => {
    if (!rowMenuEl) return;
    closeRowSub();
    rowMenuEl.remove(); rowMenuEl = null;
    document.removeEventListener("click", rowMenuClick, true);
    document.removeEventListener("keydown", rowMenuKey, true);
    window.removeEventListener("blur", closeRowMenu);
    window.removeEventListener("resize", closeRowMenu);
  };
  const rowMenuKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeRowMenu(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...rowMenuEl.querySelectorAll("button")], i = items.indexOf(document.activeElement);
    if (e.key === "ArrowRight" && document.activeElement.classList.contains("has-sub")) { document.activeElement.dispatchEvent(new Event("opensub")); if (rowSubEl) rowSubEl.querySelector("button").focus(); return; }
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
  };
  const rowMenu = (items) => (e) => {
    e.preventDefault(); e.stopPropagation();
    closeRowMenu();
    // "-" between items draws a line between groups
    rowMenuEl = h("div", { class: "cv-menu", role: "menu" }, items.map((it) => {
      if (it === "-") return h("div", { class: "sep", role: "separator" });
      if (Array.isArray(it[1])) {
        const b = h("button", { type: "button", role: "menuitem", class: "has-sub", "aria-haspopup": "true" }, plain(it[0]), h("span", {}, "▸"));
        b.addEventListener("opensub", () => openRowSub(b, it[1]));
        b.addEventListener("mouseenter", () => openRowSub(b, it[1]));
        return b;
      }
      const b = h("button", { type: "button", role: "menuitem", class: it[2] || "", onclick: () => { closeRowMenu(); it[1](); } }, plain(it[0]));
      b.addEventListener("mouseenter", closeRowSub);
      return b;
    }));
    document.body.append(rowMenuEl);
    const r = rowMenuEl.getBoundingClientRect(), b = e.target.getBoundingClientRect ? e.target.getBoundingClientRect() : { left: 0, bottom: 0 };
    const x = e.clientX || b.left, y = e.clientY || b.bottom;
    rowMenuEl.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + "px";
    rowMenuEl.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + "px";
    rowMenuEl.querySelector("button").focus();
    document.addEventListener("click", rowMenuClick, true);
    document.addEventListener("keydown", rowMenuKey, true);
    window.addEventListener("blur", closeRowMenu);
    window.addEventListener("resize", closeRowMenu);
  };
  const when = (t) => (t && !String(t).startsWith("0001") ? new Date(t).toLocaleString() : "–");
  // The cluster's member table: the Cluster page passes a remove handler (right-click a node ▸ Remove), the Monitor page none.
  // The Monitor page (named) has the node's name and its addresses in two columns; the cluster address is the name's tooltip.
  const membersTable = (v, onRemove, named) => {
    const roleOf = (p) => (p.is_primary ? "primary" : (p.role || "replica"));
    const rows = v.peers.map((p) => h("tr", Object.assign({ class: p.self ? "local" : "" }, onRemove && !p.self ? { tabindex: "0", oncontextmenu: rowMenu([["Delete", () => onRemove(p), "danger"]]) } : {}),
      named ? h("td", { class: "nname", title: p.hostname && p.hostname !== p.addr ? p.hostname + "\n" + p.addr : p.addr }, p.hostname || p.addr, p.self ? " ★" : "", soakMark(p.soak_sec)) : h("td", { class: "mono" }, p.addr, p.self ? " ★" : "", soakMark(p.soak_sec)),
      named ? h("td", { class: "mono" }, (p.ips && p.ips.length) ? p.ips.map((ip) => h("div", {}, ip)) : "–") : null,
      h("td", {}, pill(roleOf(p), p.is_primary ? "ok" : "info")),
      h("td", {}, p.reachable ? pill("yes", "ok") : p.restarting ? pill("restarting", "info") : pill("NO", "bad"), p.updating || p.restarting ? [" ", pill("updating", "warn")] : null),
      h("td", { class: "num" }, p.reachable ? p.epoch : "–"),
      h("td", { class: "num" }, p.version || "–"), h("td", { class: "num" }, p.source_version || "–"),
      h("td", {}, p.self ? "now" : when(p.last_seen)),
      h("td", { class: "wrap muted" }, p.error || "")));
    return h("div", { class: "scroll" }, h("table", { class: named ? "tight" : null },
      h("thead", {}, h("tr", {}, (named ? ["Node name", "Node IP"] : ["Node"]).concat(["Role", "Reachable", "Epoch", "Running", "Source", "Last seen", ""]).map((t, i) => h("th", { class: i >= (named ? 4 : 3) && i <= (named ? 6 : 5) ? "num" : "" }, t)))),
      h("tbody", {}, rows)));
  };
  const say = (el, kind, ...msg) => kind !== "bad" ? clear(el) : clear(el).append(h("div", { class: "notice " + kind, role: kind === "bad" ? "alert" : "status" }, ...msg));
  const fail = (el) => (e) => { if (e.message !== "unauthenticated") say(el, "bad", e.message); };
  const kv = (rows) => h("dl", { class: "kv" }, rows.filter(Boolean).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
  const section = (title, ...kids) => h("div", { class: "card" }, h("header", {}, h("h2", {}, tc(title))), h("div", { class: "body" }, ...kids));
  const copyBtn = (getText) => h("button", { class: "btn small", type: "button", onclick: async (ev) => {
    try { await navigator.clipboard.writeText(getText()); ev.target.textContent = "Copied"; setTimeout(() => { ev.target.textContent = "Copy"; }, 1500); }
    catch (_) { ev.target.textContent = "Select and copy manually"; }
  } }, "Copy");
  function readFileInto(input, target) {
    input.addEventListener("change", () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => { target.value = String(rd.result); };
      rd.readAsText(f);
    });
  }
  function saveText(name, text) {
    const a = h("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain" })), download: name });
    document.body.append(a); a.click(); a.remove();
  }
  // The small download icon on the cards of Monitor ▸ Statistics and Monitor ▸ Node: the card's numbers as a CSV file, built in the
  // browser from what the page already holds.  rows() runs at the click (the first row is the header).  A text cell that starts with
  // = + - or @ is written with a leading apostrophe, so a spreadsheet cannot read a name that came from the network as a formula.
  const csvCell = (v) => {
    if (v == null) return "";
    let s = String(v);
    if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const csvIso = (sec) => new Date(sec * 1000).toISOString();
  const csvNum = (v) => (typeof v === "number" && isFinite(v) ? Math.round(v * 1000) / 1000 : "");
  const csvShare = (n, t) => (t > 0 ? Math.round((n / t) * 1e6) / 1e4 : "");
  function saveCsv(name, rows) {
    const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
    const a = h("a", { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function csvButton(title, rows) {
    const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(k, v);
    p.setAttribute("d", "M12 3v12m0 0l-4.5-4.5M12 15l4.5-4.5M4 20h16");
    svg.append(p);
    const file = "dnsdir-" + title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + ".csv";
    return h("button", { type: "button", class: "btn small csv", title: "Download as CSV", "aria-label": "Download " + title + " as CSV", onclick: () => saveCsv(file, rows()) }, svg);
  }
  // Expiry warning under the tabs (certificate state is cheap to check once per login).
  async function certBanner() {
    const slot = document.getElementById("banner");
    if (!slot) return;
    try {
      const c = (await api("GET", "/api/tls")).data;
      clear(slot);
      if (c.expired) slot.append(h("div", { class: "notice bad", role: "alert" }, "The GUI certificate has expired. Install a new one under Configure ▸ Web GUI."));
    } catch (_) { /* not critical */ }
  }

  // ── History  (CLI: --versions, --version-show/-diff/-snapshot/-restore/-export, --config-import) ──
  VIEWS.history = (() => {
    let tbody, panel, status, picked = [], list = [], sel = null, actBtns = [];
    const actor = (v) => v.actor + (v.manual ? " · manual" : "");

    // The actions work on the highlighted row, so the table has no buttons of its own.
    function select(id) {
      sel = id;
      for (const tr of tbody.querySelectorAll("tr[data-id]")) tr.classList.toggle("sel", tr.dataset.id === id);
      for (const b of actBtns) b.disabled = !b.dataset.always && (id === null || (b.dataset.needs === "previous" && !previous()));
    }
    const current = () => list.find((v) => v.id === sel) || null;
    const previous = () => { const i = list.findIndex((v) => v.id === sel); return i >= 0 && i + 1 < list.length ? list[i + 1] : null; };
    function download(id) {
      const a = h("a", { href: route("/api/versions/download?id=" + encodeURIComponent(id)), download: "" });
      document.body.append(a); a.click(); a.remove();
    }

    function drawDiff(d) {
      const rows = (d.lines || []).map((l) => h("tr", { class: "dl " + ({ "+": "add", "-": "del", "@": "skip" }[l.op] || "ctx") },
        h("td", { class: "op" }, l.op === "@" ? "" : l.op), h("td", { class: "mono ln" }, l.op === "@" ? "… " + l.text : l.text)));
      clear(panel).append(h("div", { class: "card" },
        h("header", {}, h("h2", {}, tc("Changes")), h("span", { class: "mono muted" }, d.a.id + " → " + d.b.id),
          h("span", { class: "spacer" }), h("button", { class: "btn small", type: "button", onclick: () => clear(panel) }, "Close")),
        h("div", { class: "body" },
          d.same ? h("div", { class: "empty" }, "The two versions are identical.") : [
            h("ul", { class: "changes" }, (d.sections || []).map((s) => h("li", {}, h("strong", {}, s.label + ": "), s.detail))),
            h("div", { class: "scroll" }, h("table", { class: "diff" }, h("tbody", {}, rows)))])));
      panel.scrollIntoView({ block: "nearest" });
    }
    async function diff(a, b) {
      try { drawDiff((await api("GET", "/api/versions/diff?a=" + encodeURIComponent(a) + "&b=" + encodeURIComponent(b))).data); }
      catch (e) { fail(status)(e); }
    }
    async function view(id) {
      try {
        const r = (await api("GET", "/api/versions/get?id=" + encodeURIComponent(id))).data;
        clear(panel).append(h("div", { class: "card" },
          h("header", {}, h("h2", {}, "Version " + id), h("span", { class: "muted" }, when(r.meta.at) + " · " + r.meta.actor),
            h("span", { class: "spacer" }), h("button", { class: "btn small", type: "button", onclick: () => clear(panel) }, "Close")),
          h("div", { class: "body" }, h("pre", { class: "help" }, JSON.stringify(r.config, null, 2)))));
      } catch (e) { fail(status)(e); }
    }
    async function restore(v) {
      if (!confirm("Restore version " + v.id + " (" + when(v.at) + ") and apply it now?\n\nThe current configuration is saved as a new version first, so you can come back.")) return;
      try { await api("POST", "/api/versions/restore", { id: v.id }); say(status, "ok", "Version " + v.id + " restored and applied."); await load(); }
      catch (e) { fail(status)(e); }
    }
    async function load() {
      list = (await api("GET", "/api/versions")).data;
      picked = picked.filter((id) => list.some((v) => v.id === id));
      if (sel !== null && !list.some((v) => v.id === sel)) sel = null;
      clear(tbody);
      if (!list.length) { tbody.append(h("tr", {}, h("td", { colspan: 4, class: "empty" }, "Nothing recorded yet. A version is saved every time the configuration changes."))); select(null); return; }
      list.forEach((v, i) => {
        const cb = h("input", { type: "checkbox", "aria-label": "Compare version " + v.id, checked: picked.includes(v.id), onchange: () => {
          picked = cb.checked ? [...picked, v.id].slice(-2) : picked.filter((x) => x !== v.id);
          for (const o of tbody.querySelectorAll("input[type=checkbox]")) o.checked = picked.includes(o.dataset.id);
        } });
        cb.dataset.id = v.id;
        const tr = h("tr", { "data-id": v.id, tabindex: "0", "aria-label": "Version " + v.id },
          h("td", {}, cb),
          h("td", { class: "nowrap" }, when(v.at), i === 0 ? [" ", pill("latest", "info")] : null),
          h("td", {}, actor(v)),
          h("td", { class: "wrap" }, v.summary, v.note ? h("div", { class: "muted" }, "“" + v.note + "”") : null));
        tr.addEventListener("click", () => select(v.id));
        tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { if (e.target === tr) { e.preventDefault(); select(v.id); } } });
        tbody.append(tr);
      });
      select(sel);
    }
    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        panel = h("div", {});
        tbody = h("tbody", {});
        const file = h("input", { type: "file", accept: ".json,application/json", class: "hidden", "aria-label": "Configuration file" });
        file.addEventListener("change", async () => {
          const f = file.files[0]; file.value = "";
          if (!f) return;
          let cfg;
          try { cfg = JSON.parse(await f.text()); } catch (e) { say(status, "bad", "Not valid JSON: " + e.message); return; }
          if (!confirm("Replace the whole configuration with " + f.name + " and apply it now?")) return;
          try { await api("POST", "/api/versions/upload", { config: cfg, note: "uploaded " + f.name }); say(status, "ok", "Configuration from " + f.name + " applied."); await load(); }
          catch (e) { fail(status)(e); }
        });
        const act = (label, needs, fn) => { const b = h("button", { class: "btn small", type: "button", disabled: true, onclick: fn }, label); if (needs) b.dataset.needs = needs; return b; };
        actBtns = [
          h("button", { class: "btn small", type: "button", "data-always": "1", title: "Record the current configuration as a version now", onclick: async () => {
            try { await api("POST", "/api/versions/snapshot", {}); say(status, "ok", "Snapshot saved."); await load(); } catch (e) { fail(status)(e); }
          } }, "Snapshot now"),
          act("View", null, () => { if (sel) view(sel); }),
          act("Diff vs live", null, () => { if (sel) diff(sel, "current"); }),
          act("Diff vs previous", "previous", () => { const p = previous(); if (p) diff(p.id, sel); }),
          h("button", { class: "btn small", type: "button", "data-always": "1", title: "Tick two versions to compare them", onclick: () => { if (picked.length === 2) diff(picked[1], picked[0]); else say(status, "info", "Tick two versions to compare them."); } }, "Compare ticked"),
          act("Restore", null, () => { const v = current(); if (v) restore(v); }),
          act("Download", null, () => { if (sel) download(sel); }),
          h("button", { class: "btn small", type: "button", "data-always": "1", onclick: () => file.click() }, "Upload"),
        ];
        sel = null;
        main.append(
          file,
          status,
          // the buttons belong to the list: they act on the highlighted version
          h("div", { class: "card" },
            h("header", { class: "bar", role: "group", "aria-label": "Versions" }, ...actBtns),
            h("div", { class: "scroll" }, h("table", {},
              h("thead", {}, h("tr", {}, ["", "When", "Who", "What changed"].map((t) => h("th", {}, t)))), tbody))),
          panel);
        load().catch(fail(status));
      },
    };
  })();

  // ── Certificate  (CLI: --tls-status/-install/-csr/-revert/-regenerate) ─────
  // The GUI's certificate and the one DNS over TLS / HTTPS present (CLI: --dns-tls-status/-install/-csr/-revert) are the same page twice.
  const certificateView = (DNSCERT) => {
    const API = DNSCERT ? "/api/dnstls" : "/api/tls";
    let info, status, csrBox, tools;
    const sourceLabel = { files: "Files set in the configuration file", installed: "Uploaded on this page", cluster: "Copied from the cluster's main node", "self-signed": "Created automatically by dnsdir", gui: "None set: the GUI's certificate is used" };
    const fold = (title, ...kids) => h("details", { class: "card fold" }, h("summary", {}, title), h("div", { class: "body" }, ...kids));

    function drawInfo(c) {
      if (tools) tools.classList.toggle("hidden", c.source === "files");
      const left = c.expired ? pill("Expired", "bad") : pill(c.days_left + " days left", c.expires_soon ? "warn" : "ok");
      clear(info).append(h("div", { class: "card" },
        h("header", {}, h("h2", {}, tc("Current certificate")), pill(c.source === "self-signed" ? "Not trusted by browsers" : c.source === "gui" ? "Same as the GUI" : "Custom", c.source === "self-signed" || c.source === "gui" ? "warn" : "ok"), c.error ? pill("problem", "bad") : left),
        h("div", { class: "body" }, c.error ? h("div", { class: "notice bad" }, c.error) : kv([
          ["Where it comes from", sourceLabel[c.source] || c.source],
          ["Issued to", c.subject], ["Issued by", c.issuer + (c.self_signed ? " (itself)" : "")],
          ["Valid for", [...new Set([...c.dns_names, ...c.ip_addresses])].join(", ") || "–"],
          ["Valid", when(c.not_before) + " → " + when(c.not_after)],
          ["SHA-256", h("span", { class: "mono wrapall" }, c.fingerprint)],
          c.source === "files" && c.cert_file ? ["Files", h("span", { class: "mono" }, c.cert_file + ", " + c.key_file)] : null,
          c.installed_by ? ["Installed", "by " + c.installed_by + " at " + when(c.installed_at)] : null,
          ["Installed certificates in chain", String(c.chain_length)]]),
          c.source === "gui" ? h("p", { class: "hint" }, "DNS over TLS and DNS over HTTPS clients are shown the GUI's certificate, which is probably not valid for the names or addresses they connect to. Upload one made for them below.") : null,
          c.source === "self-signed" ? h("p", { class: "hint" }, "Your browser shows a security warning for this certificate. Upload one from your own certificate authority below to get rid of it.") : null,
          c.source === "files" ? h("p", { class: "hint" }, "This certificate comes from files named in the configuration file, which override anything uploaded here. To manage it on this page instead, remove " + (DNSCERT ? "dns.tls_cert_file and dns.tls_key_file" : "web.cert_file and web.key_file") + " from the configuration file.") : null)));
      clear(csrBox);
      if (c.pending_csr) {
        const ta = h("textarea", { rows: 8, readonly: true, class: "pem", "aria-label": "Pending CSR" });
        ta.value = c.pending_csr;
        csrBox.append(
          ta, h("div", { class: "toolbar" }, copyBtn(() => ta.value),
            h("button", { class: "btn small", type: "button", onclick: () => saveText("dnsdir.csr", ta.value) }, "Download"),
            h("button", { class: "btn small", type: "button", onclick: async () => {
              if (!confirm("Throw away the pending request?")) return;
              try { await api("POST", API + "/csr/cancel", {}); await load(); } catch (e) { fail(status)(e); }
            } }, "Discard")));
      }
    }
    async function load() { drawInfo((await api("GET", API)).data); }

    return {
      refresh: () => load().catch(() => {}),
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        info = h("div", {});
        csrBox = h("div", {});
        const cert = h("textarea", { rows: 7, spellcheck: "false", class: "pem", placeholder: "-----BEGIN CERTIFICATE-----  (your certificate first, then any intermediate ones)", "aria-label": "Certificate PEM" });
        const key = h("textarea", { rows: 7, spellcheck: "false", class: "pem", placeholder: "-----BEGIN PRIVATE KEY-----  (leave empty if you created a request below)", "aria-label": "Private key PEM", autocomplete: "off" });
        const certFile = h("input", { type: "file", accept: ".pem,.crt,.cer,.txt", "aria-label": "Certificate file" });
        const keyFile = h("input", { type: "file", accept: ".pem,.key,.txt", "aria-label": "Key file" });
        readFileInto(certFile, cert); readFileInto(keyFile, key);
        const cn = h("input", { type: "text", placeholder: "gw.example.com", autocomplete: "off", "aria-label": "Common name" });
        const names = h("textarea", { rows: 3, spellcheck: "false", placeholder: "gw2.example.com", "aria-label": "Other names" });
        const ips = h("textarea", { rows: 2, spellcheck: "false", placeholder: "10.0.0.5", "aria-label": "IP addresses" });
        const lines = (t) => t.value.split("\n").map((s) => s.trim()).filter(Boolean);
        tools = h("div", {},
          section("Upload your own certificate",
            h("div", { class: "grid2" },
              h("label", { class: "f" }, h("span", {}, "Certificate", sharedTag({ shared: true })), cert, certFile),
              h("label", { class: "f" }, h("span", {}, "Private key", sharedTag({ shared: true })), key, keyFile)),
            h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "button", onclick: async (ev) => {
              ev.target.disabled = true;
              try {
                const r = (await api("POST", API + "/install", { cert_pem: cert.value, key_pem: key.value })).data;
                cert.value = ""; key.value = "";
                say(status, r.warnings && r.warnings.length ? "warn" : "ok", "Certificate installed. ", ...(r.warnings || []).map((w) => h("div", {}, "• " + w)));
                drawInfo(r.info);
              } catch (e) { fail(status)(e); } finally { ev.target.disabled = false; }
            } }, "Use this certificate"))),
          fold("Don't have a certificate yet? Create a request for one",
            h("p", { class: "hint" }, "Your certificate authority needs a request first. Fill this in and send the result to them. The private key is created and kept on this server; when the signed certificate comes back, upload it above without a key."),
            h("div", { class: "grid" }, h("label", { class: "f" }, "Main name", cn), h("label", { class: "f wide" }, "Other names (one per line)", names), h("label", { class: "f wide" }, "IP addresses (one per line, optional)", ips)),
            h("div", { class: "toolbar" }, h("button", { class: "btn", type: "button", onclick: async () => {
              try { await api("POST", API + "/csr", { cn: cn.value.trim(), dns: lines(names), ips: lines(ips) }); say(status, "ok", "Request created."); await load(); } catch (e) { fail(status)(e); }
            } }, "Create request")), csrBox),
          fold(DNSCERT ? "Go back to the GUI's certificate" : "Go back to the automatic certificate",
            h("p", { class: "hint" }, DNSCERT ? "Without a certificate of its own, DNS over TLS and HTTPS present the GUI's." : "AnyName can make its own certificate. Browsers do not trust it, but connections are still encrypted."),
            h("div", { class: "toolbar" },
              h("button", { class: "btn warn", type: "button", onclick: async () => {
                if (!confirm(DNSCERT ? "Stop using the uploaded certificate and present the GUI's again?" : "Stop using the uploaded certificate and go back to the automatic one?")) return;
                try { await api("POST", API + "/revert", {}); say(status, "ok", DNSCERT ? "Back to the GUI's certificate." : "Back to the automatic certificate."); await load(); } catch (e) { fail(status)(e); }
              } }, "Stop using the uploaded certificate"),
              DNSCERT ? null : h("button", { class: "btn", type: "button", onclick: async () => {
                try { await api("POST", "/api/tls/regenerate", {}); say(status, "ok", "A fresh automatic certificate was created."); await load(); } catch (e) { fail(status)(e); }
              } }, "Make a fresh automatic certificate"))));
        main.append(status, info, tools);
        load().catch(fail(status));
      },
    };
  };
  VIEWS.certificate = certificateView(false);
  VIEWS.dnscertificate = certificateView(true);

  // ── Automatic certificates: Let's Encrypt (or another ACME CA) through an acme-dns CNAME  (CLI: --acme-*) ─────
  // One button: save, get the names from acme-dns, and order as soon as the CNAMEs are in DNS (the primary keeps looking).
  VIEWS.acme = (() => {
    const LE = "https://acme-v02.api.letsencrypt.org/directory";
    let status, body, timer, boxEl, advOpen = false, advCreds = "", lastJSON = "";
    const note = (kind, ...msg) => clear(status).append(h("div", { class: "notice " + kind, role: kind === "bad" ? "alert" : "status" }, ...msg));
    const call = async (path, payload) => { const v = (await api("POST", "/api/acme/" + path, payload || {})).data; draw(v); return v; };

    function draw(v) {
      clearTimeout(timer);
      if (!boxEl || !boxEl.isConnected) return;
      // a poll that brings nothing new leaves the page alone (what you are typing, and an open Advanced, stay)
      const js = JSON.stringify(v);
      if (js === lastJSON && body.children.length) { if (v.running || v.waiting) timer = setTimeout(poll, 3000); return; }
      lastJSON = js;
      const s = v.settings;
      const email = h("input", { type: "text", value: s.email || "", autocomplete: "off", placeholder: "you@example.com", "aria-label": "Email address" });
      const names = h("textarea", { rows: 3, spellcheck: "false", placeholder: "dns.example.com\n*.example.com", "aria-label": "Certificate names" });
      names.value = (s.names || []).join("\n");
      const target = h("select", { "aria-label": "Use the certificate for" },
        h("option", { value: "dns" }, "DNS over TLS and HTTPS"), h("option", { value: "gui" }, "The web GUI"), h("option", { value: "both" }, "Both"));
      target.value = s.target || "dns";
      // advanced
      const known = s.directory === LE;
      const caUrl = h("input", { type: "text", spellcheck: "false", autocomplete: "off", value: known ? "" : s.directory, placeholder: "empty: Let's Encrypt", "aria-label": "ACME directory address" });
      const dnsServer = h("input", { type: "text", value: s.dns_server || "", spellcheck: "false", autocomplete: "off", "aria-label": "acme-dns server" });
      const kid = h("input", { type: "text", value: s.eab_kid || "", autocomplete: "off", spellcheck: "false", "aria-label": "Account key id" });
      const hkey = h("input", { type: "password", value: "", autocomplete: "off", placeholder: v.eab_key_set ? "(set: leave empty to keep it)" : "", "aria-label": "Account key" });
      const credsBox = h("textarea", { rows: 6, spellcheck: "false", class: "pem", "aria-label": "acme-dns credentials", autocomplete: "off", oninput: () => { advCreds = credsBox.value; } });
      credsBox.value = advCreds;
      const collect = () => ({ enabled: true, directory: caUrl.value.trim() || LE, email: email.value.trim(), names: names.value.split("\n").map((x) => x.trim()).filter(Boolean), target: target.value, dns_server: dnsServer.value.trim(), eab_kid: kid.value.trim(), eab_key: hkey.value.trim() });
      const busy = (btn, fn) => async () => { btn.disabled = true; try { await fn(); } catch (e) { if (e.message !== "unauthenticated") note("bad", e.message); } finally { btn.disabled = false; } };
      const mk = (label, cls, fn) => { const b = h("button", { class: "btn " + cls, type: "button" }, label); b.addEventListener("click", busy(b, fn)); return b; };

      const rows = (v.records || []).map((r) => h("div", { class: "acme-rec" },
        h("div", { class: "acme-rec-body" },
          h("div", { class: "acme-k" }, "Name"),
          h("div", { class: "mono wrapall" }, r.name, " ", copyBtn(() => r.name)),
          h("div", { class: "acme-k" }, "CNAME to"),
          h("div", { class: "mono wrapall" }, r.registered ? [r.target, " ", copyBtn(() => r.target)] : "–")),
        h("div", { class: "acme-rec-state" }, !r.registered ? pill("waiting", "") : !r.checked ? pill("not checked", "") : r.ok ? pill("in place", "ok") : pill(r.seen ? "points to " + r.seen : "not there yet", "warn"))));
      const issued = v.issued;
      const go = mk(issued ? "Save and get a new certificate" : "Save and get the certificate", "primary", async () => { await call("go", { acme: collect() }); });
      const stop = mk("Turn automatic certificates off", "", async () => { const c = collect(); c.enabled = false; await call("settings", { acme: c }); note("ok", "Off. The certificate stays as it is."); });
      const running = v.running, waiting = v.waiting;
      const step = (n, title, ...kids) => h("section", { class: "acme-step" }, h("h3", {}, h("span", { class: "acme-n" }, n), title), ...kids);
      const haveRecs = rows.length && (v.records || []).some((r) => r.registered);
      body.replaceChildren(...[
        h("p", { class: "hint nomargin" }, "Gets a certificate from Let's Encrypt and renews it by itself, with nothing to change in your DNS after the first time and nothing reaching your hosts from outside. Names must be public names; *.example.com is fine."),
        step(1, "Choose the names",
          h("div", { class: "grid2" },
            h("label", { class: "f" }, "Names (one per line)", names),
            h("div", { class: "stack" },
              h("label", { class: "f" }, "Use the certificate for", target),
              h("label", { class: "f" }, "Email address (the CA writes to it about problems)", email))),
          h("div", { class: "toolbar nomargin" }, go, s.enabled ? stop : null),
          v.register_error ? h("div", { class: "notice bad", role: "alert" }, "Could not get the names from the acme-dns server: " + v.register_error) : null),
        haveRecs ? step(2, "Add this to your DNS, once",
          h("p", { class: "hint" }, waiting ? "Waiting for it: AnyName looks every 30 seconds and orders the certificate as soon as every CNAME is in place." : "Each is a CNAME at whoever hosts your DNS. After this, nothing in your DNS ever changes again."),
          h("div", { class: "acme-recs" }, rows)) : null,
        v.last_error ? h("div", { class: "notice bad", role: "alert" }, v.last_error) : null,
        (issued || running || (v.progress && v.progress.length)) ? step(haveRecs ? 3 : 2, "Certificate",
          kv([
            ["Issued", issued ? "until " + when(issued.not_after) + " for " + issued.names.join(", ") : running ? "ordering…" : "not yet"],
            issued ? ["Renewal", v.note || "–"] : null,
            ["Runs on", v.primary ? "this node (the primary)" : "the primary; this node shows what it copied"],
          ]),
          (v.progress && v.progress.length) ? h("pre", { class: "acme-log mono" }, v.progress.join("\n")) : null) : null,
        s.enabled && !v.task_exists ? h("div", { class: "notice bad" }, "No renewal task: add a daily \"Renew the automatic certificate\" task on the Scheduler page.") : null,
        h("details", { class: "fold", open: advOpen, ontoggle: (ev) => { advOpen = ev.target.open; } }, h("summary", {}, "Advanced"),
          h("div", { class: "grid2" },
            h("label", { class: "f" }, "Another ACME CA, or the Let's Encrypt test CA (address of its directory)", caUrl),
            h("label", { class: "f" }, "acme-dns server", dnsServer)),
          h("div", { class: "grid2" },
            h("label", { class: "f" }, "Account key id (only CAs that ask for one: Google, ZeroSSL)", kid),
            h("label", { class: "f" }, "Account key", hkey)),
          h("p", { class: "hint" }, "Another cluster using the same names can share these CNAMEs: press Show the credentials here, and paste them there under Use these credentials. Keep them private."),
          credsBox, h("div", { class: "toolbar" },
            mk("Show the credentials", "", async () => { credsBox.value = JSON.stringify((await api("POST", "/api/acme/export", {})).data, null, 2); }),
            mk("Use these credentials", "", async () => { let regs; try { regs = JSON.parse(credsBox.value); } catch (_) { throw new Error("that is not the text Show the credentials gave"); } await call("import", { regs }); note("ok", "Credentials taken."); })))].filter(Boolean));
      if (running || waiting) timer = setTimeout(poll, 3000);
    }
    const poll = () => api("GET", "/api/acme").then((r) => draw(r.data)).catch(() => {});
    return {
      mount(main) {
        boxEl = main;
        status = h("div", { "aria-live": "polite" });
        body = h("div", {});
        main.append(status, body);
        api("GET", "/api/acme").then((r) => draw(r.data)).catch(fail(status));
      },
    };
  })();

  // ── Cluster  (CLI: --cluster-status/-token/-join/-promote/-remove/-unremove/-leave/-sync) ──
  VIEWS.cluster = (() => {
    let dyn, status, tokenBox, joinBox;

    async function act(path, body, confirmText, okText) {
      if (confirmText && !confirm(confirmText)) return;
      try { await api("POST", path, body || {}); say(status, "ok", okText); await VIEWS.cluster.poll(); } catch (e) { fail(status)(e); }
    }

    function draw(v) { const real = dyn; dyn = h("div", {}); try { build(v); } finally { morph(real, dyn); dyn = real; } }
    // built into a detached copy and morphed in: the page keeps its elements (and so its scroll boxes) from one poll to the next
    function build(v) {
      if (v.conflict) dyn.append(h("div", { class: "notice bad", role: "alert" }, "Conflict: " + v.conflict));
      for (const w of v.warnings) dyn.append(h("div", { class: "notice bad", role: "alert" }, w));
      if (v.last_sync_error) dyn.append(h("div", { class: "notice bad", role: "alert" }, "Last sync failed: " + v.last_sync_error));
      const stat = (k, val, small) => h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: "v" + (small ? " small" : "") }, val));
      dyn.append(h("div", { class: "stats" },
        stat("This node", v.self, true), stat("Role", v.role.toUpperCase()), stat("Epoch", v.epoch),
        stat("Primary", v.primary_addr, true), stat("Shared settings rev.", v.shared_rev)));
      dyn.append(h("div", { class: "card" },
        h("header", {}, h("h2", {}, tc("Members"))),
        membersTable(v, (p) => act("/api/cluster/peers/delete", { addr: p.addr }, "Delete " + p.addr + " from the cluster? Nothing is kept about it. A copy that is still running resets itself to a single-node cluster.", p.addr + " deleted."))));
      if (v.removed.length) dyn.append(h("div", { class: "card" }, h("header", {}, h("h2", {}, tc("Removed nodes"))), h("div", { class: "body" },
        h("p", { class: "hint" }, "Nodes removed from the cluster before (on the command line, with --cluster-remove). They cannot be re-added by gossip. Delete one to forget it entirely."),
        v.removed.map((a) => h("div", { class: "toolbar" }, h("span", { class: "mono" }, a),
          h("button", { class: "btn small", type: "button", onclick: () => act("/api/cluster/peers/delete", { addr: a }, null, a + " deleted.") }, "Delete"))))));
      // join form only makes sense for an untouched node
      joinBox.classList.toggle("hidden", !v.joinable);
      leaveBtn.classList.toggle("hidden", v.joinable);
      promoteBtn.classList.toggle("hidden", v.role === "primary");
      lastView = v;
    }
    let leaveBtn, promoteBtn, lastView = null;

    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        dyn = h("div", {});
        tokenBox = h("div", {});
        const code = h("textarea", { rows: 3, spellcheck: "false", class: "pem", placeholder: "ddgw-join-v1:…", "aria-label": "Join code" });
        joinBox = section("Join an existing cluster",
          h("p", { class: "hint" }, "Paste a join code created on a member (“Create join code” there). This node's shared settings — DNS block, VIPs, keys and timers — are replaced by the cluster's; its interface, priority, weight, preemption and neighbours stay its own. A snapshot of the current configuration is saved first."),
          code, h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "button", onclick: async (ev) => {
            if (!confirm("Join this node to the cluster? Its shared settings will be replaced by the cluster's.")) return;
            ev.target.disabled = true;
            try { await api("POST", "/api/cluster/join", { code: code.value.trim() }); code.value = ""; say(status, "ok", "Joined the cluster."); await VIEWS.cluster.poll(); }
            catch (e) { fail(status)(e); } finally { ev.target.disabled = false; }
          } }, "Join cluster")));
        leaveBtn = h("button", { class: "btn danger", type: "button", onclick: () => act("/api/cluster/leave", {}, "Leave the cluster? This node keeps its settings and becomes its own single-node cluster.", "Left the cluster.") }, "Leave cluster");
        promoteBtn = h("button", { class: "btn warn", type: "button", onclick: () => act("/api/cluster/promote", {}, "Promote THIS node to primary?\n\nDo this only if the current primary is gone for good (or you are moving the role on purpose). Every other member follows the new primary.", "This node is now the primary.") }, "Promote this node");
        main.append(status,
          h("div", { class: "toolbar" },
            h("button", { class: "btn", type: "button", onclick: async () => {
              try {
                const r = (await api("POST", "/api/cluster/token", {})).data;
                const ta = h("textarea", { rows: 4, readonly: true, class: "pem", "aria-label": "Join code" }); ta.value = r.code;
                clear(tokenBox).append(h("div", { class: "card" }, h("header", {}, h("h2", {}, tc("Join code")), h("span", { class: "muted" }, "single use, valid until " + when(r.expires))),
                  h("div", { class: "body" }, ta, h("div", { class: "toolbar" }, copyBtn(() => ta.value),
                    h("span", { class: "hint" }, "Paste it on the new node (Cluster → Join) or run: dnsdir --cluster-join '<code>'")))));
              } catch (e) { fail(status)(e); }
            } }, "Create join code"),
            h("button", { class: "btn", type: "button", onclick: () => act("/api/cluster/sync", {}, null, "Synced.") }, "Sync now"),
            h("span", { class: "spacer" }), promoteBtn, leaveBtn),
          tokenBox, dyn, h("p", { class: "hint" }, "★ marks this node"), joinBox);
        joinBox.classList.add("hidden"); leaveBtn.classList.add("hidden"); promoteBtn.classList.add("hidden");
      },
      async poll() { draw((await api("GET", "/api/cluster")).data); },
    };
  })();

  // ── Upgrade  (CLI: --update-status/-upload/-apply/-push/-cancel/-auto/-history) ──
  VIEWS.updates = (() => {
    let dyn, status, stats, selected = new Set(), histPage = 0;
    const HIST_PAGE = 25;
    const stat = (k, val, small) => h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: "v" + (small ? " small" : "") }, val));

    async function act(path, body, confirmText, okText) {
      if (confirmText && !confirm(confirmText)) return;
      try { await api("POST", path, body || {}); say(status, "ok", okText); await VIEWS.updates.poll(); } catch (e) {
        // updating this node now would leave a gateway unserved: say so and let the admin decide
        if (path === "/api/update/apply" && /^not safe to update/.test(e.message || "") && confirm(e.message.replace(/ \(to update anyway.*$/, "") + "\n\nUpdate anyway? Clients of that gateway will be interrupted.")) {
          try { await api("POST", path, { force: true }); say(status, "ok", okText); await VIEWS.updates.poll(); } catch (e2) { fail(status)(e2); }
          return;
        }
        fail(status)(e);
      }
    }

    function draw(v) { const real = dyn; dyn = h("div", {}); try { build(v); } finally { morph(real, dyn); dyn = real; } }
    // built into a detached copy and morphed in: the page keeps its elements (and so its scroll boxes) from one poll to the next
    function build(v) {
      if (!v.toolchain) dyn.append(h("div", { class: "notice bad", role: "alert" }, "No Go toolchain (≥ 1.24) was found on this node, so it cannot build updates itself. Re-run install.sh, which keeps one under /usr/local/share/dnsdir/go."));
      const newer = v.source_version && Number(v.source_version) > Number(v.running);
      fill(stats, 
        stat("Running", "v" + v.running), stat("Staged source", v.source_version ? "v" + v.source_version : "none"),
        stat("Auto-update", v.intent.auto_all ? "ON" : "off"),
        stat("This node", v.busy ? (v.phase || "working…") : newer ? "update available" : "up to date", true));
      const addrs = new Set(v.nodes.map((n) => n.addr));
      for (const a of [...selected]) if (!addrs.has(a)) selected.delete(a);
      const picked = v.clustered ? [...selected] : [];
      const go = h("button", { class: "btn primary hdr", type: "button", disabled: v.intent.auto_all || !newer || v.busy || !v.toolchain, title: v.intent.auto_all ? "Automatic updates are on: every node updates itself. Turn them off in Configure ▸ General ▸ Updates to update by hand." : null, onclick: () => picked.length
        ? act("/api/update/push", { nodes: picked }, "Update " + picked.length + " selected node" + (picked.length === 1 ? "" : "s") + " to v" + v.source_version + "?\n\nThey build and restart one at a time.", "Queued " + picked.length + " node(s).")
        : act("/api/update/apply", {}, "Build v" + v.source_version + " on this node and restart into it?\n\nThe node is briefly unavailable. If the new version fails to stay up it is rolled back automatically.", "Building v" + v.source_version + " — this node restarts when it is done.") },
        picked.length ? "Update " + picked.length + " selected" : "Update this node now");
      const rows = v.nodes.map((n) => {
        const state = n.updating || n.restarting ? pill("updating", "warn") : n.failed ? pill("failed v" + n.failed, "bad") : n.behind ? pill("behind", "warn") : pill("ok", "ok");
        const cb = h("td", {}, h("input", { type: "checkbox", checked: selected.has(n.addr), disabled: v.intent.auto_all, "aria-label": "Select " + n.addr, onchange: (ev) => { if (ev.target.checked) selected.add(n.addr); else selected.delete(n.addr); VIEWS.updates.poll(); } }));
        return h("tr", { class: n.self ? "local" : "" }, v.clustered ? cb : null,
          h("td", { class: "mono" }, n.addr, n.self ? " ★" : "", soakMark(n.soak_sec)),
          h("td", {}, n.running || "–"), h("td", {}, n.source || "–"),
          h("td", {}, n.reachable ? pill("yes", "ok") : n.restarting ? pill("restarting", "info") : pill("NO", "bad")),
          h("td", {}, n.queued ? pill(v.intent.auto_all ? "auto" : "queued", "info") : ""), h("td", {}, state));
      });
      const heads = (v.clustered ? [""] : []).concat(["Node", "Running", "Source", "Reachable", "Queued", "State"]);
      const off = v.clustered ? 1 : 0;
      dyn.append(h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc("Nodes")), h("span", { class: "grow" }), go),
        h("div", { class: "scroll" }, h("table", { class: "evencols" }, h("thead", {}, h("tr", {}, heads.map((t, i) => h("th", { class: t === "Node" ? "w-node" : t === "Running" || t === "Source" ? "w-ver" : t === "" ? "w-cb" : "w-pill" }, t)))), h("tbody", {}, rows)))));
      const row = (e) => h("tr", {}, h("td", {}, when(e.at)), h("td", { class: "mono" }, e.node), h("td", {}, pill(e.kind, e.kind === "failed" || e.kind === "rolled-back" ? "bad" : e.kind === "applied" ? "ok" : "info")),
        h("td", { class: "num" }, (e.from ? e.from + " → " : "") + (e.to || "")), h("td", { class: "wrap" }, [e.detail, e.by ? " (by " + e.by + ")" : ""].join("")));
      const pages = Math.max(1, Math.ceil(v.history.length / HIST_PAGE));
      histPage = Math.min(Math.max(histPage, 0), pages - 1);   // newest first; page 0 is the newest
      const shown = v.history.slice(histPage * HIST_PAGE, (histPage + 1) * HIST_PAGE);
      const go2 = (d) => () => { histPage += d; VIEWS.updates.poll(); };
      const pager = pages > 1 ? h("span", { class: "pager" },
        h("span", { class: "muted small" }, "Events " + (histPage * HIST_PAGE + 1) + "–" + (histPage * HIST_PAGE + shown.length) + " of " + v.history.length),
        h("button", { class: "btn small", type: "button", disabled: histPage === 0, onclick: go2(-1) }, "‹ Newer"),
        h("span", { class: "muted small" }, "Page " + (histPage + 1) + " of " + pages),
        h("button", { class: "btn small", type: "button", disabled: histPage >= pages - 1, onclick: go2(1) }, "Older ›")) : null;
      dyn.append(h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc("History")), h("span", { class: "grow" }), pager),
        shown.length ? h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["When", "Node", "Event", "Version", "Detail"].map((t) => h("th", {}, t)))), h("tbody", {}, shown.map(row))))
          : h("div", { class: "empty" }, "No update activity yet.")));
    }

    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        dyn = h("div", {});
        stats = h("div", { class: "stats" });
        const file = h("input", { type: "file", accept: ".tgz,.tar.gz,.zip,application/gzip,application/zip", "aria-label": "Release archive", disabled: true });
        const note = h("span", { class: "muted small", role: "status", "aria-live": "polite" });
        const online = h("input", { type: "checkbox", checked: true, "aria-label": "Fetch from online", title: "Download the newest release from GitHub instead of using a file", onchange: () => { file.disabled = online.checked; note.textContent = ""; } });
        const up = h("button", { class: "btn primary hdr", type: "button", onclick: async (ev) => {
          const f = file.files[0];
          if (!online.checked && !f) { note.textContent = "Choose a release archive first, or tick Fetch from online."; return; }
          note.textContent = ""; note.classList.remove("bad-text"); clear(status);
          ev.target.disabled = true;
          try {
            if (online.checked) {
              note.textContent = "Downloading…";
              const r = await api("POST", "/api/update/fetch");
              note.textContent = "Staged v" + r.data.version + ".";
            } else {
              const r = await apiUpload("/api/update/upload", f); file.value = ""; note.textContent = "Staged v" + r.data.version + ".";
            }
            await VIEWS.updates.poll();
          } catch (e) { if (e.message !== "unauthenticated") { note.textContent = e.message; note.classList.add("bad-text"); } } finally { ev.target.disabled = false; }
        } }, "Upload");
        main.append(stats, status,
          h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc("Upload a release")), h("span", { class: "grow" }), up),
            h("div", { class: "body" },
              h("p", { class: "hint" }, "Select a release archive. It is checked and staged on this node; other cluster members pull it from here."),
              h("div", { class: "toolbar tight" }, file, h("label", { class: "check" }, online, " Fetch from online"), note))),
          dyn);
      },
      async poll() { draw((await api("GET", "/api/update")).data); },
      poll_ms: 2000,
    };
  })();

  // ── Statistics, Monitor  (CLI: --stats) ──────────────────────────────────────
  // Query totals by response code over time, query types, transports, top clients and
  // domains.  The daemon keeps them for 30 days (in memory, saved to disk every 5 minutes).  The picked node (top-bar
  // Node menu) is the one shown.
  VIEWS.stats = (() => {
    const SVGNS = "http://www.w3.org/2000/svg";
    const sv = (tag, attrs, ...kids) => {
      const el = document.createElementNS(SVGNS, tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
      }
      for (const kid of kids.flat(Infinity)) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
      return el;
    };
    // Series in the validated colour order; the colour belongs to the entity.
    const SERIES = [
      { key: "total", label: "Total", cls: "q-total" },
      { key: "no_error", label: "No Error", cls: "q-ok" },
      { key: "nx_domain", label: "NX Domain", cls: "q-nx" },
      { key: "refused", label: "Refused", cls: "q-ref" },
      { key: "other", label: "Other", cls: "q-oth" },
      { key: "updates", label: "Updates", cls: "q-upd" },
      { key: "server_failure", label: "Server Failure", cls: "q-fail" },
    ];
    // a record type keeps its colour whatever its rank; the rest fold into "Other"
    const TYPE_CLS = { A: "t1", AAAA: "t2", HTTPS: "t3", PTR: "t4", SRV: "t5", TXT: "t6", SOA: "t7", MX: "t8" };
    // UDP over IPv4 blue, over IPv6 purple; TCP over IPv4 orange, over IPv6 pink.  Plain UDP / TCP (counted before the split
    // existed, or by a node on an older version) are the muted blue-grey and tan.
    const PROTO_CLS = { "UDP · IPv4": "t1", "UDP · IPv6": "t7", "TCP · IPv4": "t2", "TCP · IPv6": "t5", "DoT · IPv4": "t3", "DoT · IPv6": "t6", "DoH · IPv4": "t4", "DoH · IPv6": "t8", UDP: "t9", TCP: "t10" };
    const RANGES = [["now", "Now"], ["1h", "Last Hour"], ["1d", "Last Day"], ["7d", "Last Week"], ["30d", "Last Month"], ["custom", "Custom"]];
    const REFRESH_MS = 10000;
    const n0 = (n) => Number(n || 0).toLocaleString();
    // a share is rounded to two decimals at most, but never to 100% unless it is all of them (99.99%) or to 0% unless it is none (<0.01%)
    const pct = (n, t) => {
      if (t <= 0) return "–";
      if (n === 0) return "0%";
      if (n >= t) return "100%";
      const x = Math.round((100 * n) / t * 100) / 100;
      return x >= 100 ? "99.99%" : x <= 0 ? "<0.01%" : String(x) + "%";
    };

    let status, bar, cnote, tiles, chartBox, pies, tops, upds, foot, rangeBtns, fromIn, toIn, customRow;
    let range = "1h", qpsView = false, clientsView = false, sel = "", pickClient = "", pickDomain = "", pickProto = "", last = null, lastAt = 0, seq = 0, topPage = { c: 0, d: 0 }, topKey = "", cFilter = "", dFilter = "", filterTimer = 0;

    // ── fetching ──
    // the picked node (Node menu in the top bar) answers; pick another member there
    // sel: the answer kind a tile picked ("" = everything); the daemon limits the donuts and
    // top lists to it, the chart just shows that one line
    const q = (from, to) => "/api/qstats?from=" + encodeURIComponent(from) + (to ? "&to=" + encodeURIComponent(to) : "") + (sel ? "&rcode=" + sel : "") + (pickClient ? "&client=" + encodeURIComponent(pickClient) : "") + (pickDomain ? "&domain=" + encodeURIComponent(pickDomain) : "") + (pickProto ? "&proto=" + encodeURIComponent(pickProto) : "") + (cFilter ? "&cmatch=" + encodeURIComponent(cFilter) : "") + (dFilter ? "&dmatch=" + encodeURIComponent(dFilter) : "");
    const KINDS = { no_error: "noerror", server_failure: "servfail", nx_domain: "nxdomain", refused: "refused", updates: "update" };
    async function fetchData() {
      let from = range, to = "";
      if (range === "custom") {
        const a = new Date(fromIn.value), b = new Date(toIn.value);
        if (isNaN(a) || isNaN(b) || a >= b) throw new Error("Pick a start that is before the end.");
        from = String(Math.floor(a / 1000)); to = String(Math.floor(b / 1000));
      }
      return (await api("GET", q(from, to))).data;
    }

    // ── drawing ──
    const when2 = (sec, step) => {
      const d = new Date(sec * 1000);
      const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
      return step >= 3600 || state.statsLong ? d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hm : hm;
    };
    const niceMax = (v) => {
      if (v <= 5) return 5;
      const p = Math.pow(10, Math.floor(Math.log10(v)));
      for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
      return 10 * p;
    };

    function drawTiles(d) {
      const t = d.sums.total;
      // a tile with a kind is a button: it limits the lists and the chart to that answer; Total Queries clears it
      const tile = (cls, label, value, sub, key, tip) => h(key === undefined ? "div" : "button", key === undefined ? { class: "qtile " + cls, title: tip || null } :
        { type: "button", class: "qtile pick " + cls, "aria-pressed": (key === "qps" ? qpsView : key === "clients" ? clientsView : (KINDS[key] || "") === sel && !qpsView && !clientsView) ? "true" : "false",
          title: key === "qps" || key === "clients" ? (tip || "") : key ? "Show only " + label + " in the chart and lists" : "Show everything",
          onclick: () => (key === "qps" ? toggleQps() : key === "clients" ? toggleClients() : pick(KINDS[key] || "")) },
        h("div", { class: "qv", title: typeof value === "string" ? null : n0(value) }, typeof value === "string" ? value : shortCount(value)),   // a million and up is written short (2.71M, 100.5M), the full number in the tooltip
        h("div", { class: "qs" }, sub || "\u00a0"), h("div", { class: "ql" }, label));
      clear(tiles).append(
        tile("q-total", "Total Queries", t, "", ""),
        // queries per second: now = the last finished bucket (the newest one is still filling), with the average and the peak over the range
        (() => { const b = d.total || [], st = d.step || 60, f = (v) => (v >= 100 ? shortCount(Math.round(v)) : v.toFixed(1)),
            rate = b.map((v) => v / st), cur = rate.length > 1 ? rate[rate.length - 2] : rate.length ? rate[0] : 0,
            avg = rate.length ? rate.reduce((a, v) => a + v, 0) / rate.length : 0, peak = rate.length ? Math.max(...rate) : 0;
          return tile("q-qps", "QPS", f(cur), rate.length ? "peak " + f(peak) : "", "qps", "Click to draw queries per second in the chart. Queries per second in the last finished interval. Over the chosen range: average " + f(avg) + ", peak " + f(peak)); })(),
        tile("q-ok", "No Error", d.sums.no_error, pct(d.sums.no_error, t), "no_error"),
        tile("q-fail", "Server Failure", d.sums.server_failure, pct(d.sums.server_failure, t), "server_failure"),
        tile("q-nx", "NX Domain", d.sums.nx_domain, pct(d.sums.nx_domain, t), "nx_domain"),
        tile("q-ref", "Refused", d.sums.refused, pct(d.sums.refused, t), "refused"),
        // dynamic DNS updates forwarded to a primary (they are part of Total too)
        tile("q-upd", "Updates", d.sums.updates, d.sums.updates ? (d.sums.updates_failed ? shortCount(d.sums.updates_failed) + " failed" : "none failed") : "", "updates"),
        tile("q-clients", "Clients", d.sums.clients, "", "clients", "Click to draw the clients counted so far in the chart; its last point is this number (the line moves in steps of ten minutes up to a day and a half, an hour beyond)"),
        // answers served from the cache, out of the lookups that could be cached (the cache's own hit rate, over the chosen range)
        (() => { const hit = d.sums.cache_hits || 0, look = hit + (d.sums.cache_misses || 0);
          return tile("q-cache", "Cache Hits", look ? pct(hit, look) : "–", look ? "" : "off or unused", undefined, "Answered from the cache, out of the lookups that could be cached in this range" + (look ? ": " + n0(hit) + " of " + n0(look) : "")); })());
    }

    // the chart's numbers: every line, one row per interval (the one still filling is left out, as in the chart)
    const chartRows = (d) => {
      const len = d.total.length, n = len - (partialLast(d, len) ? 1 : 0);
      const rows = [["Time (UTC)", ...SERIES.map((s) => s.label), ...(d.client_counts ? ["Clients"] : [])]];
      for (let i = 0; i < n; i++) rows.push([csvIso(d.start + i * d.step), ...SERIES.map((s) => (d[s.key] || [])[i]), ...(d.client_counts ? [d.client_counts[i]] : [])]);
      return rows;
    };
    function drawChart(d) {
      clear(chartBox);
      const src = d;   // the data as the daemon sent it (below, a view may add a line of its own)
      const only = Object.keys(KINDS).find((k) => KINDS[k] === sel); // the one line a tile picked
      const single = qpsView || clientsView;   // one line of its own: no series toggles, no QPS row
      if (clientsView) d = Object.assign({}, d, { client_counts: d.client_counts || d.total.map(() => 0) });
      if (qpsView) d = Object.assign({}, d, { qps: (d[only || "total"] || d.total).map((v) => v / (d.step || 60)) });   // the rate of what is picked (all queries when nothing is)
      const fq = (v) => (v >= 10 ? n0(Math.round(v)) : Number(v).toFixed(1));
      const qs = SERIES.find((s) => s.key === (only || "total"));
      const avail = clientsView ? [{ key: "client_counts", label: "Clients" + (only ? " — " + qs.label : ""), cls: qs.cls }] : qpsView ? [{ key: "qps", label: "QPS" + (only ? " — " + qs.label : ""), cls: qs.cls }] : SERIES.filter((s) => only ? s.key === only : (s.key !== "other" || d.sums.other > 0) && (s.key !== "updates" || d.sums.updates > 0));
      // no legend: each tile's coloured edge is its line's colour, and clicking a tile shows only that line
      const shown = avail;
      const n = d.total.length - (partialLast(d, d.total.length) && !clientsView ? 1 : 0);   // the bucket still filling is left out (not for the running client count: it only grows, and its last point is the tile)
      const top = Math.max(qpsView ? 0.1 : 1, ...shown.flatMap((s) => d[s.key].slice(0, n))), max = qpsView ? 4 * niceMax(top / 4) : niceMax(top);   // a rate gets four round steps
      const yLabels = [0, 1, 2, 3, 4].map((g) => (qpsView ? fq((max * g) / 4) : n0(Math.round((max * g) / 4))));
      const W = 1000, H = 300, L = axisMargin(yLabels, 52), R = 14, T = 12, B = 28, pw = W - L - R, ph = H - T - B;
      const x = (i) => L + (n <= 1 ? pw / 2 : (pw * i) / (n - 1));
      const y = (v) => T + ph - (ph * v) / max;
      const svg = sv("svg", { class: "qchart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": clientsView ? "Distinct clients over time" : qpsView ? "Queries per second over time" : "Queries over time" });
      for (let g = 0; g <= 4; g++) {
        const v = (max * g) / 4;
        svg.append(sv("line", { class: "qgrid", x1: L, x2: W - R, y1: y(v), y2: y(v) }), sv("text", { class: "qax", x: L - 6, y: y(v) + 4, "text-anchor": "end" }, yLabels[g]));
      }
      const ticks = Math.min(8, n);
      for (let k = 0; k < ticks; k++) {
        const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
        svg.append(sv("text", { class: "qax", x: x(i), y: H - 8, "text-anchor": k === 0 ? "start" : k === ticks - 1 ? "end" : "middle" }, when2(d.start + i * d.step, d.step)));
      }
      for (const s of shown) {
        const pts = d[s.key].slice(0, n).map((v, i) => x(i).toFixed(1) + "," + y(v).toFixed(1)).join(" ");
        svg.append(sv("polyline", { class: "qline " + s.cls, points: pts }));
      }
      // hover: a crosshair, a dot per series and one tooltip with the values
      const cross = sv("line", { class: "qcross hidden", y1: T, y2: T + ph });
      const dots = shown.map((s) => sv("circle", { class: "qdot hidden " + s.cls, r: 4, cx: 0, cy: 0 }));   // parked out of sight until the pointer is over the chart
      const tip = sv("g", { class: "qtip hidden" });
      const tipBg = sv("rect", { class: "qtipbg", rx: 6, width: 210, height: 20 + 18 * (shown.length + 1 + (single ? 0 : 1)) });
      const tipHead = sv("text", { class: "qtiph", x: 10, y: 17 });
      const tipRows = shown.map((s, k) => sv("g", { transform: `translate(10 ${36 + 18 * k})` }, sv("rect", { class: s.cls + " sw", width: 10, height: 10, y: -9, rx: 2 }), sv("text", { class: "qtipt", x: 16, y: 0 }, "")));
      const qpsRow = single ? null : sv("g", { transform: `translate(10 ${36 + 18 * shown.length})` }, sv("rect", { class: "sw qpsw", width: 10, height: 10, y: -9, rx: 2 }), sv("text", { class: "qtipt", x: 16, y: 0 }, ""));   // the rate at this point, beside the counts
      tip.append(tipBg, tipHead, ...tipRows, ...(qpsRow ? [qpsRow] : []));
      const hit = sv("rect", { class: "qhit", x: L, y: T, width: pw, height: ph,
        onmousemove: (e) => {
          const r = svg.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / pw) * (n - 1))));
          cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.classList.remove("hidden");
          shown.forEach((s, k) => { dots[k].setAttribute("cx", x(i)); dots[k].setAttribute("cy", y(d[s.key][i])); dots[k].classList.remove("hidden"); });
          tipHead.textContent = when((d.start + i * d.step) * 1000);
          shown.forEach((s, k) => { tipRows[k].lastChild.textContent = s.label + ": " + (qpsView ? fq(d[s.key][i]) : n0(d[s.key][i])); });
          if (qpsRow) qpsRow.lastChild.textContent = "QPS" + (only ? " — " + qs.label : "") + ": " + fq(d[only || "total"][i] / (d.step || 60));
          const tx = x(i) > W / 2 ? x(i) - 220 : x(i) + 12;
          tip.setAttribute("transform", `translate(${tx} ${T + 6})`); tip.classList.remove("hidden");
        },
        onmouseleave: () => { cross.classList.add("hidden"); tip.classList.add("hidden"); dots.forEach((dt) => dt.classList.add("hidden")); } });
      svg.append(cross, ...dots, hit, tip);
      chartBox.append(h("div", { class: "qtools" }, csvButton("Queries over time", () => chartRows(src))), svg);
    }

    // o (the Transport donut): a named slice and its row are buttons; o.picked is what is picked (comma-separated),
    // o.onPick(name, add) picks, o.can(name) says whether a name can be picked
    function donut(title, items, clsOf, keep, o) {
      const total = items.reduce((a, e) => a + e.count, 0);
      const head = h("div", { class: "qdhead" }, h("h3", {}, tc(title)));
      const card = h("div", { class: "qdonut" }, head);
      if (!total) return card.appendChild(h("div", { class: "empty" }, "No queries in this range.")), card;
      head.append(csvButton(title, () => [["Name", "Queries", "Share %"], ...items.map((e) => [e.name, e.count, csvShare(e.count, total)])]));
      // fold everything beyond the named, coloured ones into "Other"
      const rows = [];
      let other = 0;
      for (const e of items) { if (clsOf[e.name] && rows.length < keep) rows.push(e); else other += e.count; }
      if (other) rows.push({ name: "Other", count: other, cls: "t-other" });
      const S = 180, c = S / 2, ro = 84, ri = 52;
      const svg = sv("svg", { class: "qpie", viewBox: `0 0 ${S} ${S}`, role: "img", "aria-label": title });
      let a0 = -Math.PI / 2;
      for (const e of rows) {
        const frac = e.count / total, a1 = a0 + frac * 2 * Math.PI;
        const can = canPick(e), on = can && inPick(o.picked, e.name);
        const cls = (e.cls || clsOf[e.name]) + (can ? " pick" : "") + (o && o.picked && !on ? " dim" : "");
        const tt = sv("title", {}, e.name + ": " + n0(e.count) + " (" + pct(e.count, total) + ")" + (can ? "\n\n" + pickTip(e.name, on) : ""));
        const click = can ? (ev) => o.onPick(e.name, ev.ctrlKey || ev.metaKey) : null;
        if (frac > 0.9999) {
          svg.append(sv("circle", { class: "qseg ring " + cls, cx: c, cy: c, r: (ro + ri) / 2, "stroke-width": ro - ri, onclick: click }, tt));
        } else {
          const p = (r, a) => (c + r * Math.cos(a)).toFixed(2) + " " + (c + r * Math.sin(a)).toFixed(2);
          const big = a1 - a0 > Math.PI ? 1 : 0;
          svg.append(sv("path", { class: "qseg " + cls, "stroke-width": 2, d: `M ${p(ro, a0)} A ${ro} ${ro} 0 ${big} 1 ${p(ro, a1)} L ${p(ri, a1)} A ${ri} ${ri} 0 ${big} 0 ${p(ri, a0)} Z`, onclick: click }, tt));
        }
        a0 = a1;
      }
      svg.append(sv("text", { class: "qpiet", x: c, y: c + 5, "text-anchor": "middle" }, sv("title", {}, n0(total)), shortCount(total)));
      card.append(h("div", { class: "qrow" }, svg, h("ul", { class: "qkey" }, rows.map((e) => {
        const can = canPick(e), on = can && inPick(o.picked, e.name);
        return h("li", { class: on ? "picked" : o && o.picked && can ? "dim" : null }, h("span", { class: "sw " + (e.cls || clsOf[e.name]) }),
          can ? h("button", { type: "button", class: "qlink kn", "aria-pressed": on ? "true" : "false", title: pickTip(e.name, on), onclick: (ev) => o.onPick(e.name, ev.ctrlKey || ev.metaKey) }, e.name)
            : h("span", { class: "kn" }, e.name),
          h("span", { class: "kc", title: n0(e.count) }, shortCount(e.count) + " · " + pct(e.count, total)));
      }))));
      return card;
      function canPick(e) { return !!o && !e.cls && o.can(e.name); }
    }

    // Tooltips: a client shows every reverse-DNS name the daemon has for it.  Whois is a popup (right-click ▸ Whois):
    // the daemon caches the answer and asks the registry from the picked node.
    const whoisText = (w) => {
      if (w.kind === "ip") {
        if (!w.found) return w.domain + " — " + w.note;
        return [w.domain, w.network && "Network: " + w.network, w.netname && "Name: " + w.netname, w.org && "Organization: " + w.org, w.country && "Country: " + w.country,
          w.origin && "Origin AS: " + w.origin, "From: " + w.server].filter(Boolean).join("\n");
      }
      if (!w.found) return w.domain + " — " + w.note;
      return [w.domain, w.registrar && "Registrar: " + w.registrar, w.registrant && "Registrant: " + w.registrant, w.registered && "Registered: " + w.registered,
        w.updated && "Updated: " + w.updated, w.expires && "Expires: " + w.expires, (w.name_servers || []).length && "Name servers: " + w.name_servers.join(", "), "From: " + w.server].filter(Boolean).join("\n");
    };
    // A row is a button: picking a client lists what it asked for in Top Domains, picking a
    // domain lists who asked for it in Top Clients.  o.picked is this list's picked row,
    // o.note says the list is filtered, o.onClear drops that filter.
    // Clear: forget the counts and the top lists (of every node when the Node menu says Cluster)
    async function clearStats() {
      const all = state.target === CLUSTER;
      if (!confirm("Clear the statistics" + (all ? " of every node in the cluster" : " of this node") + "?\n\nThe counts, the chart and the top lists start again from nothing. This cannot be undone.")) return;
      try {
        const r = (await api("POST", "/api/qstats/clear", {})).data || {};
        const bad = (r.nodes || []).filter((n) => !n.ok);
        await load();
        if (bad.length) say(status, "bad", "Cleared, except on: " + bad.map((n) => n.name + " (" + n.error + ")").join(", "));
        else say(status, "info", "The statistics are cleared.");
      } catch (e) { if (e.message !== "unauthenticated") say(status, "bad", "Not cleared: " + e.message); }
    }

    // Scan: an nmap of a client, run on the picked node; a popup with the report when it is done
    function scanPopup(addr) {
      textPopup("Scan " + addr, async (put, live) => {
        let j = (await api("POST", "/api/scan", { client: addr })).data;
        while (j.state === "running") {
          await new Promise((r) => setTimeout(r, 3000));
          if (!live()) return;
          j = (await api("GET", "/api/scan?client=" + encodeURIComponent(addr))).data;
        }
        put(j.text || "nmap printed nothing");
      });
    }

    // A popup with text in it that a function fills in (and can fill in again: Run again): Whois, Ping, Traceroute.
    // run(put, live) calls put(text) as often as it likes and returns when done; live() says whether the popup still wants it.
    function textPopup(title, run, extra) {
      const out = h("pre", { class: "nt-out", tabindex: "0", "aria-live": "off" }, "…");
      const again = h("button", { class: "btn", type: "button", disabled: true }, "Run again");
      const d = h("dialog", { class: "cv-dialog nt-dialog", "aria-label": title });
      let alive = true, round = 0;
      const close = () => { alive = false; try { d.close(); } catch (_) { /* closed */ } d.remove(); };
      d.addEventListener("close", () => { alive = false; d.remove(); });
      d.append(h("button", { class: "dlg-x", type: "button", "aria-label": "Close", title: "Close", onclick: close }, "✕"), h("h2", {}, title), out,
        h("div", { class: "toolbar" }, extra || null, again, h("button", { class: "btn", type: "button", onclick: close }, "Close")));
      root.append(d);
      d.showModal();
      const go = async () => {
        const me = ++round;
        const live = () => alive && me === round;
        again.disabled = true;
        out.textContent = "…";
        const put = (text) => { if (!live()) return; const end = out.scrollTop + out.clientHeight >= out.scrollHeight - 4; out.textContent = text; if (end) out.scrollTop = out.scrollHeight; };
        try { await run(put, live); } catch (e) { if (live() && e.message !== "unauthenticated") out.textContent = e.message; }
        if (live()) again.disabled = false;
      };
      again.addEventListener("click", go);
      go();
    }
    // Ping / Traceroute of a client address or a domain: ping or mtr run on the picked node, shown as it comes in
    // a traceroute as a table, with the host names or the addresses (the daemon looks the names up as the hops appear, so the box can be ticked at any time)
    let traceNames = false;
    try { traceNames = localStorage.getItem("nt_trace_names") === "1"; } catch (_) { /* no storage */ }
    const traceText = (j, names) => {
      if (!j.hops || !j.hops.length) return j.text || "";
      const who = (x) => (names && x.name ? x.name : x.addr) || "???";
      const w = Math.max(7, ...j.hops.map((x) => who(x).length));
      const f = (v) => v.toFixed(1).padStart(7);
      return (j.text || "").split("\n")[0] + "\n" + "".padEnd(w + 4) + "  " + "Loss%".padStart(6) + " " + "Snt".padStart(4) + " " + ["Last", "Avg", "Best", "Wrst"].map((x) => x.padStart(7)).join(" ") + "\n" +
        j.hops.map((x, i) => String(i + 1).padStart(2) + ". " + who(x).padEnd(w) + "  " + (x.loss.toFixed(1) + "%").padStart(6) + " " + String(x.sent).padStart(4) + " " + [x.last, x.avg, x.best, x.worst].map(f).join(" ")).join("\n") + "\n";
    };
    function netTool(kind, name) {
      let putFn = null, last = null;
      const box = h("input", { type: "checkbox", checked: traceNames });
      const show = () => { if (putFn && last) putFn(kind === "trace" ? traceText(last, box.checked) : last.text); };
      box.addEventListener("change", () => { traceNames = box.checked; try { localStorage.setItem("nt_trace_names", traceNames ? "1" : "0"); } catch (_) { /* no storage */ } show(); });
      const extra = kind === "trace" ? h("label", { class: "nt-opt", title: "Show the host name of each hop where it has one; untick for the addresses" }, box, " Resolve names") : null;
      textPopup((kind === "ping" ? "Ping " : "Traceroute ") + name, async (put, live) => {
        putFn = put;
        let j = (await api("POST", "/api/nettool", { kind, client: name })).data;
        for (;;) {
          last = j;
          if (j.text) show();
          if (j.state !== "running") return;
          await new Promise((r) => setTimeout(r, 1000));
          if (!live()) return;
          j = (await api("GET", "/api/nettool?kind=" + kind + "&client=" + encodeURIComponent(name))).data;
        }
      }, extra);
    }
    function whoisPopup(name) {
      textPopup("Whois " + name, async (put) => put(whoisText((await api("GET", "/api/whois?domain=" + encodeURIComponent(name))).data)));
    }

    // Lookup: what this node's resolver says about a client address (its reverse names) or a domain (addresses, CNAME, MX, NS, TXT)
    function lookupPopup(name) {
      textPopup("Lookup " + name, async (put) => put((await api("GET", "/api/dnslookup/full?lookup=" + encodeURIComponent(name))).data.text));
    }
    // Flush: drop a domain from the answer cache of every node (whatever the Node menu says); the popup says how many answers went
    function flushPopup(name) {
      textPopup("Flush " + name, async (put) => {
        const r = (await api("POST", "/api/cache/flush", { domain: name })).data || {};
        const bad = (r.nodes || []).filter((n) => !n.ok);
        put(r.flushed + " cached answer" + (r.flushed === 1 ? "" : "s") + " for " + (r.name || name) + " dropped on " + ((r.nodes || []).length > 1 ? "every node" : "this node") +
          (bad.length ? "\nNot reached: " + bad.map((n) => n.name + " (" + n.error + ")").join(", ") : ""));
      });
    }
    // Copy: the address or the name to the clipboard
    async function copyAddr(text) {
      try { await navigator.clipboard.writeText(text); } catch (_) { /* no permission: nothing copied */ }
    }
    // Limit…: a rate of its own for one client (Settings ▸ client_limits, "ADDRESS RATE"); 0 removes it
    async function setClientLimit(addr, rate, key = "client_limits") {
      try {
        const cfg = (await api("GET", "/api/config")).config;
        cfg.dns = cfg.dns || {};
        const list = (cfg.dns[key] || []).filter((x) => x.trim().split(/\s+/)[0] !== addr);
        if (rate > 0) list.push(addr + " " + rate);
        if (list.length) cfg.dns[key] = list; else delete cfg.dns[key];
        await api("PUT", "/api/config", { config: cfg, note: (key === "domain_limits" ? "Domain" : "Client") + " limit from Statistics: " + addr + (rate > 0 ? " " + rate + " queries/s" : " removed") });
        await load();
      } catch (e) { if (e.message !== "unauthenticated") say(status, "bad", "Limit not saved: " + e.message); }
    }
    function askLimit(addr, current, key = "client_limits") {
      const input = h("input", { type: "text", inputmode: "numeric", autocomplete: "off", spellcheck: "false", value: current ? String(current) : "", placeholder: "queries per second", "aria-label": "Queries per second" });
      const err = h("div", { "aria-live": "polite" });
      const d = h("dialog", { class: "cv-dialog", "aria-label": "Limit " + addr });
      const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
      d.addEventListener("close", () => d.remove());
      d.append(h("h2", {}, "Limit " + addr),
        h("form", { onsubmit: (ev) => {
          ev.preventDefault();
          const v = input.value.trim();
          if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 10000000) { errorBox(err, "Write a number of queries per second, 1 to 10000000."); return; }
          close(); setClientLimit(addr, Number(v), key);
        } },
        h("label", { class: "f wide" }, "Queries per second", input), err,
        h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, "Save"),
          current ? h("button", { class: "btn", type: "button", onclick: () => { close(); setClientLimit(addr, 0, key); } }, "Remove limit") : null,
          h("button", { class: "btn", type: "button", onclick: close }, "Cancel"))));
      root.append(d);
      d.showModal();
      input.focus(); input.select();
    }

    // adds a row "any client / name / keyword" at the end of the shared Policy-Based Resolution table and saves it
    async function addPolicyRow(name, keyword, client, dest) {
      client = client || "*";
      try {
        const cfg = (await api("GET", "/api/config")).config;
        cfg.dns = cfg.dns || {};
        const list = cfg.dns.policy || [];
        const same = list.findIndex((r) => (r.client || "*") === client && String(r.name || "*").toLowerCase() === name.toLowerCase());
        if (same >= 0) { say(status, "bad", "There already is a policy row for " + (client === "*" ? name : client + " asking for " + name) + " (row " + (same + 1) + ", " + ((list[same].servers || []).join(", ") || "no servers") + "). Edit it on Configure ▸ DNS ▸ Resolution."); return; }
        list.push(dest ? { client, name, servers: [], dest } : { client, name, servers: [keyword] });
        cfg.dns.policy = list;
        await api("PUT", "/api/config", { config: cfg, note: "Policy row from Statistics: " + (dest ? "rewrite to " + dest : keyword) + " for " + (client === "*" ? name : client + " / " + name) });
        await load();
        say(status, cfg.dns.policy_on === false ? "warn" : "info", "Added policy row 1: " + (client === "*" ? name : client + " asking for " + name) + " → " + (dest || keyword) + "." + (cfg.dns.policy_on === false ? " Policy-Based Resolution is switched off, so it does nothing until you switch it on (Configure ▸ DNS ▸ Resolution)." : ""));
      } catch (e) { if (e.message !== "unauthenticated") say(status, "bad", "Not added: " + e.message); }
    }

    // the row Block writes: this client, any name, answered NODATA
    let blockRules = [];   // the Block rows of the policy table (any client cell but "*"), for the icon after a client's name
    let nameRules = [];   // the policy rows that apply to every client, in table order, for the icon after a domain
    let domainLimitRules = [];   // domain_limits in order: the first line that matches a name is its own rate
    let limitRules = [];   // client_limits in order, the first line that matches a client is its own rate
    const KEYWORD_ROWS = ["null", "nxdomain", "nodata", "refused"];
    const isRewriteRow = (r, name) => (r.client || "*") === "*" && String(r.name || "").toLowerCase() === name.toLowerCase() && !!String(r.dest || "").trim() && String(r.dest).trim() !== "*" &&
      ((r.servers || []).length === 0 || ((r.servers || []).length === 1 && String(r.servers[0]).toLowerCase() === "pool"));
    // What the table does with a domain (the icon after it): the first row from the top that applies to every client (client "*") and whose name
    // covers the domain decides, like the daemon: a keyword row blocks it (🚫), a Destination-name row rewrites it (✏️), any other row (a pool row,
    // other servers) lets it through and ends the search.  A name can be exact, "*.name" (the name and everything below it), a pattern with "*"
    // or "?" inside a label, or "*" (every name).
    const nameMatcher = (cell) => {
      const t = String(cell || "*").trim().toLowerCase().replace(/\.$/, "");
      if (t === "" || t === "*") return { all: true, test: () => true };
      const wild = (p, x) => new RegExp("^" + p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^.]*").replace(/\?/g, "[^.]") + "$").test(x);
      if (!/[*?]/.test(t.startsWith("*.") ? t.slice(2) : t)) {
        if (t.startsWith("*.")) { const base = t.slice(2); return /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/.test(base) ? { test: (d) => d === base || d.endsWith("." + base) } : null; }
        return /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/.test(t) ? { exact: true, test: (d) => d === t } : null;
      }
      let rest = t, any = false;
      if (rest.startsWith("*.")) { any = true; rest = rest.slice(2); }
      const labels = rest.split(".");
      if (labels.some((l) => !/^[a-z0-9_*?-]{1,63}$/.test(l))) return null;
      if (labels.filter((l) => l === "**").length > 3 || !labels.some((l) => !/[*?]/.test(l)) && labels.includes("**")) return null;   // the daemon refuses these
      if (labels.includes("**")) {   // "**" is any number of whole labels, none included (a leading "*." counts as one)
        const pat = any ? ["**", ...labels] : labels;
        return { test: (d) => {
          const ls = d.split(".");
          let prev = Array(ls.length + 1).fill(false); prev[0] = true;
          for (const p of pat) {
            const cur = Array(ls.length + 1).fill(false);
            for (let j = 0; j <= ls.length; j++) cur[j] = p === "**" ? (prev[j] || (j > 0 && cur[j - 1])) : j > 0 && prev[j - 1] && wild(p, ls[j - 1]);
            prev = cur;
          }
          return prev[ls.length];
        } };
      }
      return { test: (d) => { let ls = d.split("."); if (any) { if (ls.length < labels.length) return false; ls = ls.slice(ls.length - labels.length); } else if (ls.length !== labels.length) return false; return labels.every((p, i) => wild(p, ls[i])); } };
    };
    const nameRulesOf = (cfg) => {
      const out = [];
      for (const r of ((cfg.dns || {}).policy || [])) {
        const c = String(r.client || "*").trim().toLowerCase();
        if (c !== "*" && c !== "any") continue;   // a row for particular clients does not decide for every client
        const m = nameMatcher(r.name);
        if (!m) continue;
        const sv = r.servers || [], k = sv.length === 1 ? String(sv[0]).toLowerCase() : "";
        let kind = "pass", dest = "";
        if (KEYWORD_ROWS.includes(k)) kind = "block", dest = k;
        else if (String(r.dest || "").trim() && String(r.dest).trim() !== "*" && (sv.length === 0 || k === "pool")) kind = "rewrite", dest = String(r.dest).trim();
        out.push({ m, kind, dest, text: String(r.name || "*").trim() });
      }
      return out;
    };
    const nameDecision = (name) => {
      const d = String(name).toLowerCase().replace(/\.$/, ""), hit = [];
      for (const r of nameRules) {
        if (!r.m.test(d)) continue;
        if (r.kind === "pass") break;                              // lets the domain through: the rows below are not reached
        if (r.m.all) { if (hit.length) break; return null; }       // every name: not marked one by one (unless a row above names it)
        hit.push(r);
      }
      if (!hit.length) return null;
      const same = hit.filter((r) => r.kind === hit[0].kind), own = same.find((r) => r.m.exact);
      return own ? { ...own, exact: true } : { ...same[0], exact: false };
    };
    // the speedometer after a rate-limited client: an outline dome with ticks, a needle and a hub, in blue (an SVG built from nodes, never markup)
    const gaugeIcon = () => sv("svg", { class: "qgauge", viewBox: "0 0 24 22", "aria-hidden": "true", fill: "none", stroke: "#1e88e5", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round" },
      sv("path", { d: "M4.8 18.5 A8.7 8.7 0 1 1 19.2 18.5 Z" }),
      sv("path", { d: "M12 5.8 V7.6 M7 8.6 L8.2 9.8 M17 8.6 L15.8 9.8" }),
      sv("path", { d: "M12 15 L15.6 9.4" }),
      sv("circle", { cx: "12", cy: "15", r: "1.3", fill: "#1e88e5" }));
    // addresses and networks as numbers, to tell which clients a rule covers (the same matching the daemon does)
    const ipNum = (t) => {
      let str = String(t).trim().toLowerCase(), v4 = null;
      const m4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(str);
      if (m4) { const o = m4.slice(1).map(Number); if (o.some((x) => x > 255)) return null; return { v: 4, n: BigInt(((o[0] * 256 + o[1]) * 256 + o[2]) * 256 + o[3]) }; }
      if (!/^[0-9a-f:.]+$/.test(str) || !str.includes(":")) return null;
      const em = /(\d+\.\d+\.\d+\.\d+)$/.exec(str);
      if (em) { const q = ipNum(em[1]); if (!q) return null; const hx = q.n.toString(16).padStart(8, "0"); str = str.slice(0, -em[1].length) + hx.slice(0, 4) + ":" + hx.slice(4); }
      const parts = str.split("::");
      if (parts.length > 2) return null;
      const side = (x) => (x === "" ? [] : x.split(":"));
      const a = side(parts[0]), b = parts.length === 2 ? side(parts[1]) : [];
      const fill = parts.length === 2 ? 8 - a.length - b.length : 0;
      if ((parts.length === 1 && a.length !== 8) || fill < (parts.length === 2 ? 1 : 0)) return null;
      const all = [...a, ...Array(fill).fill("0"), ...b];
      if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
      return { v: 6, n: BigInt("0x" + all.map((g) => g.padStart(4, "0")).join("")) };
    };
    const netOf = (t) => {
      const [a, len] = String(t).split("/");
      const ip = ipNum(a);
      if (!ip) return null;
      const w = ip.v === 4 ? 32 : 128;
      let bits = len === undefined ? w : Number(len);
      if (/^::ffff:/i.test(a) && len !== undefined && ip.v === 4) bits -= 96;   // ::ffff:a.b.c.d/N is a.b.c.d/(N-96)
      if (!Number.isInteger(bits) || bits < 0 || bits > w) return null;
      return { v: ip.v, n: ip.n, bits, w };
    };
    const inNet = (net, ip) => net && ip && net.v === ip.v && (net.bits === 0 || (ip.n >> BigInt(net.w - net.bits)) === (net.n >> BigInt(net.w - net.bits)));
    const limitedOf = (cfg) => ((cfg.dns || {}).client_limits || []).map((x) => x.trim().split(/\s+/)).filter((f) => f.length === 2 && Number(f[1]) > 0 && netOf(f[0]))
      .map((f) => ({ net: netOf(f[0]), text: f[0], rate: Number(f[1]) }));
    // the rule that decides for a client: the most specific limit (a line for one address beats the network around it, as in the daemon),
    // and a block written for the client's own address before one that covers it through a network, a list or an exclusion
    const limitedBy = (addr) => {
      const ip = ipNum(addr);
      let best = null;
      for (const r of limitRules) if (inNet(r.net, ip) && (!best || r.net.bits > best.net.bits)) best = r;
      return best && { ...best, host: best.net.bits === best.net.w };
    };
    const domainLimitsOf = (cfg) => ((cfg.dns || {}).domain_limits || []).map((x) => x.trim().split(/\s+/)).filter((f) => f.length === 2 && Number(f[1]) > 0)
      .map((f) => {
        const t = f[0].toLowerCase().replace(/\.$/, "");
        const esc = (x) => x.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
        let re;
        if (t === "*") re = /^.*$/;
        else if (/^\*\.[^*?]+$/.test(t)) re = new RegExp("^(?:.*\\.)?" + esc(t.slice(2)) + "$");
        else re = new RegExp("^" + esc(t) + "$");
        return { re, text: f[0], rate: Number(f[1]), exact: !/[*?]/.test(t) };
      });
    const domainLimitedBy = (name) => { const d = String(name).toLowerCase().replace(/\.$/, ""); return domainLimitRules.find((x) => x.re.test(d)) || null; };
    const blockedBy = (addr) => {
      const ip = ipNum(addr), hit = [];
      for (const r of blockRules) {
        if (r.not.some((n) => inNet(n, ip)) || (r.pos.length && !r.pos.some((n) => inNet(n, ip)))) continue;
        if (!r.block) break;                       // a row that lets this client through (or sends it elsewhere) ends the search
        if (r.everyone) { if (hit.length) break; return null; }   // every client is blocked: not marked one by one (unless a row above names it)
        hit.push(r);
      }
      const own = hit.find((r) => r.pos.some((n) => n.bits === n.w && inNet(n, ip)));
      return own ? { ...own, host: true } : hit[0] ? { ...hit[0], host: false } : null;
    };
    // the rows of the policy table that answer for every name (name "*"), in table order, with whether each blocks: the first one that
    // matches a client decides for it (the daemon reads the table from the top), so a row that lets a client through ends the search
    const blockedOf = (cfg) => {
      const out = [];
      for (const r of ((cfg.dns || {}).policy || [])) {
        if (String(r.name || "*") !== "*") continue;
        const pos = [], not = [];
        let ok = true, any = false;
        for (const f of String(r.client || "*").trim().split(/[,\s]+/).filter(Boolean)) {
          if (f === "*" || f.toLowerCase() === "any") { any = true; continue; }
          const n = netOf(f.startsWith("!") ? f.slice(1) : f);
          if (!n) { ok = false; break; }
          (f.startsWith("!") ? not : pos).push(n);
        }
        if (ok) out.push({ pos, not, any: any || !pos.length && !not.length, everyone: any || !pos.length && !not.length, text: String(r.client || "*").trim(), block: isBlockRow(r, r.client || "*") });
      }
      return out;
    };
    const isBlockRow = (r, client) => (r.client || "*") === client && String(r.name || "*") === "*" && (r.servers || []).length === 1 && String(r.servers[0]).toLowerCase() === "nodata";
    async function unblockClient(client) {
      try {
        const cfg = (await api("GET", "/api/config")).config;
        const list = (cfg.dns && cfg.dns.policy) || [];
        const keep = list.filter((r) => !isBlockRow(r, client));
        if (keep.length === list.length) { say(status, "warn", client + " is not blocked any more."); return; }
        cfg.dns.policy = keep;
        await api("PUT", "/api/config", { config: cfg, note: "Policy row removed from Statistics: unblock " + client });
        await load();
        say(status, "info", "Unblocked " + client + ": its policy row was removed.");
      } catch (e) { if (e.message !== "unauthenticated") say(status, "bad", "Not unblocked: " + e.message); }
    }
    // a domain: the rows that answer exactly this name with a keyword for every client
    const isNameRow = (r, name) => (r.client || "*") === "*" && String(r.name || "").toLowerCase() === name.toLowerCase() && (r.servers || []).length === 1 && KEYWORD_ROWS.includes(String(r.servers[0]).toLowerCase());
    async function unblockName(name, rewrite) {
      try {
        const cfg = (await api("GET", "/api/config")).config;
        const list = (cfg.dns && cfg.dns.policy) || [];
        const keep = list.filter((r) => !(rewrite ? isRewriteRow(r, name) : isNameRow(r, name)));
        if (keep.length === list.length) { say(status, "warn", name + " has no such policy row any more."); return; }
        cfg.dns.policy = keep;
        await api("PUT", "/api/config", { config: cfg, note: "Policy row removed from Statistics: " + (rewrite ? "remove rewrite of " : "unblock ") + name });
        await load();
        say(status, "info", (rewrite ? "Rewrite of " + name + " removed" : "Unblocked " + name) + ": its policy row was removed.");
      } catch (e) { if (e.message !== "unauthenticated") say(status, "bad", "Not unblocked: " + e.message); }
    }
    // Rewrite…: a small dialog for the Destination name of the row (an address, records, or another name to ask for)
    function askRewrite(name) {
      const input = h("input", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: "10.5.5.5   or   other.example.com", "aria-label": "Answer with" });
      const err = h("div", { "aria-live": "polite" });
      const d = h("dialog", { class: "cv-dialog", "aria-label": "Rewrite " + name });
      const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
      d.addEventListener("close", () => d.remove());
      d.append(h("h2", {}, "Rewrite " + name),
        h("form", { onsubmit: (ev) => {
          ev.preventDefault();
          const v = input.value.trim();
          if (!v) { errorBox(err, "Write an address, or the name to ask for instead."); return; }
          if (v.length > 253 || /[\s]{2,}/.test(v)) { errorBox(err, "That is too long or not valid."); return; }
          close(); addPolicyRow(name, "", "*", v);
        } },
        h("label", { class: "f wide" }, "Answer with", input,
          h("span", { class: "hint" }, "An address (10.5.5.5, or 10.5.5.5, 2001:db8::5) makes the name that address. A name (other.example.com) asks the servers for that name instead and answers as if it were " + name + ". Records such as A 10.5.5.5; TTL 300 or CNAME host.example.com work too.")),
        err,
        h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, "Rewrite"), h("button", { class: "btn", type: "button", onclick: close }, "Cancel"))));
      root.append(d);
      d.showModal();
      input.focus();
    }
    async function domainMenu(e, name) {
      e.preventDefault(); e.stopPropagation();
      let has = false, rewritten = false, limit = 0;
      try {
        const dns = (await api("GET", "/api/config")).config.dns || {};
        const own = (dns.domain_limits || []).map((x) => x.trim().split(/\s+/)).find((f) => f[0] === name.toLowerCase());
        limit = own ? Number(own[1]) || 0 : 0;
        const list = dns.policy || [];
        has = list.some((r) => isNameRow(r, name)); rewritten = list.some((r) => isRewriteRow(r, name));
      } catch (_) { /* offer Block and Rewrite */ }
      rowMenu([["Whois", () => whoisPopup(name)], ["Lookup", () => lookupPopup(name)], "-",
        ["Ping", () => netTool("ping", name)], ["Traceroute", () => netTool("trace", name)], "-",
        ["Copy", () => copyAddr(name)], "-",
        ["Flush", () => flushPopup(name)],
        ["Limit…" + (limit ? " (" + limit + "/s)" : ""), () => askLimit(name.toLowerCase(), limit, "domain_limits")],
        ...(rewritten ? [["Remove rewrite", () => unblockName(name, true)]]
          : [["Rewrite…", () => askRewrite(name)], has ? ["Unblock", () => unblockName(name)] : ["Block", () => addPolicyRow(name, "nodata")]])])(e);
    }
    // Name…: give a client a name by hand (Settings ▸ client_names); an empty name removes it
    async function setClientName(addr, name, old) {
      try {
        const cfg = (await api("GET", "/api/config")).config;
        cfg.dns = cfg.dns || {};
        const names = Object.assign({}, cfg.dns.client_names || {});
        if (name) names[addr] = name; else delete names[addr];
        if (Object.keys(names).length) cfg.dns.client_names = names; else delete cfg.dns.client_names;
        await api("PUT", "/api/config", { config: cfg, note: "Client name from Statistics: " + addr + (name ? " is " + name : " name removed") });
        await load();
        if (!name) { say(status, "info", "The name of " + addr + " was removed (DNS was not changed)."); return; }
        say(status, "info", addr + " is now named " + name + "; registering it in DNS…");
        try {
          const r = (await api("POST", "/api/regname", { client: addr, name, old: old || "" })).data || {};
          say(status, r.ok ? "info" : "bad", (r.ok ? "Registered " + name + ": " : "The name is saved, but DNS registration failed: ") + (r.lines || []).join("; ") + (r.ok || !r.error || (r.lines || []).length ? "" : r.error));
        } catch (e2) { if (e2.message !== "unauthenticated") say(status, "bad", "The name is saved, but DNS registration failed: " + e2.message); }
      } catch (e) { if (e.message !== "unauthenticated") say(status, "bad", "Name not saved: " + e.message); }
    }
    function askName(addr, current) {
      const input = h("input", { type: "text", autocomplete: "off", spellcheck: "false", maxlength: "64", value: current || "", placeholder: "e.g. ann-pc.corp.example", "aria-label": "Name" });
      const err = h("div", { "aria-live": "polite" });
      const d = h("dialog", { class: "cv-dialog", "aria-label": "Name " + addr });
      const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
      d.addEventListener("close", () => d.remove());
      d.append(h("h2", {}, "Name " + addr),
        h("form", { onsubmit: (ev) => {
          ev.preventDefault();
          const v = input.value.trim();
          const lc = v.toLowerCase().replace(/\.$/, "");
          if (v && !(lc.split(".").length >= 2 && lc.split(".").every((l) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l)))) { errorBox(err, "Give the full host name: at least two parts separated by dots, using letters, digits, - and _ (e.g. ann-pc.corp.example)."); return; }
          close(); setClientName(addr, lc, current);
        } },
        h("label", { class: "f wide" }, "Name", input,
          h("span", { class: "hint" }, "The full host name. It is shown under the address in Top Clients instead of the reverse-DNS name, found by the Filter box, shared by the cluster, and registered in DNS: an update for its A/AAAA record and the PTR record of the address goes to the primary server of each zone. Renaming also removes the old name's record. Empty removes the name and leaves DNS as it is.")),
        err,
        h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, "Save"), h("button", { class: "btn", type: "button", onclick: close }, "Cancel"))));
      root.append(d);
      d.showModal();
      input.focus(); input.select();
    }
    async function clientMenu(e, addr, entry) {
      e.preventDefault(); e.stopPropagation();
      let blocked = false, limit = 0;
      try {
        const dns = (await api("GET", "/api/config")).config.dns || {};
        blocked = (dns.policy || []).some((r) => isBlockRow(r, addr));
        const own = (dns.client_limits || []).map((x) => x.trim().split(/\s+/)).find((f) => f[0] === addr);
        limit = own ? Number(own[1]) || 0 : 0;
      } catch (_) { /* offer Block */ }
      const manual = !!(entry && entry.manual), host = (entry && entry.host) || "";
      rowMenu([["Whois", () => whoisPopup(addr)], ["Lookup", () => lookupPopup(addr)], "-",
        ["Ping", () => netTool("ping", addr)], ["Traceroute", () => netTool("trace", addr)], ["Scan", () => scanPopup(addr)], "-",
        ["Copy", () => copyAddr(addr)], "-",
        ...(host ? [["Rename…", () => askName(addr, host)], ...(manual ? [["Remove name", () => setClientName(addr, "")]] : [])] : [["Name…", () => askName(addr, "")]]),
        ["Limit…" + (limit ? " (" + limit + "/s)" : ""), () => askLimit(addr, limit)],
        blocked ? ["Unblock", () => unblockClient(addr)] : ["Block", () => addPolicyRow("*", "nodata", addr)]])(e);
    }

    // the filter box of a top list: the server keeps only the names that contain the text (everything it counted, not only
    // the ten shown), a moment after the typing stops
    function onFilter(withHost, text) {
      if (withHost) cFilter = text.trim().toLowerCase(); else dFilter = text.trim().toLowerCase();
      clearTimeout(filterTimer);
      filterTimer = setTimeout(load, 300);
    }
    const TOP_PAGE = 10, TOP_PAGE_PLAIN = 12;   // rows with a host name under them are taller, so the list without them holds more and the two cards stay level
    function topTable(title, items, total, withHost, o) {
      const filtered = !!(withHost ? cFilter : dFilter);
      const pk = withHost ? "c" : "d";
      const size = withHost ? TOP_PAGE : TOP_PAGE_PLAIN;
      const pages = Math.max(1, Math.ceil(items.length / size));
      topPage[pk] = Math.min(Math.max(topPage[pk], 0), pages - 1);
      const from = topPage[pk] * size;
      const rows = items.slice(from, from + size);   // every result is listed, a page at a time
      const go = (d) => () => { topPage[pk] += d; draw(last); };
      const pager = h("span", { class: "pager" },
        h("span", { class: "muted small" }, (rows.length ? (from + 1) + "–" + (from + rows.length) : "0") + " of " + items.length),
        h("button", { class: "btn small", type: "button", "aria-label": "Previous page", disabled: topPage[pk] === 0, onclick: go(-1) }, "‹"),
        h("span", { class: "muted small" }, "Page " + (topPage[pk] + 1) + " of " + pages),
        h("button", { class: "btn small", type: "button", "aria-label": "Next page", disabled: topPage[pk] >= pages - 1, onclick: go(1) }, "›"));
      const mine = withHost ? "Client" : "Domain";
      return h("div", { class: "card qcard" }, h("header", { class: "bar" }, h("h2", {}, tc(title)), h("span", { class: "grow" }),
        h("input", { type: "text", class: "qfilter", placeholder: "Filter (AND, OR, !not)", "aria-label": "Filter " + (withHost ? "clients" : "domains") + ", words may be joined by AND or OR, and ! or NOT leaves a word out", autocomplete: "off", spellcheck: "false",
          value: withHost ? cFilter : dFilter, oninput: (ev) => onFilter(withHost, ev.currentTarget.value),
          onkeydown: (ev) => { if (ev.key === "Escape" && ev.currentTarget.value) { ev.currentTarget.value = ""; onFilter(withHost, ""); } } }),
        items.length ? csvButton(title, () => withHost
          ? [["Client", "Host names", "Queries", "Share %"], ...items.map((e) => [e.name, (e.hosts && e.hosts.length ? e.hosts : e.host ? [e.host] : []).join("; "), e.count, csvShare(e.count, total)])]
          : [["Domain", "Queries", "Share %"], ...items.map((e) => [e.name, e.count, csvShare(e.count, total)])]) : null,
        ),
        h("div", { class: "hint qnote" }, o.note ? [o.note, " ", h("button", { class: "qlink", type: "button", onclick: o.onClear }, "Show all")] : "\u00a0"),
        h("div", { class: "body flush" }, rows.length
          ? h("div", { class: "scroll" }, h("table", { class: "qtop" + (withHost ? "" : " plain") }, h("thead", {}, h("tr", {}, h("th", {}, mine), h("th", { class: "num" }, "Queries"), h("th", { class: "num" }, "Share"))),
            h("tbody", {}, rows.map((e) => h("tr", { class: inPick(o.picked, e.name) ? "picked" : null,
              // right-click a domain: add a Policy-Based Resolution row for it
              oncontextmenu: e.name === "(others)" ? null : (ev) => (withHost ? clientMenu(ev, e.name, e) : domainMenu(ev, e.name)) },
              h("td", {}, e.name === "(others)" ? h("div", { class: "muted" }, e.name)
                : (() => {
                  const tail = withHost ? "\n\nClick: show what this client asked for (Ctrl-click: add more clients)" : "\n\nClick: show who asked for this domain (Ctrl-click: add more domains)";
                  const head = withHost ? (e.hosts && e.hosts.length ? e.hosts.join("\n") : "No reverse DNS name known (yet)") : "";
                  const b = h("button", { type: "button", class: "qlink mono", "data-name": e.name, "aria-pressed": inPick(o.picked, e.name) ? "true" : "false",
                    title: withHost ? head + tail : e.name + tail,   // a long domain is cut in the cell; the tooltip has all of it
                    onclick: (ev) => o.onPick(e.name, ev.ctrlKey || ev.metaKey) }, e.name);
                  const nd = withHost ? null : nameDecision(e.name), dl = withHost ? null : domainLimitedBy(e.name);
                  const dmark = dl ? h("span", { class: "qblocked" + (dl.exact ? "" : " qdim"), role: "img", "aria-label": "rate limited",
                    title: "Rate limited to " + dl.rate + " queries per second for all clients together" + (dl.exact ? ". Right-click ▸ Limit to change or remove it." : " (" + dl.text + "). Edit it on Configure ▸ DNS ▸ Clients ▸ Per-domain limits.") }, gaugeIcon()) : null;
                  const blk = withHost ? blockedBy(e.name) : null, lim = withHost ? limitedBy(e.name) : null;
                  const marks = withHost ? [
                    blk ? h("span", { class: "qblocked" + (blk.host ? "" : " qdim"), role: "img", "aria-label": "blocked",
                      title: blk.text === e.name ? "Blocked: this client gets no answers (a Policy-Based Resolution row). Right-click ▸ Unblock to remove it."
                        : "Blocked: this client gets no answers (the Policy-Based Resolution row for " + blk.text + "). Edit it on Configure ▸ DNS ▸ Resolution." }, "🚫") : null,
                    lim ? h("span", { class: "qblocked" + (lim.host ? "" : " qdim"), role: "img", "aria-label": "rate limited",
                      title: "Rate limited to " + lim.rate + " queries per second" + (lim.text === e.name ? ". Right-click ▸ Limit to change or remove it." : " (" + lim.text + "). Edit it on Configure ▸ DNS ▸ Clients ▸ Per-client limits.") }, gaugeIcon()) : null,
                  ].filter(Boolean) : [];
                  return marks.length
                    ? h("div", { class: "qname" }, b, ...marks)
                    : nd ? h("div", { class: "qname" }, b, h("span", { class: "qblocked" + (nd.exact ? "" : " qdim"), role: "img", "aria-label": nd.kind === "block" ? "in the Policy-Based Resolution table" : "rewritten",
                      title: (nd.kind === "block" ? "Answered by the Policy-Based Resolution table: " + nd.dest.toUpperCase() + " for every client" : "Rewritten by the Policy-Based Resolution table: answered with " + nd.dest + " for every client") +
                        (nd.exact ? ". " + (nd.kind === "block" ? "Edit it on Configure ▸ DNS ▸ Resolution." : "Right-click ▸ Remove rewrite to undo it.") : " (the row for " + nd.text + "). Edit it on Configure ▸ DNS ▸ Resolution.") }, nd.kind === "block" ? "🚫" : "✏️"), dmark)
                    : dmark ? h("div", { class: "qname" }, b, dmark)
                    : b;
                })(),
                e.host ? h("div", { class: "muted small" }, e.host) : null),
              h("td", { class: "num", title: n0(e.count) }, shortCount(e.count)), h("td", { class: "num" }, pct(e.count, total)))))))
          : h("div", { class: "empty" }, filtered ? "Nothing matches “" + (withHost ? cFilter : dFilter) + "”." : "No queries in this range.")),
        h("footer", { class: "qpager" }, pager));
    }

    const shareBase = (d) => { const k = Object.keys(KINDS).find((x) => KINDS[x] === sel); return k ? d.sums[k] : d.sums.total; };
    const kindLabel = (sep = " — ") => { const s = SERIES.find((x) => KINDS[x.key] === sel); return s ? sep + s.label : ""; };   // the donuts say "Query types — No Error", the top lists "Top Clients: No Error"
    // picking a client clears the domain and the other way round: one drill-down at a time
    // Ctrl-click (Cmd on a Mac) adds a row to what is picked, or takes it off again; the picks travel as a comma-separated list
    function inPick(picked, name) { return !!picked && picked.split(",").includes(name); }
    function pickText(picked) { const l = picked.split(","); return l.length > 3 ? l.length + " picked (" + l.slice(0, 2).join(", ") + ", …)" : l.join(", "); }
    function togglePick(cur, name, add) {
      if (name === "") return "";
      const l = cur ? cur.split(",") : [];
      if (!add) return l.length === 1 && l[0] === name ? "" : name;
      const i = l.indexOf(name);
      if (i >= 0) l.splice(i, 1); else l.push(name);
      return l.join(",");
    }
    // a transport the daemon keeps the clients of: not the plain UDP / TCP of counts made before the split, not "Other"
    const PROTO_PICKABLE = (n) => /^(UDP|TCP|DoT|DoH) · IPv[46]$/.test(n);
    const pickTip = (name, on) => on ? "Click: list every client again (Ctrl-click: take this transport off)" : "Click: list in Top Clients only the clients that used " + name + " (Ctrl-click: add it to the transports picked)";
    function pickP(p, add) { const v = togglePick(pickProto, p, add); if (v === pickProto) return; pickProto = v; if (v) pickDomain = ""; load(); }
    function pickC(c, add) { const v = togglePick(pickClient, c, add); if (v === pickClient) return; pickClient = v; pickDomain = ""; load(); }
    function pickD(n, add) { const v = togglePick(pickDomain, n, add); if (v === pickDomain) return; pickDomain = v; pickClient = ""; if (v) pickProto = ""; load(); }
    function pick(kind) {
      const was = qpsView || clientsView;
      qpsView = clientsView = false;   // any other tile goes back to counting queries
      if (kind === sel) { if (was && last) draw(last); return; }
      sel = kind;
      load();
    }
    function toggleQps() { qpsView = !qpsView; clientsView = false; if (last) draw(last); }
    function toggleClients() { clientsView = !clientsView; qpsView = false; if (last) draw(last); }

    function draw(d) {
      last = d;
      state.statsLong = d.step >= 600 && d.to - d.from > 20 * 3600;
      clear(status);
      drawTiles(d);
      drawChart(d);
      clear(pies).append(donut("Query types" + kindLabel(), d.types, TYPE_CLS, 8), donut("Transport" + kindLabel(), d.protos, PROTO_CLS, 6, { picked: pickProto, onPick: pickP, can: PROTO_PICKABLE }));
      const sumOf = (l) => l.reduce((a, e) => a + e.count, 0);
      const tk = [range, sel, pickClient, pickDomain, pickProto, cFilter, dFilter].join("|");   // a different question starts on page one
      if (tk !== topKey) { topKey = tk; topPage = { c: 0, d: 0 }; }
      fill(tops, 
        topTable("Top Clients" + kindLabel(": "), d.clients, pickDomain || (pickProto && d.proto) ? sumOf(d.clients) : shareBase(d), true,
          { picked: pickClient, onPick: pickC, onClear: () => (pickDomain ? pickD("") : pickP("")),
            note: pickDomain ? "Clients that asked for " + pickText(pickDomain)
              : !pickProto ? ""
              : d.proto ? "Clients that used " + pickText(d.proto)
              : "Every client: this node keeps no clients by transport (update it to v619 or later)" }),
        topTable("Top Domains" + kindLabel(": "), d.domains, pickClient ? sumOf(d.domains) : shareBase(d), false,
          { picked: pickDomain, onPick: pickD, note: pickClient ? "Domains that " + pickText(pickClient) + " asked for" : "", onClear: () => pickC("") }));
      clear(cnote).append(...clusterNote(d.cluster));   // which nodes are added together, when the Node menu says Cluster
      foot.hidden = true;
    }

    // the recent dynamic DNS updates (always the latest ones, whatever the range)
    function drawUpdates(list) {
      const at = (u) => { const d = new Date(u.at * 1000); return [h("div", { class: "small" }, d.toLocaleTimeString()), h("div", { class: "muted small" }, d.toLocaleDateString())]; };
      fill(upds, h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc("Recent dynamic updates")), h("span", { class: "grow" }),
        h("span", { class: "muted small" }, list.length ? "the last " + list.length + " of this node, newest first" : ""),
        list.length ? csvButton("Recent dynamic updates", () => [["Time (UTC)", "Client", "Zone", "Changes", "More changes", "Primary", "Primary address", "Result", "Note"],
          ...list.map((u) => [csvIso(u.at), u.client, u.zone, (u.changes || []).join("; "), u.more || 0, u.primary, u.addr, u.result, u.note])]) : null),
        h("div", { class: "body flush" }, list.length
          ? h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["When", "Client", "Zone", "Changes", "Primary", "Result"].map((c) => h("th", {}, c)))),
            h("tbody", {}, list.map((u) => h("tr", {},
              h("td", {}, at(u)),
              h("td", { class: "mono small" }, u.client),
              h("td", { class: "mono small" }, u.zone),
              h("td", {}, u.changes.map((c) => h("div", { class: "mono small" }, c)), u.more ? h("div", { class: "muted small" }, "… and " + n0(u.more) + " more") : null),
              h("td", { class: "wrap" }, u.addr ? [h("div", { class: "small" }, u.primary), h("div", { class: "muted small mono" }, u.addr)] : h("div", { class: "muted small" }, u.note || "not delivered")),
              h("td", {}, h("span", { class: "pill " + (u.ok ? "ok" : "bad") }, u.result)))))))
          : h("div", { class: "empty" }, "No dynamic DNS updates yet."))));
    }

    async function load() {
      const my = ++seq;
      try {
        const wantUpd = sel === "update"; // the card of recent updates belongs to the Updates tile
        const [d, u] = await Promise.all([fetchData(), wantUpd ? api("GET", "/api/dnsupdates").then((r) => r.data.updates, () => null) : null,
          api("GET", "/api/config").then((r) => { blockRules = blockedOf(r.config); limitRules = limitedOf(r.config); domainLimitRules = domainLimitsOf(r.config); nameRules = nameRulesOf(r.config); }, () => null)]);
        if (my !== seq) return;
        lastAt = Date.now();
        draw(d);
        if (wantUpd && u) drawUpdates(u); else clear(upds);
      } catch (e) { fail(status)(e); }
    }

    function setRange(r) {
      range = r;
      for (const [id, b] of rangeBtns) b.setAttribute("aria-pressed", id === r ? "true" : "false");
      customRow.classList.toggle("hidden", r !== "custom");
      if (r === "custom" && !fromIn.value) {
        const f = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        toIn.value = f(new Date()); fromIn.value = f(new Date(Date.now() - 6 * 3600 * 1000));
      }
      if (r !== "custom") load();
    }

    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        rangeBtns = new Map(RANGES.map(([id, label]) => [id, h("button", { type: "button", class: "seg", "aria-pressed": id === range ? "true" : "false", onclick: () => setRange(id) }, label)]));
        fromIn = h("input", { type: "datetime-local", "aria-label": "From" });
        toIn = h("input", { type: "datetime-local", "aria-label": "To" });
        customRow = h("span", { class: "qcustom hidden" }, fromIn, " to ", toIn,
          h("button", { class: "btn", type: "button", onclick: load }, "Apply"), h("span", { class: "muted small" }, " only the last 30 days exist"));
        bar = h("div", { class: "toolbar qbar" }, h("span", { class: "segs", role: "group", "aria-label": "Time range" }, [...rangeBtns.values()]),
          h("button", { class: "btn", type: "button", title: isGw() ? "Pick this node or Cluster to clear" : "Forget the counts and top lists", disabled: isGw() ? "" : null, onclick: clearStats }, "Clear"), customRow);
        tiles = h("div", { class: "qtiles" });
        chartBox = h("div", { class: "card qchartcard" });
        pies = h("div", { class: "qpies" });
        tops = h("div", { class: "grid2" });
        upds = h("div", { class: "qupd" });
        foot = h("p", { class: "hint" });
        cnote = h("div", {});
        main.append(status, bar, cnote, tiles, h("div", { class: "card" }, h("div", { class: "body" }, chartBox)), pies, tops, upds, foot);
        setRange(range);
      },
      async poll() {
        if (range === "custom") return;
        if (Date.now() - lastAt >= REFRESH_MS) await load();
      },
    };
  })();

  // ── Node, Monitor  (CLI: --host) ─────────────────────────────────────────────
  // CPU, memory, disk and network use of the machine, sampled every 10 s by the daemon and
  // kept in memory for 30 days.  The picked node (top-bar Node menu) is the one shown.
  VIEWS.host = (() => {
    const SVGNS = "http://www.w3.org/2000/svg";
    const sv = (tag, attrs, ...kids) => {
      const el = document.createElementNS(SVGNS, tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k.startsWith("on")) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v);
      }
      for (const kid of kids.flat(Infinity)) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
      return el;
    };
    const RANGES = [["1h", "Last Hour"], ["1d", "Last Day"], ["7d", "Last Week"], ["30d", "Last Month"], ["custom", "Custom"]];
    const REFRESH_MS = 10000;
    const pc = (v) => (v == null || v < 0 ? "–" : v.toFixed(v < 10 ? 1 : 0) + "%");
    const bits = (v) => (v == null || v < 0 ? "–" : v >= 1e9 ? (v / 1e9).toFixed(2) + " Gb/s" : v >= 1e6 ? (v / 1e6).toFixed(v >= 1e8 ? 0 : 2) + " Mb/s" : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e5 ? 0 : 1) + " kb/s" : Math.round(v) + " b/s");
    const bytes = (v) => { let f = Number(v) || 0; for (const u of ["B", "KiB", "MiB", "GiB", "TiB"]) { if (f < 1024 || u === "TiB") return (u === "B" ? f : f.toFixed(1)) + " " + u; f /= 1024; } return ""; };
    const niceMax = (v, floor) => {
      if (v <= floor) return floor;
      const p = Math.pow(10, Math.floor(Math.log10(v)));
      for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
      return 10 * p;
    };
    const stamp = (sec, step, long) => {
      const d = new Date(sec * 1000);
      const hm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
      return step >= 3600 || long ? d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + hm : hm;
    };

    let status, bar, cnote, tiles, charts, tables, neigh, foot, rangeBtns, fromIn, toIn, customRow;
    let range = "1h", lastAt = 0, seq = 0;

    // One line chart: series = [{ label, cls, values, text(i) }]; values below 0 are gaps.
    function lineChart(title, d, series, o) {
      const n = d.cpu.length;
      const peak = Math.max(0, ...series.flatMap((s) => s.values));
      const max = o.fixedMax || niceMax(peak, o.floor || 10);
      const W = 620, H = 230, L = axisMargin([0, 1, 2, 3, 4].map((g) => o.axis((max * g) / 4)), 62), R = 12, T = 12, B = 28, pw = W - L - R, ph = H - T - B;
      const x = (i) => L + (n <= 1 ? pw / 2 : (pw * i) / (n - 1));
      const y = (v) => T + ph - (ph * Math.min(v, max)) / max;
      const svg = sv("svg", { class: "qchart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": title + " over time" });
      for (let g = 0; g <= 4; g++) {
        const v = (max * g) / 4;
        svg.append(sv("line", { class: "qgrid", x1: L, x2: W - R, y1: y(v), y2: y(v) }), sv("text", { class: "qax", x: L - 6, y: y(v) + 4, "text-anchor": "end" }, o.axis(v)));
      }
      const ticks = Math.min(8, n);
      const long = d.step >= 600 && d.to - d.from > 20 * 3600;
      for (let k = 0; k < ticks; k++) {
        const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
        svg.append(sv("text", { class: "qax", x: x(i), y: H - 8, "text-anchor": k === 0 ? "start" : k === ticks - 1 ? "end" : "middle" }, stamp(d.start + i * d.step, d.step, long)));
      }
      for (const s of series) {
        let path = "", pen = false;
        s.values.forEach((v, i) => { if (v < 0) { pen = false; return; } path += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1); pen = true; });
        if (path) svg.append(sv("path", { class: "qline " + s.cls, d: path }));
      }
      const cross = sv("line", { class: "qcross hidden", y1: T, y2: T + ph });
      const dots = series.map((s) => sv("circle", { class: "qdot hidden " + s.cls, r: 4, cx: 0, cy: 0 }));
      const tip = sv("g", { class: "qtip hidden" });
      const tipBg = sv("rect", { class: "qtipbg", rx: 6, width: 250, height: 20 + 18 * (series.length + 1) });
      const tipHead = sv("text", { class: "qtiph", x: 10, y: 17 });
      const tipRows = series.map((s, k) => sv("g", { transform: `translate(10 ${36 + 18 * k})` }, sv("rect", { class: s.cls + " sw", width: 10, height: 10, y: -9, rx: 2 }), sv("text", { class: "qtipt", x: 16, y: 0 }, "")));
      tip.append(tipBg, tipHead, ...tipRows);
      const hit = sv("rect", { class: "qhit", x: L, y: T, width: pw, height: ph,
        onmousemove: (e) => {
          const r = svg.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / pw) * (n - 1))));
          cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.classList.remove("hidden");
          series.forEach((s, k) => { const v = s.values[i]; dots[k].classList.toggle("hidden", v < 0); dots[k].setAttribute("cx", x(i)); dots[k].setAttribute("cy", v < 0 ? 0 : y(v)); });
          tipHead.textContent = new Date((d.start + i * d.step) * 1000).toLocaleString();
          series.forEach((s, k) => { tipRows[k].lastChild.textContent = s.label + ": " + (s.values[i] < 0 ? "no data" : s.text(i)); });
          const tx = x(i) > W / 2 ? x(i) - 260 : x(i) + 12;
          tip.setAttribute("transform", `translate(${tx} ${T + 6})`); tip.classList.remove("hidden");
        },
        onmouseleave: () => { cross.classList.add("hidden"); tip.classList.add("hidden"); dots.forEach((dt) => dt.classList.add("hidden")); } });
      svg.append(cross, ...dots, hit, tip);
      const legend = series.length > 1 || o.legend ? h("div", { class: "qlegend" }, series.map((s) => h("span", { class: "qchip " + s.cls }, h("span", { class: "sw" }), s.label))) : null;
      // the chart's numbers: one row per sample, the busiest sample of the interval beside the average where there is one; a gap is an empty cell
      const sampleRows = () => {
        const cell = (v) => (v < 0 ? "" : csvNum(v));
        return [["Time (UTC)", ...series.flatMap((s) => [s.label + " (" + o.unit + ")", ...(s.peaks ? [s.label + " peak (" + o.unit + ")"] : [])])],
          ...Array.from({ length: n }, (_, i) => [csvIso(d.start + i * d.step), ...series.flatMap((s) => [cell(s.values[i]), ...(s.peaks ? [cell(s.peaks[i])] : [])])])];
      };
      return h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc(title)), h("span", { class: "grow" }), csvButton(title, sampleRows)), h("div", { class: "body" }, legend, svg));
    }

    function draw(d) {
      const n = d.now;
      clear(status);
      if (!n.at) { clear(tiles); clear(charts).append(h("div", { class: "empty" }, "No sample yet: the daemon has only just started.")); clear(tables); return; }
      const tile = (cls, label, value, sub) => h("div", { class: "qtile " + cls }, h("div", { class: "qv" }, value), h("div", { class: "qs" }, sub || "\u00a0"), h("div", { class: "ql" }, label));
      // the fullest real disk; tiny system mounts (under 1 GiB) only count when nothing bigger exists
      const big = (n.fs || []).filter((f) => f.total >= 1 << 30);
      const topFS = (big.length ? big : n.fs || []).reduce((a, f) => (!a || f.pct > a.pct ? f : a), null);
      clear(tiles).append(
        tile("t1", "CPU", pc(n.cpu_pct), n.cores + (n.cores === 1 ? " core" : " cores") + " · load " + n.load[0].toFixed(2)),
        tile("t3", "Memory", pc(n.mem_pct), bytes(n.mem_used) + " of " + bytes(n.mem_total)),
        tile("t4", "Disk space", topFS ? pc(topFS.pct) : "–", topFS ? topFS.mount + " · " + bytes(topFS.used) + " of " + bytes(topFS.total) : ""),
        tile("t2", "Disk I/O", pc(n.io_pct), "busiest disk, time busy"),
        tile("t5", "Network in", bits(n.rx_bps), n.net_util_pct >= 0 ? "busiest link " + pc(n.net_util_pct) : "link speed unknown"),
        tile("t6", "Network out", bits(n.tx_bps), ""));
      const cpuT = (i) => pc(d.cpu[i]) + " (peak " + pc(d.cpu_max[i]) + ")";
      const fsCls = ["t4", "t5", "t6", "t7", "t8", "t-other"];
      const ioT = (i) => pc(d.io[i]) + " (peak " + pc(d.io_max[i]) + ")";
      const diskSeries = [{ label: "I/O busy", cls: "t2", values: d.io, peaks: d.io_max, text: ioT }].concat((d.fs || []).map((f, k) => ({ label: f.mount + " used", cls: fsCls[k % fsCls.length], values: f.pct, text: (i) => pc(f.pct[i]) })));
      clear(charts).append(
        lineChart("CPU utilization", d, [{ label: "CPU", cls: "t1", values: d.cpu, peaks: d.cpu_max, text: cpuT }], { unit: "%", floor: 10, axis: (v) => (Number.isInteger(v) ? v : v.toFixed(1)) + "%" }),
        lineChart("Memory utilization", d, [{ label: "Memory", cls: "t3", values: d.mem, text: (i) => pc(d.mem[i]) }], { unit: "%", floor: 10, axis: (v) => (Number.isInteger(v) ? v : v.toFixed(1)) + "%" }),
        lineChart("Disk utilization", d, diskSeries, { unit: "%", fixedMax: 100, axis: (v) => (Number.isInteger(v) ? v : v.toFixed(1)) + "%", legend: true }),
        lineChart("Network utilization", d, [
          { label: "In", cls: "t5", values: d.rx, peaks: d.rx_max, text: (i) => bits(d.rx[i]) + " (peak " + bits(d.rx_max[i]) + ")" },
          { label: "Out", cls: "t6", values: d.tx, peaks: d.tx_max, text: (i) => bits(d.tx[i]) + " (peak " + bits(d.tx_max[i]) + ")" }], { unit: "bits/s", floor: 1000, axis: (v) => bits(v) }));
      const fsRows = (n.fs || []).map((f) => h("tr", {}, h("td", { class: "mono" }, f.mount), h("td", {}, f.device + " · " + f.type), h("td", { class: "num" }, bytes(f.used) + " of " + bytes(f.total)), h("td", { class: "num" }, pc(f.pct))));
      const ifList = (n.ifaces || []).filter((i) => !/(^| )lo$/.test(i.name));   // "lo", or "node lo" in the cluster view
      const ifRows = ifList.map((i) => h("tr", { class: i.counted ? null : "muted" }, h("td", { class: "mono" }, i.name), h("td", { title: i.counted ? null : "Not in the totals" }, i.up ? "up" : "down", i.counted ? "" : " *"),
        h("td", { class: "num" }, i.speed ? i.speed + " Mb/s" : "–"), h("td", { class: "num" }, bits(i.rx_bps)), h("td", { class: "num" }, bits(i.tx_bps)), h("td", { class: "num" }, i.util_pct >= 0 ? pc(i.util_pct) : "–")));
      fill(tables, 
        h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc("Filesystems")), h("span", { class: "grow" }), fsRows.length ? csvButton("Filesystems", () => [["Mount", "Device", "Type", "Used (bytes)", "Total (bytes)", "Use (%)"],
          ...(n.fs || []).map((f) => [f.mount, f.device, f.type, f.used, f.total, csvNum(f.pct)])]) : null), h("div", { class: "body flush" }, fsRows.length
          ? h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Mount"), h("th", {}, "Device"), h("th", { class: "num" }, "Used"), h("th", { class: "num" }, "Use"))), h("tbody", {}, fsRows))
          : h("div", { class: "empty" }, "No disk filesystems found."))),
        h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc("Network interfaces")), h("span", { class: "grow" }), ifRows.length ? csvButton("Network interfaces", () => [["Interface", "State", "Counted in totals", "Speed (Mb/s)", "In (bits/s)", "Out (bits/s)", "Link use (%)"],
          ...ifList.map((i) => [i.name, i.up ? "up" : "down", i.counted ? "yes" : "no", i.speed || "", csvNum(i.rx_bps), csvNum(i.tx_bps), i.util_pct >= 0 ? csvNum(i.util_pct) : ""])]) : null), h("div", { class: "body flush" }, ifRows.length
          ? h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Interface"), h("th", {}, "State"), h("th", { class: "num" }, "Speed"), h("th", { class: "num" }, "In"), h("th", { class: "num" }, "Out"), h("th", { class: "num" }, "Link use"))), h("tbody", {}, ifRows)))
          : h("div", { class: "empty" }, "No interfaces found."))));
      clear(cnote).append(...clusterNote(d.cluster));   // which nodes are added together, when the Node menu says Cluster
      foot.hidden = true;
    }

    async function load() {
      const my = ++seq;
      try {
        let from = range, to = "";
        if (range === "custom") {
          const a = new Date(fromIn.value), b = new Date(toIn.value);
          if (isNaN(a) || isNaN(b) || a >= b) throw new Error("Pick a start that is before the end.");
          from = String(Math.floor(a / 1000)); to = String(Math.floor(b / 1000));
        }
        const r = await api("GET", "/api/host?from=" + encodeURIComponent(from) + (to ? "&to=" + encodeURIComponent(to) : ""));
        if (my !== seq) return;
        lastAt = Date.now();
        draw(r.data);
      } catch (e) { fail(status)(e); }
      loadNeighbors(my);
    }

    // LLDP neighbors of the picked node: the switch and port each interface is plugged into.  Not for the cluster as one
    // (that is a sum), and not while LLDP is off and lldpd is not running.
    async function loadNeighbors(my) {
      if (state.target === CLUSTER) { clear(neigh); return; }
      let st;
      try { st = (await api("GET", "/api/lldp")).data; } catch (e) { if (e.message === "unauthenticated") throw e; clear(neigh); return; }
      if (my !== seq) return;
      if (!st.enabled && !st.running) { clear(neigh); return; }
      const ns = st.neighbors || [];
      const rows = ns.map((n) => h("tr", {},
        h("td", { class: "mono" }, n.interface),
        h("td", { title: n.system_descr || null }, n.system_name || n.chassis_id || "–"),
        h("td", { title: n.port_descr && n.port_descr !== n.port_id ? n.port_id : null }, n.port_descr || n.port_id || "–"),
        h("td", {}, (n.vlans || []).join(", ") || "–"),
        h("td", { class: "mono" }, (n.mgmt_ips || []).join(", ") || "–"),
        h("td", { class: "num" }, n.age || "–")));
      const body = st.error ? h("div", { class: "empty bad-text" }, st.error)
        : !st.running ? h("div", { class: "empty" }, lldpWords(st))
        : rows.length ? h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["Interface", "Switch", "Port", "VLAN", "Management", "Seen"].map((t, i) => h("th", { class: i === 5 ? "num" : null }, t)))), h("tbody", {}, rows)))
        : h("div", { class: "empty" }, "None seen yet.");
      const dl = !st.error && st.running && ns.length ? csvButton("LLDP neighbors", () => [["Interface", "Switch", "Port", "VLAN", "Management", "Seen"],
        ...ns.map((n) => [n.interface, n.system_name || n.chassis_id || "", n.port_descr || n.port_id || "", (n.vlans || []).join("; "), (n.mgmt_ips || []).join("; "), n.age || ""])]) : null;
      clear(neigh).append(h("div", { class: "card" }, h("header", { class: "bar" }, h("h2", {}, tc("LLDP neighbors")), h("span", { class: "grow" }), dl), h("div", { class: "body flush" }, body)));
    }

    function setRange(r) {
      range = r;
      for (const [id, b] of rangeBtns) b.setAttribute("aria-pressed", id === r ? "true" : "false");
      customRow.classList.toggle("hidden", r !== "custom");
      if (r === "custom" && !fromIn.value) {
        const f = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        toIn.value = f(new Date()); fromIn.value = f(new Date(Date.now() - 6 * 3600 * 1000));
      }
      if (r !== "custom") load();
    }

    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        rangeBtns = new Map(RANGES.map(([id, label]) => [id, h("button", { type: "button", class: "seg", "aria-pressed": id === range ? "true" : "false", onclick: () => setRange(id) }, label)]));
        fromIn = h("input", { type: "datetime-local", "aria-label": "From" });
        toIn = h("input", { type: "datetime-local", "aria-label": "To" });
        customRow = h("span", { class: "qcustom hidden" }, fromIn, " to ", toIn,
          h("button", { class: "btn", type: "button", onclick: load }, "Apply"), h("span", { class: "muted small" }, " only the last 30 days exist"));
        bar = h("div", { class: "toolbar qbar" }, h("span", { class: "segs", role: "group", "aria-label": "Time range" }, [...rangeBtns.values()]), customRow);
        tiles = h("div", { class: "qtiles" });
        charts = h("div", { class: "hostcharts" });
        tables = h("div", { class: "hosttables" });
        neigh = h("div", {});
        foot = h("p", { class: "hint" });
        cnote = h("div", {});
        main.append(status, bar, cnote, tiles, charts, tables, neigh, foot);
        setRange(range);
      },
      async poll() {
        if (range === "custom") return;
        if (Date.now() - lastAt >= REFRESH_MS) await load();
      },
    };
  })();

  // ── Log, Monitor  (CLI: --log) ───────────────────────────────────────────────
  VIEWS.log = (() => {
    let status, level, span, count, search, live, info, box, first, timer, tsBtn, tsHold = 0, seq = 0, shown = [];
    // the filters survive a change of node (and of page): the view is built again each time, from these
    const kept = { level: "", span: "1h", count: "1000", q: "", live: true };
    const sel = (label, opts, val, onchange) => {
      const el = h("select", { "aria-label": label, onchange }, opts.map(([v, t]) => h("option", { value: v }, t)));
      el.value = val;
      return el;
    };
    const stamp = (t) => {
      const d = new Date(t);
      if (isNaN(d)) return t || "";
      const day = d.toDateString() === new Date().toDateString() ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " ";
      return day + d.toLocaleTimeString([], { hour12: false });
    };
    const words = () => search.value.trim().split(/\s+/).filter(Boolean);
    // the message with the search words marked
    const marked = (msg) => {
      const w = words();
      if (!w.length) return msg;
      const re = new RegExp("(" + w.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "ig");
      return msg.split(re).map((part, i) => (i % 2 ? h("mark", {}, part) : part));
    };
    function draw(r) {
      const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40; // at the bottom: follow new lines
      shown = r.lines;
      clear(box);
      if (!r.lines.length) box.append(h("div", { class: "empty" }, r.scanned ? "No log line matches these filters." : "The log is empty."));
      box.classList.toggle("nodes", !!r.many);
      for (const l of r.lines) {
        box.append(h("div", { class: "logline lv-" + l.level.toLowerCase() },
          h("span", { class: "lt" }, stamp(l.time)), r.many ? h("span", { class: "ln", title: l._node }, l._node) : null, h("span", { class: "ll" }, l.level), h("span", { class: "lm" }, marked(l.msg))));
      }
      if (stick || first) box.scrollTop = box.scrollHeight;
      clear(info).append(r.matched + " matching line" + (r.matched === 1 ? "" : "s") + " of " + r.scanned + " on disk" +
        (r.truncated ? "; showing the newest " + r.lines.length + " (older ones are cut: narrow the filters or raise the line count)" : "") +
        (r.oldest ? ". The log reaches back to " + when(r.oldest) + "." : "."));
      if ((r.unreached || []).length) info.append(" ", h("span", { class: "bad-text" }, "Not reached: " + r.unreached.join(", ")));
    }
    // Cluster or a gateway: each node's log, asked for with the same filters, merged by time with the node on each line
    async function loadMany(q) {
      const res = await Promise.all(pickedNodes().map((n) => api("GET", nodePath(n, "/api/log?" + q), undefined, true).then((r) => ({ n, v: r.data }), (e) => ({ n, err: e.message }))));
      const ok = res.filter((x) => x.v);
      if (!ok.length) throw new Error(res.map((x) => nodeLabel(x.n) + ": " + x.err).join("; ") || "no node to ask");
      const t = (l) => { const v = Date.parse(l.time); return isNaN(v) ? 0 : v; };
      let lines = [];
      for (const { n, v } of ok) for (const l of v.lines || []) lines.push({ ...l, _node: nodeLabel(n), _t: t(l) });
      lines.sort((a, b) => a._t - b._t);
      const max = Number(count.value), cut = lines.length > max;
      if (cut) lines = lines.slice(lines.length - max);
      const oldest = ok.map((x) => x.v.oldest).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] || "";
      return { many: true, lines, matched: ok.reduce((a, x) => a + x.v.matched, 0), scanned: ok.reduce((a, x) => a + x.v.scanned, 0),
        truncated: cut || ok.some((x) => x.v.truncated), oldest, unreached: res.filter((x) => !x.v).map((x) => nodeLabel(x.n) + " (" + x.err + ")") };
    }
    async function load() {
      const my = ++seq;
      if (first && !box.firstChild) box.append(h("div", { class: "empty" }, many() ? "Reading the log of every node…" : "Reading the log…"));
      const q = new URLSearchParams({ level: level.value, q: search.value.trim(), since: span.value, n: count.value });
      try {
        const r = many() ? await loadMany(q.toString()) : (await api("GET", "/api/log?" + q.toString())).data;
        if (my !== seq) return; // a newer request is on its way
        if (Date.now() > tsHold) clear(status);   // not while the troubleshooting bundle is saying something
        draw(r);
        first = false;
      } catch (e) { fail(status)(e); }
    }
    // the troubleshooting bundle: every node's logs, configuration and state in one .tgz, asked of the node signed in to
    async function tshoot() {
      tsBtn.disabled = true; tsHold = Infinity;
      say(status, "info", "Collecting from every node… this takes up to a minute.");
      try {
        await apiDownload("/api/tshoot/download?capture=1", "dnsdir-tshoot.tgz");
        say(status, "info", "Downloaded. Passwords, the gateway key, tokens and join codes are removed; README.txt in it lists what it holds.");
      } catch (e) { fail(status)(e); }
      tsBtn.disabled = false; tsHold = Date.now() + 20000;
    }
    function download() {
      const text = shown.map((l) => (l._node ? l._node + " " : "") + l.raw).join("\n") + "\n";
      const a = h("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain" })), download: "dnsdir-log.txt" });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    return {
      mount(main) {
        first = true;
        status = h("div", { "aria-live": "polite" });
        level = sel("Level", [["", "All levels"], ["info", "Info and above"], ["warn", "Warnings and errors"], ["error", "Errors only"]], kept.level, () => { kept.level = level.value; load(); });
        span = sel("Time range", [["15m", "Last 15 minutes"], ["1h", "Last hour"], ["6h", "Last 6 hours"], ["1d", "Last 24 hours"], ["7d", "Last 7 days"], ["all", "All of it"]], kept.span, () => { kept.span = span.value; load(); });
        count = sel("Lines", [["200", "200 lines"], ["1000", "1000 lines"], ["5000", "5000 lines"]], kept.count, () => { kept.count = count.value; load(); });
        search = h("input", { type: "search", placeholder: "Filter words (AND, OR, !not)…", "aria-label": "Filter text", spellcheck: "false", class: "grow",
          oninput: () => { kept.q = search.value; clearTimeout(timer); timer = setTimeout(load, 300); } });
        if (state.prefill.log != null) { kept.q = state.prefill.log; state.prefill.log = null; }   // sent here from a server's menu
        search.value = kept.q;
        live = h("input", { type: "checkbox", checked: kept.live, onchange: () => { kept.live = live.checked; } });
        tsBtn = h("button", { class: "btn", type: "button", onclick: tshoot }, "tshoot");
        info = h("div", { class: "hint nomargin" });
        box = h("div", { class: "logbox", tabindex: "0", role: "log", "aria-label": "Log lines" });
        const gw = pickedGw();
        main.append(status, section(gw ? "Log of gateway " + gwLabel(gw) : state.target === CLUSTER ? "Log of the cluster" : "Log",
          h("div", { class: "toolbar tight logbar" }, search, level, span, count,
            h("label", { class: "opt" }, live, " Live")),
          h("div", { class: "toolbar tight" },
            h("button", { class: "btn", type: "button", onclick: load }, "Refresh"),
            h("button", { class: "btn", type: "button", onclick: download }, "Download"),
            tsBtn),
          box, info));
      },
      async poll() {
        if (first || live.checked) await load();
      },
      poll_ms: 3000,
    };
  })();

  // ── Capture, Monitor  (CLI: --capture, --capture-interfaces) ────────────────────
  // One node: a tcpdump-like capture on the node picked in the Node menu, shown live and downloadable as a .tgz (one .pcap in it).
  // Cluster: the same capture on every node at once for a chosen time, one .pcap per node in a .tgz.
  // A gateway: the same on the nodes that serve it, on its interface, only the packets to and from its addresses.
  VIEWS.capture = (() => {
    let keptFilter = "";   // the filter text survives a change of node (the page is built again for each)
    let status, iface, filter, info, box, startBtn, dlBtn, ifs = null, cursor = 0, shown = 0, last = null, running = false;
    let job = null, jobBox, durSel, goBtn, dlJob;
    const ROWS = 1500;
    const cluster = many;
    const sizeText = (n) => (n < 1024 ? n + " bytes" : n < 1048576 ? Math.round(n / 1024) + " KB" : (n / 1048576).toFixed(1) + " MB");

    const ifaceSelect = () => h("select", { "aria-label": "Interface", class: "capif" });
    async function loadIfaces() {
      const r = (await api("GET", "/api/capture/interfaces")).data;
      ifs = r;
      const gw = new Set(r.gateway || []);
      const keep = iface.value;
      clear(iface).append(...r.interfaces.map((i) => h("option", { value: i.name }, i.name + (gw.has(i.name) ? " (gateway)" : "") + (i.up ? "" : " (down)"))));
      const pick = [keep, last && last.iface, ...(r.gateway || []), (r.interfaces.find((i) => i.up && i.name !== "lo") || {}).name, (r.interfaces[0] || {}).name].find((n) => n && r.interfaces.some((i) => i.name === n));
      if (pick) iface.value = pick;
    }
    function addRows(pk) {
      const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      if (box.firstChild && box.firstChild.classList && box.firstChild.classList.contains("empty")) clear(box);
      for (const p of pk) {
        const dns = / DNS /.test(p.summary), arp = /^(ARP|ICMPv6 .*neighbor)/.test(p.summary) || p.summary.startsWith("ARP");
        box.append(h("div", { class: "capline" + (dns ? " dns" : "") + (arp ? " arp" : ""), title: p.len + " bytes" },
          h("span", { class: "ct" }, p.time), h("span", { class: "cs" }, p.summary)));
      }
      shown += pk.length;
      while (box.childNodes.length > ROWS) { box.removeChild(box.firstChild); }
      if (stick) box.scrollTop = box.scrollHeight;
    }
    function empty(text) { clear(box).append(h("div", { class: "empty" }, text)); shown = 0; }
    function setButtons() {
      startBtn.textContent = running ? "Stop" : "Start";   // one button: it starts a capture, and stops a running one
      dlBtn.disabled = !(last && last.count > 0);
    }
    async function refresh(full) {
      const q = full ? 0 : cursor;
      const st = (await api("GET", "/api/capture/packets?since=" + q)).data;
      if (st.cursor < cursor || (last && st.iface !== last.iface && !full)) return refresh(true); // another capture began, or this one was reset
      if (full) { clear(box); shown = 0; }
      if (st.packets.length) addRows(st.packets);
      cursor = st.cursor;
      last = st;
      running = st.running;
      if (!shown && !box.firstChild) empty(st.iface ? "Waiting for packets on " + st.iface + (st.filter ? " matching: " + st.filter : "") + "…" : "Not capturing. Choose an interface and press Start.");
      clear(info).append(!st.iface ? "" :
        (st.running ? "Capturing on " : "Stopped on ") + st.iface + (st.filter ? " · filter: " + st.filter : "") + " · " + st.count + " packet" + (st.count === 1 ? "" : "s") + " kept" +
        (st.seen > st.matched ? " (" + st.seen + " seen, the filter turned away " + (st.seen - st.matched) + ")" : "") +
        " · " + sizeText(st.bytes) + " in the buffer, the newest 5000 or 32 MB");
      setButtons();
    }
    async function start() {
      if (running) return;   // Start is greyed out while capturing; Enter in the filter box does nothing either
      try {
        await api("POST", "/api/capture/start", { iface: iface.value, filter: filter.value.trim() });
        say(status, "ok"); cursor = 0; last = null; empty("Waiting for packets…");
        await refresh(true);
      } catch (e) { fail(status)(e); }
    }
    async function stop() { try { await api("POST", "/api/capture/stop", {}); await refresh(false); } catch (e) { fail(status)(e); } }
    async function clearAll() { try { await api("POST", "/api/capture/clear", {}); empty(running ? "Waiting for packets…" : "Cleared."); await refresh(false); } catch (e) { fail(status)(e); } }

    // ── every node ──
    function drawJob() {
      clear(jobBox);
      if (!job || job.none) return;
      // Nothing to say when it went well (the table does): only while it runs, and when a node could not capture
      const failed = (job.nodes || []).filter((n) => n.status !== "done").length;
      if (job.done && job.error) jobBox.append(h("div", { class: "notice bad", role: "alert" }, job.error));
      else if (job.done && failed) jobBox.append(h("div", { class: "notice bad", role: "alert" }, failed + " of " + job.nodes.length + " nodes could not capture (see the list); the others are in the download."));
      if (job.nodes && job.nodes.length) {
        jobBox.append(h("div", { class: "scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Node", "Interface", "Result", "Packets kept", "Seen", "Size", "Why not"].map((t, i) => h("th", { class: i >= 3 && i <= 5 ? "num" : "" }, t)))),
          h("tbody", {}, job.nodes.map((n) => h("tr", {},
            h("td", {}, n.name, n.self ? " ★" : ""), h("td", { class: "mono" }, n.iface),
            h("td", {}, pill(n.status, n.status === "done" ? "ok" : n.status === "error" ? "bad" : "")),
            h("td", { class: "num" }, n.status === "done" ? String(n.kept) : "–"), h("td", { class: "num" }, n.status === "done" ? String(n.seen) : "–"),
            h("td", { class: "num" }, n.status === "done" ? sizeText(n.bytes) : "–"),
            h("td", {}, n.error || "")))))));
      }
      dlJob.disabled = !(job.done && job.ready);
      goBtn.disabled = !job.done;
    }
    async function pollJob() {
      const r = (await api("GET", "/api/clustercapture/status")).data;
      job = r.none ? null : r;
      drawJob();
    }
    async function goAll() {
      try {
        const gw = pickedGw();
        await api("POST", "/api/clustercapture/start", gw ? { gw: String(gw.group_id), filter: filter.value.trim(), seconds: Number(durSel.value) } : { iface: iface.value, filter: filter.value.trim(), seconds: Number(durSel.value) });
        say(status, "ok");
        await pollJob();
      } catch (e) { fail(status)(e); }
    }

    return {
      async mount(main) {
        cursor = 0; shown = 0; last = null; running = false; job = null; ifs = null;
        status = h("div", { "aria-live": "polite" });
        iface = ifaceSelect();
        filter = h("input", { type: "text", class: "grow", placeholder: "Filter, e.g. host 10.20.0.205 and port 53", "aria-label": "Capture filter", spellcheck: "false", autocomplete: "off", maxlength: "300",
          onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); (cluster() ? goAll : start)(); } } });
        filter.value = keptFilter;
        if (state.prefill.capture) { filter.value = state.prefill.capture; state.prefill.capture = null; }   // sent here from a server's menu: only Start is left
        keptFilter = filter.value;
        filter.addEventListener("input", () => { keptFilter = filter.value; });
        if (cluster()) {
          durSel = h("select", { "aria-label": "How long" }, [["5", "5 seconds"], ["10", "10 seconds"], ["30", "30 seconds"], ["60", "60 seconds"]].map(([v, t]) => h("option", { value: v }, t)));
          durSel.value = "10";
          goBtn = h("button", { class: "btn primary", type: "button", onclick: goAll }, "Capture on all nodes");
          dlJob = h("button", { class: "btn", type: "button", disabled: true, onclick: () => apiDownload("/api/clustercapture/download", "dnsdir-cluster-capture.tgz").catch(fail(status)) }, "Download .tgz");
          jobBox = h("div", {});
          const gw = pickedGw();
          if (gw) goBtn.textContent = "Capture on its nodes";
          main.append(status, section(gw ? "Capture on gateway " + gwLabel(gw) : "Capture on every node",
            h("div", { class: "toolbar tight logbar" }, gw ? h("span", { class: "mono small" }, gw.interface) : iface, filter, durSel, goBtn, dlJob), jobBox));
          if (!gw) await loadIfaces().catch(fail(status));
          await pollJob().catch(fail(status));
          return;
        }
        startBtn = h("button", { class: "btn primary", type: "button", onclick: () => (running ? stop() : start()) }, "Start");
        dlBtn = h("button", { class: "btn", type: "button", disabled: true, onclick: () => apiDownload("/api/capture/download", "dnsdir-capture.tgz").catch(fail(status)) }, "Download .tgz");
        info = h("div", { class: "hint nomargin" });
        box = h("div", { class: "logbox capbox", tabindex: "0", role: "log", "aria-label": "Captured packets" });
        main.append(status, section("Packet capture",
          h("div", { class: "toolbar tight logbar" }, iface, filter, startBtn,
            h("button", { class: "btn", type: "button", onclick: clearAll }, "Clear"), dlBtn),
          box, info));
        empty("Not capturing. Choose an interface and press Start.");
        try { await loadIfaces(); await refresh(true); } catch (e) { fail(status)(e); }
      },
      async poll() {
        if (cluster()) { if (job && !job.done) await pollJob(); return; }
        if (running || (last && !last.iface)) await refresh(false);
      },
      poll_ms: 1000,
    };
  })();

  // ── Anycast, tab strip shared by Monitor and Operate: BGP | OSPF (Configure builds its own) ──
  function anycastTabs(key, label, panes) {
    const NAMES = ["BGP", "OSPF"];
    const buttons = NAMES.map((name, i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
    function show(i, focus) {
      state[key] = i;
      refreshHelp();
      panes.forEach((p, j) => { p.hidden = j !== i; });
      buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
      if (focus) buttons[i].focus();
    }
    const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": label }, buttons);
    strip.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      show((state[key] + d + NAMES.length) % NAMES.length, true);
    });
    show(state[key] >= 0 && state[key] < NAMES.length ? state[key] : 0);
    return strip;
  }
  const BOTH_BLOCKED = "BGP and OSPF are unavailable: dnsdir is installed on this host.";

  // ── Anycast, Monitor  (CLI: --bgp, --ospf) ──────────────────────────────────────────────
  VIEWS.anycaststatus = (() => {
    let boxB, boxO;
    const stateKind = (st) => (st === "Established" ? "ok" : st === "Active" || st === "Connect" || st === "OpenSent" || st === "OpenConfirm" ? "warn" : "bad");
    const ospfKind = (st) => (st === "Full" ? "ok" : st === "Down" || st === "Attempt" ? "bad" : "warn");
    const bfdKind = (st) => (st === "up" ? "ok" : st === "init" ? "warn" : st === "down" ? "bad" : "");
    // the time beside a BFD pill: how long the router takes to drop this node once it goes silent
    const bfdTip = (t) => "The router drops this node after " + t.detect_ms + " ms without a BFD packet (" + t.mult + " × " + Math.round(t.detect_ms / t.mult) + " ms)." +
      (t.peer_detect_ms ? " This node drops the router after " + t.peer_detect_ms + " ms." : "");
    const applied = (a) => ["Last apply", h("span", {}, pill(a.ok ? "ok" : "failed", a.ok ? "ok" : "bad"), ...(a.ok ? [] : [" ", a.detail || "–"]))];

    function draw(st, os) {
      for (const [which, fn] of [["B", buildBGP], ["O", buildOSPF]]) {
        const real = which === "B" ? boxB : boxO, tmp = h("div", {});
        try { fn(tmp, st, os); } finally { morph(real, tmp); }
      }
    }
    function addresses(box, st) {
      box.append(section("Anycast addresses", h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Address", "State", "Why"].map((t) => h("th", {}, t)))),
        h("tbody", {}, st.addresses.length ? st.addresses.map((a) => h("tr", {},
          h("td", { class: "mono" }, a.addr),
          h("td", {}, a.up ? pill("announced", "ok") : pill("withdrawn", "")),
          h("td", {}, a.up ? "" : a.reason || "")))
          : h("tr", {}, h("td", { colspan: 3, class: "empty" }, "None: add an anycast address to a gateway on the Topology page.")))))));
    }
    // built into a detached copy and morphed in: the page keeps its elements (and so its scroll boxes) from one poll to the next
    function buildBGP(box, st) {
      const c = st.config;
      if (st.blocked) { box.append(section("BGP", h("div", { class: "muted" }, BOTH_BLOCKED))); return; }
      if (!c.asn) { box.append(section("BGP", h("div", { class: "muted" }, "BGP is off on this node."))); return; }
      if (c.disabled) { box.append(section("BGP", h("div", { class: "muted" }, "BGP is disabled on this node (AS " + c.asn + ")."))); return; }
      box.append(section("Status", kv([
        ["Local AS", String(c.asn) + (c.router_id ? " · router id " + c.router_id : "")],
        ["FRR", st.installed ? pill("installed", "ok") : pill("not installed", "bad")],
        st.installed ? ["bgpd", st.running ? pill("answering", "ok") : pill("not answering", "bad")] : null,
        applied(st.applied),
      ]), ...(st.notes || []).map((n) => h("div", { class: "muted" }, n))));
      const live = new Map(st.peers.map((p) => [p.peer, p]));
      const row = (n) => {
        const p = live.get(n.peer);
        return h("tr", {}, h("td", { class: "mono" }, n.peer), h("td", {}, String(n.remote_as)), h("td", {}, n.description || ""),
          h("td", {}, n.disabled ? pill("disabled", "") : p ? pill(p.state, stateKind(p.state)) : pill(st.running ? "not known yet" : "–", "")),
          h("td", {}, p && p.bfd ? pill(p.bfd, bfdKind(p.bfd)) : "–", p && p.bfd_timers ? h("span", { class: "hint", title: bfdTip(p.bfd_timers) }, " " + p.bfd_timers.detect_ms + " ms") : null),
          h("td", {}, p && p.state === "Established" ? p.uptime : "–"),
          h("td", {}, p && p.state === "Established" ? String(p.sent) : "–"));
      };
      box.append(section("Neighbors", h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Neighbor", "AS", "Description", "BGP", "BFD", "Up for", "Prefixes sent"].map((t) => h("th", {}, t)))),
        h("tbody", {}, c.neighbors.length ? c.neighbors.map(row) : h("tr", {}, h("td", { colspan: 7, class: "empty" }, "No neighbors yet: add one under Configure → Anycast → BGP.")))))));
      addresses(box, st);
    }
    function buildOSPF(box, st, os) {
      const oc = os.config;
      if (os.blocked) { box.append(section("OSPF", h("div", { class: "muted" }, BOTH_BLOCKED))); return; }
      if (!oc.interfaces.length) { box.append(section("OSPF", h("div", { class: "muted" }, "OSPF is off on this node."))); return; }
      if (oc.disabled) { box.append(section("OSPF", h("div", { class: "muted" }, "OSPF is disabled on this node."))); return; }
      box.append(section("Status", kv([
        ["Router ID", oc.router_id],
        ["FRR", os.installed ? pill("installed", "ok") : pill("not installed", "bad")],
        os.installed ? ["ospfd / ospf6d", os.running ? pill("answering", "ok") : pill("not answering", "bad")] : null,
        applied(os.applied),
      ]), ...(os.notes || []).filter((n) => !/^Nothing is announced/.test(n)).map((n) => h("div", { class: "muted" }, n))));
      const rows = [];
      for (const f of oc.interfaces) {
        const ps = os.peers.filter((p) => p.interface === f.name);
        if (f.disabled || !ps.length) {
          rows.push(h("tr", {}, h("td", { class: "mono" }, f.name), h("td", {}, f.area), h("td", {}, "–"), h("td", {}, "–"),
            h("td", {}, f.disabled ? pill("disabled", "") : pill(os.running ? "no neighbor" : "–", os.running ? "bad" : "")), h("td", {}, "–"), h("td", {}, "–")));
          continue;
        }
        for (const p of ps) {
          rows.push(h("tr", {}, h("td", { class: "mono" }, f.name), h("td", {}, f.area), h("td", { class: "mono" }, p.neighbor), h("td", {}, p.af === "ipv6" ? "OSPFv3" : "OSPFv2"),
            h("td", {}, pill(p.state, ospfKind(p.state))), h("td", {}, p.bfd ? pill(p.bfd, bfdKind(p.bfd)) : "–"), h("td", {}, p.state === "Full" && p.uptime ? p.uptime : "–")));
        }
      }
      box.append(section("Neighbors", h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Interface", "Area", "Neighbor", "Protocol", "State", "BFD", "Up for"].map((t) => h("th", {}, t)))),
        h("tbody", {}, rows)))));
      addresses(box, st);
    }

    const both = async () => { const [a, b] = await Promise.all([api("GET", "/api/bgp"), api("GET", "/api/ospf")]); return [a.data, b.data]; };
    return {
      async mount(main) {
        boxB = h("div", {}); boxO = h("div", {});
        const panes = [h("div", { role: "tabpanel" }, boxB), h("div", { role: "tabpanel" }, boxO)];
        main.append(anycastTabs("anycastMonTab", "Anycast routing", panes), ...panes);
        draw(...(await both()));
      },
      async poll() { draw(...(await both())); },
      poll_ms: 5000,
    };
  })();

  // ── Anycast, Configure  (CLI: --asn, --router-id, --bgp-neighbor-add/-del) ──────
  VIEWS.anycast = (() => {
    let status, settings, nbrs, cfg = null, sel = null, draft = null, rows = new Map(), chain = Promise.resolve();
    const clone = (o) => JSON.parse(JSON.stringify(o));

    function save(next, keepForm) {
      chain = chain.then(async () => {
        try { const st = (await api("PUT", "/api/bgp", next)).data; say(status, "ok"); cfg = st.config; return true; }
        catch (e) { fail(status)(e); if (!keepForm) await load(); return false; }
      });
      return chain;
    }

    function select(key) {
      sel = key;
      for (const [k, tr] of rows) tr.classList.toggle("sel", k === key);
    }

    // a password box with an eye beside it: click to see what is typed, click again to hide it
    function withEye(input) {
      const btn = h("button", { class: "pweye", type: "button", title: "Show password", "aria-label": "Show password", "aria-pressed": "false", onclick: () => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.setAttribute("aria-pressed", String(show));
        btn.title = show ? "Hide password" : "Show password"; btn.setAttribute("aria-label", btn.title);
        btn.classList.toggle("on", show);
      } }, "\u{1F441}");
      return h("div", { class: "pwwrap" }, input, btn);
    }

    function neighborRow(n, idx) {
      const as = h("input", { class: "as", type: "text", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", value: String(n.remote_as), "aria-label": "AS of " + n.peer });
      const desc = h("input", { type: "text", value: n.description || "", maxlength: "60", "aria-label": "Description of " + n.peer });
      const pw = h("input", { type: "password", value: n.password || "", autocomplete: "new-password", "aria-label": "Password for " + n.peer });
      const mh = h("input", { class: "as", type: "text", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", value: n.multihop > 1 ? String(n.multihop) : "", placeholder: "off", "aria-label": "Multihop of " + n.peer });
      // the address can be changed like the rest of the row; "was" tells the server it is the same neighbor
      const peer = h("input", { class: "mono", type: "text", value: n.peer, spellcheck: "false", autocomplete: "off", "aria-label": "Address of " + n.peer });
      const commit = async () => {
        const addr = peer.value.trim() || n.peer;
        const next = clone(cfg);
        next.neighbors[idx] = { peer: addr, remote_as: Number(as.value) || 0, description: desc.value.trim(), password: pw.value, multihop: Number(mh.value) || 0 };
        if (addr === n.peer) { peer.value = n.peer; save(next); return; }
        next.neighbors[idx].was = n.peer;
        if (await save(next)) { if (sel === n.peer) sel = addr; drawNeighbors(); }
      };
      for (const el of [peer, as, desc, pw, mh]) el.addEventListener("change", commit);
      // on/off for this one neighbor (the same as Operate ▸ Anycast): off shuts the session down and keeps the neighbor
      const on = h("input", { type: "checkbox", checked: !n.disabled, disabled: !!cfg.disabled, title: cfg.disabled ? "BGP is switched off on this node" : "Off: the session is shut down and nothing is announced to this neighbor", "aria-label": "Neighbor " + n.peer + " enabled" });
      on.addEventListener("change", () => {
        if (!on.checked && !confirm("Disable neighbor " + n.peer + "?\n\nThe session is shut down and nothing is announced to it. The neighbor is kept.")) { on.checked = true; return; }
        on.disabled = true;
        chain = chain.then(async () => {
          try { await api("POST", "/api/bgp/operate", { peer: n.peer, enabled: on.checked }); say(status, "ok"); } catch (e) { fail(status)(e); }
          await load();
        });
      });
      return h("tr", { "data-peer": n.peer }, h("td", {}, peer), h("td", {}, as), h("td", {}, desc), h("td", {}, withEye(pw)), h("td", {}, mh), h("td", {}, on));
    }

    // the new row: becomes a neighbor once it has an address and an AS
    function draftRow() {
      const peer = h("input", { type: "text", placeholder: "192.0.2.1 or 2001:db8::1", spellcheck: "false", "aria-label": "New neighbor address" });
      const as = h("input", { class: "as", type: "text", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", placeholder: "AS", "aria-label": "New neighbor AS" });
      const desc = h("input", { type: "text", maxlength: "60", placeholder: "optional", "aria-label": "New neighbor description" });
      const pw = h("input", { type: "password", autocomplete: "new-password", placeholder: "optional", "aria-label": "New neighbor password" });
      const mh = h("input", { class: "as", type: "text", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", placeholder: "off", "aria-label": "New neighbor multihop" });
      const commit = async () => {
        if (!peer.value.trim() || !(Number(as.value) > 0)) return; // not complete yet
        const next = clone(cfg);
        next.neighbors.push({ peer: peer.value.trim(), remote_as: Number(as.value), description: desc.value.trim(), password: pw.value, multihop: Number(mh.value) || 0 });
        if (await save(next, true)) { draft = null; sel = peer.value.trim(); drawNeighbors(); }
      };
      for (const el of [peer, as, desc, pw, mh]) el.addEventListener("change", commit);
      draft = { peer, focus: () => peer.focus() };
      return h("tr", { "data-peer": "" }, h("td", {}, peer), h("td", {}, as), h("td", {}, desc), h("td", {}, withEye(pw)), h("td", {}, mh), h("td", {}));
    }

    function drawNeighbors() {
      rows = new Map();
      const add = h("button", { class: "btn small", type: "button", "aria-label": "Add a neighbor", title: "Add a neighbor", onclick: () => {
        if (draft) { draft.focus(); return; }
        const tr = draftRow(); body.append(tr); rows.set("", tr); select(""); draft.focus();
        const e = body.querySelector(".empty"); if (e) e.closest("tr").remove();
      } }, "+");
      const del = h("button", { class: "btn small", type: "button", "aria-label": "Remove the selected neighbor", title: "Remove the selected neighbor", onclick: () => {
        if (sel === null) { say(status, "bad", "Click a neighbor first, then remove it."); return; }
        if (sel === "") { draft = null; drawNeighbors(); return; }
        if (!confirm("Remove neighbor " + sel + "?")) return;
        const next = clone(cfg); next.neighbors = next.neighbors.filter((x) => x.peer !== sel);
        sel = null; save(next).then(drawNeighbors);
      } }, "−");
      const body = h("tbody", {});
      cfg.neighbors.forEach((n, i) => { const tr = neighborRow(n, i); body.append(tr); rows.set(n.peer, tr); });
      draft = null;
      if (!cfg.neighbors.length) body.append(h("tr", {}, h("td", { colspan: 6, class: "empty" }, "No neighbors yet. Press + to add one.")));
      for (const [k, tr] of rows) { const pick = () => select(k); tr.addEventListener("click", pick); tr.addEventListener("focusin", pick); }
      if (sel !== null && !rows.has(sel)) sel = null;
      clear(nbrs).append(section("Neighbors",
        h("div", { class: "toolbar tight" }, add, del),
        h("div", { class: "scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Neighbor", "AS", "Description", "Password", "Multihop", "Enabled"].map((t) => h("th", {}, t)))), body))));
      select(sel);
    }

    function drawSettings() {
      const asn = h("input", { type: "text", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", value: cfg.asn ? String(cfg.asn) : "", placeholder: "64512" });
      const rid = h("input", { type: "text", value: cfg.router_id || "", placeholder: "192.0.2.1 (optional)", spellcheck: "false" });
      const secs = (v, d, label) => h("input", { class: "narrow", type: "text", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", value: String(v || d), "aria-label": label });
      const ka = secs(cfg.keepalive, 3, "Keepalive"), hold = secs(cfg.hold, 9, "Hold time");
      const prepNow = Number(cfg.as_prepend_count) || (cfg.as_prepend ? 3 : 0);   // an older config: on was 3
      const prep = h("select", { "aria-label": "AS Prepend" }, Array.from({ length: 9 }, (_, n) => h("option", { value: String(n), selected: n === prepNow }, n ? String(n) : "0 (off)")));
      const bfd = h("select", { "aria-label": "BFD" }, h("option", { value: "yes", selected: !cfg.bfd_off }, "Yes"), h("option", { value: "no", selected: !!cfg.bfd_off }, "No"));
      const needAS = () => { rid.disabled = !(Number(asn.value) > 0); };   // a router ID means nothing without an AS
      needAS();
      const commit = () => {
        if (!(Number(asn.value) > 0)) rid.value = "";   // clearing the AS clears the router ID with it
        needAS();
        const next = clone(cfg);
        next.asn = Number(asn.value) || 0; next.router_id = rid.value.trim();
        next.keepalive = Number(ka.value) || 0; next.hold = Number(hold.value) || 0;
        delete next.as_prepend;
        if (Number(prep.value) > 0) next.as_prepend_count = Number(prep.value); else delete next.as_prepend_count;
        if (bfd.value === "no") next.bfd_off = true; else delete next.bfd_off;
        save(next);
      };
      asn.addEventListener("input", needAS);
      for (const el of [asn, rid, ka, hold, prep, bfd]) el.addEventListener("change", commit);
      clear(settings).append(section("BGP",
        h("div", { class: "bgprow" },
          h("label", { class: "f" }, h("span", {}, "Local AS number"), asn),
          h("label", { class: "f" }, h("span", {}, "Router ID"), rid),
          h("label", { class: "f" }, h("span", {}, "Keepalive"), ka),
          h("label", { class: "f" }, h("span", {}, "Hold time"), hold),
          h("label", { class: "f" }, h("span", {}, "AS Prepend"), prep),
          h("label", { class: "f" }, h("span", {}, "BFD"), bfd))));
    }

    async function load() {
      cfg = (await api("GET", "/api/bgp")).data.config;
      drawSettings(); drawNeighbors();
    }

    // ── OSPF tab ──
    let ocfg = null, ohost = [], osettings, oifs, osel = null, odraft = null, orows = new Map(), orid = null;

    function osave(next, keepForm) {
      chain = chain.then(async () => {
        try { const st = (await api("PUT", "/api/ospf", next)).data; say(status, "ok"); ocfg = st.config; ohost = st.host_interfaces || ohost; return true; }
        catch (e) { fail(status)(e); if (!keepForm) await oload(); return false; }
      });
      return chain;
    }

    function oselect(key) {
      osel = key;
      for (const [k, tr] of orows) tr.classList.toggle("sel", k === key);
    }

    const LINKS = [["", "Default"], ["point-to-point", "Point-to-point"], ["broadcast", "Broadcast"]];
    const linkSelect = (value, label) => h("select", { "aria-label": label }, ...LINKS.map(([v, t]) => h("option", { value: v, selected: v === (value || "") }, t)));
    const areaInput = (value, label) => h("input", { class: "as", type: "text", autocomplete: "off", value: value && value !== "0.0.0.0" ? value : "", placeholder: "0", spellcheck: "false", "aria-label": label });

    function interfaceRow(f, idx) {
      const area = areaInput(f.area, "Area of " + f.name);
      const link = linkSelect(f.network, "Link type of " + f.name);
      const key = h("input", { type: "password", value: f.password || "", autocomplete: "new-password", maxlength: "16", "aria-label": "Key for " + f.name });
      const commit = () => {
        const next = clone(ocfg);
        next.interfaces[idx] = { name: f.name, area: area.value.trim(), network: link.value, password: key.value };
        osave(next);
      };
      for (const el of [area, link, key]) el.addEventListener("change", commit);
      // on/off for this one interface (the same as Operate ▸ Anycast): off makes it passive, no neighbors, and keeps it
      const on = h("input", { type: "checkbox", checked: !f.disabled, disabled: !!ocfg.disabled, title: ocfg.disabled ? "OSPF is switched off on this node" : "Off: no hellos are sent and no neighbors are formed on this interface", "aria-label": "Interface " + f.name + " enabled" });
      on.addEventListener("change", () => {
        if (!on.checked && !confirm("Disable OSPF on " + f.name + "?\n\nNo hellos are sent and its neighbors go down. The interface is kept.")) { on.checked = true; return; }
        on.disabled = true;
        chain = chain.then(async () => {
          try { await api("POST", "/api/ospf/operate", { interface: f.name, enabled: on.checked }); say(status, "ok"); } catch (e) { fail(status)(e); }
          await oload();
        });
      });
      return h("tr", { "data-iface": f.name }, h("td", { class: "mono" }, f.name), h("td", {}, area), h("td", {}, link), h("td", {}, withEye(key)), h("td", {}, on));
    }

    // the new row: becomes an interface once it has a name
    function draftInterfaceRow() {
      const list = "ospf-host-ifs";
      const name = h("input", { type: "text", list, placeholder: "eth0", spellcheck: "false", autocomplete: "off", "aria-label": "New interface name" });
      const dl = h("datalist", { id: list }, ...ohost.filter((n) => !ocfg.interfaces.some((f) => f.name === n)).map((n) => h("option", { value: n })));
      const area = areaInput("", "New interface area");
      const link = linkSelect("", "New interface link type");
      const key = h("input", { type: "password", autocomplete: "new-password", placeholder: "optional", maxlength: "16", "aria-label": "New interface key" });
      const commit = async () => {
        if (!name.value.trim()) return; // not complete yet
        const rid = orid.value.trim();
        if (!rid) { say(status, "bad", "Enter the router ID first (an IPv4 address that is unique among your routers), then add the interface."); orid.focus(); return; }
        const next = clone(ocfg);
        next.router_id = rid;
        next.interfaces.push({ name: name.value.trim(), area: area.value.trim(), network: link.value, password: key.value });
        if (await osave(next, true)) { odraft = null; osel = name.value.trim(); drawOSPF(); }
      };
      for (const el of [name, area, link, key]) el.addEventListener("change", commit);
      odraft = { name, focus: () => name.focus() };
      return h("tr", { "data-iface": "" }, h("td", {}, name, dl), h("td", {}, area), h("td", {}, link), h("td", {}, withEye(key)), h("td", {}));
    }

    function drawOSPF() {
      // settings
      const rid = h("input", { type: "text", value: ocfg.router_id || "", placeholder: "192.0.2.10", spellcheck: "false", "aria-label": "OSPF router ID" });
      orid = rid;
      const num = (v, d, label) => h("input", { class: "narrow", type: "text", inputmode: "numeric", pattern: "[0-9]*", autocomplete: "off", value: String(v || d), "aria-label": label });
      const hello = num(ocfg.hello, 10, "Hello interval"), dead = num(ocfg.dead, 40, "Dead interval"), metric = num(ocfg.metric, 20, "Metric");
      const commit = () => {
        if (!ocfg.interfaces.length) return; // saved with the first interface (the router ID means nothing without one)
        const next = clone(ocfg);
        next.router_id = rid.value.trim();
        next.hello = Number(hello.value) || 0; next.dead = Number(dead.value) || 0; next.metric = Number(metric.value) || 0;
        if (next.hello === 10) next.hello = 0;
        if (next.dead === 40) next.dead = 0;
        if (next.metric === 20) next.metric = 0;
        osave(next);
      };
      for (const el of [rid, hello, dead, metric]) el.addEventListener("change", commit);
      clear(osettings).append(section("OSPF",
        h("div", { class: "bgprow" },
          h("label", { class: "f" }, h("span", {}, "Router ID"), rid),
          h("label", { class: "f" }, h("span", {}, "Hello interval"), hello),
          h("label", { class: "f" }, h("span", {}, "Dead interval"), dead),
          h("label", { class: "f" }, h("span", {}, "Metric"), metric))));

      // interfaces
      orows = new Map();
      const add = h("button", { class: "btn small", type: "button", "aria-label": "Add an interface", title: "Add an interface", onclick: () => {
        if (odraft) { odraft.focus(); return; }
        const tr = draftInterfaceRow(); body.append(tr); orows.set("", tr); oselect(""); odraft.focus();
        const e = body.querySelector(".empty"); if (e) e.closest("tr").remove();
      } }, "+");
      const del = h("button", { class: "btn small", type: "button", "aria-label": "Remove the selected interface", title: "Remove the selected interface", onclick: () => {
        if (osel === null) { say(status, "bad", "Click an interface first, then remove it."); return; }
        if (osel === "") { odraft = null; drawOSPF(); return; }
        if (!confirm("Remove interface " + osel + " from OSPF?")) return;
        const next = clone(ocfg); next.interfaces = next.interfaces.filter((x) => x.name !== osel);
        osel = null; osave(next).then(drawOSPF);
      } }, "−");
      const body = h("tbody", {});
      ocfg.interfaces.forEach((f, i) => { const tr = interfaceRow(f, i); body.append(tr); orows.set(f.name, tr); });
      odraft = null;
      if (!ocfg.interfaces.length) body.append(h("tr", {}, h("td", { colspan: 5, class: "empty" }, "No interfaces yet. Enter a router ID, then press + to add one.")));
      for (const [k, tr] of orows) { const pick = () => oselect(k); tr.addEventListener("click", pick); tr.addEventListener("focusin", pick); }
      if (osel !== null && !orows.has(osel)) osel = null;
      clear(oifs).append(section("Interfaces",
        h("div", { class: "toolbar tight" }, add, del),
        h("div", { class: "scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Interface", "Area", "Link type", "Key (OSPFv2)", "Enabled"].map((t) => h("th", {}, t)))), body))));
      oselect(osel);
    }

    async function oload() {
      const st = (await api("GET", "/api/ospf")).data;
      ocfg = st.config; ohost = st.host_interfaces || [];
      if (st.blocked) { clear(osettings).append(section("OSPF", h("div", { class: "muted" }, "OSPF is not available here: " + st.blocked + "."))); clear(oifs); return; }
      drawOSPF();
    }

    return {
      async mount(main) {
        status = h("div", { "aria-live": "polite" }); settings = h("div", {}); nbrs = h("div", {});
        osettings = h("div", {}); oifs = h("div", {});
        sel = null; draft = null; osel = null; odraft = null;
        // two tabs: BGP and OSPF.  Both stay in the page; the hidden one is just not shown.
        const TABS = [["BGP", h("div", {}, settings, nbrs)], ["OSPF", h("div", {}, osettings, oifs)]];
        const panes = TABS.map(([, el]) => h("div", { role: "tabpanel" }, el));
        const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
        function show(i, focus) {
          state.anycastTab = i;
          refreshHelp();
          panes.forEach((p, j) => { p.hidden = j !== i; });
          buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
          if (focus) buttons[i].focus();
        }
        const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Anycast routing" }, buttons);
        strip.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          show((state.anycastTab + d + TABS.length) % TABS.length, true);
        });
        show(state.anycastTab >= 0 && state.anycastTab < TABS.length ? state.anycastTab : 0);
        main.append(status, strip, ...panes);
        try { await load(); } catch (e) { fail(status)(e); }
        try { await oload(); } catch (e) { fail(status)(e); }
      },
    };
  })();

  // ── Anycast, Operate  (CLI: --bgp-disable/-enable, --bgp-neighbor-disable/-enable, --ospf-disable/-enable, --ospf-interface-disable/-enable) ──
  VIEWS.anycastop = (() => {
    let status, boxB, boxO;

    async function call(path, body) {
      try { await api("POST", path, body); clear(status); await refresh(); }
      catch (e) { fail(status)(e); }
    }
    const both = async () => { const [a, b] = await Promise.all([api("GET", "/api/bgp"), api("GET", "/api/ospf")]); return [a.data, b.data]; };
    async function refresh() { draw(...(await both())); }

    function draw(st, os) {
      for (const [real, fn] of [[boxB, buildBGP], [boxO, buildOSPF]]) {
        const tmp = h("div", {});
        try { fn(tmp, st, os); } finally { morph(real, tmp); }
      }
    }
    // built into a detached copy and morphed in: the page keeps its elements (and so its scroll boxes) from one poll to the next
    function buildBGP(box, st) {
      const c = st.config;
      if (st.blocked) { box.append(section("BGP", h("div", { class: "muted" }, BOTH_BLOCKED))); return; }
      if (!c.asn) { box.append(section("BGP", h("div", { class: "muted" }, "BGP is off on this node: set it up under Configure → Anycast → BGP."))); return; }
      const live = new Map(st.peers.map((p) => [p.peer, p]));
      const stateOf = (n) => {
        const p = live.get(n.peer);
        if (n.disabled) return pill("disabled", "");
        if (c.disabled) return pill("–", "");
        return p ? pill(p.state, p.state === "Established" ? "ok" : p.state === "Active" || p.state === "Connect" || p.state === "OpenSent" || p.state === "OpenConfirm" ? "warn" : "bad") : pill(st.running ? "not known yet" : "–", "");
      };
      const toggleBGP = h("button", { class: c.disabled ? "btn primary" : "btn danger", type: "button", onclick: () => {
        if (!c.disabled && !confirm("Disable BGP on this node?\n\nIts sessions go down and the anycast addresses are no longer announced from this node by BGP. The settings are kept.")) return;
        call("/api/bgp/operate", { enabled: !!c.disabled });
      } }, c.disabled ? "Enable BGP" : "Disable BGP");
      const row = (n) => h("tr", { tabindex: "0", oncontextmenu: rowMenu([[n.disabled ? "Enable" : "Disable", () => {
          if (c.disabled) return;
          if (!n.disabled && !confirm("Disable neighbor " + n.peer + "?\n\nThe session is shut down and nothing is announced to it. The neighbor is kept.")) return;
          call("/api/bgp/operate", { peer: n.peer, enabled: !!n.disabled });
        }]]) }, h("td", { class: "mono" }, n.peer), h("td", {}, String(n.remote_as)), h("td", {}, n.description || ""), h("td", {}, stateOf(n)));
      box.append(section("BGP",
        kv([["Local AS", String(c.asn)], ["State", c.disabled ? pill("disabled", "") : pill("enabled", "ok")]]),
        h("div", { class: "toolbar" }, toggleBGP)));
      box.append(section("Neighbors", h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Neighbor", "AS", "Description", "BGP"].map((t) => h("th", {}, t)))),
        h("tbody", {}, c.neighbors.length ? c.neighbors.map(row) : h("tr", {}, h("td", { colspan: 5, class: "empty" }, "No neighbors yet: add one under Configure → Anycast → BGP.")))))));
    }
    function buildOSPF(box, st, os) {
      const oc = os.config;
      if (os.blocked) { box.append(section("OSPF", h("div", { class: "muted" }, BOTH_BLOCKED))); return; }
      if (!oc.interfaces.length) { box.append(section("OSPF", h("div", { class: "muted" }, "OSPF is off on this node: set it up under Configure → Anycast → OSPF."))); return; }
      const full = (f) => os.peers.some((p) => p.interface === f.name && p.state === "Full");
      const stateOf = (f) => f.disabled ? pill("disabled", "") : oc.disabled ? pill("–", "") : os.running ? (full(f) ? pill("Full", "ok") : pill("no neighbor", "bad")) : pill("–", "");
      const toggleOSPF = h("button", { class: oc.disabled ? "btn primary" : "btn danger", type: "button", onclick: () => {
        if (!oc.disabled && !confirm("Disable OSPF on this node?\n\nIts neighbors go down and the anycast addresses are no longer announced from this node by OSPF. ospfd and ospf6d are stopped. The settings are kept.")) return;
        call("/api/ospf/operate", { enabled: !!oc.disabled });
      } }, oc.disabled ? "Enable OSPF" : "Disable OSPF");
      const row = (f) => h("tr", { tabindex: "0", oncontextmenu: rowMenu([[f.disabled ? "Enable" : "Disable", () => {
          if (oc.disabled) return;
          if (!f.disabled && !confirm("Disable OSPF on " + f.name + "?\n\nNo hellos are sent and its neighbors go down. The interface is kept.")) return;
          call("/api/ospf/operate", { interface: f.name, enabled: !!f.disabled });
        }]]) }, h("td", { class: "mono" }, f.name), h("td", {}, f.area), h("td", {}, f.network || "default"), h("td", {}, stateOf(f)));
      box.append(section("OSPF",
        kv([["Router ID", oc.router_id], ["State", oc.disabled ? pill("disabled", "") : pill("enabled", "ok")]]),
        h("div", { class: "toolbar" }, toggleOSPF)));
      box.append(section("Interfaces", h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Interface", "Area", "Link type", "OSPF"].map((t) => h("th", {}, t)))),
        h("tbody", {}, oc.interfaces.map(row))))));
    }

    return {
      async mount(main) {
        status = h("div", { "aria-live": "polite" }); boxB = h("div", {}); boxO = h("div", {});
        const panes = [h("div", { role: "tabpanel" }, boxB), h("div", { role: "tabpanel" }, boxO)];
        main.append(status, anycastTabs("anycastOpTab", "Anycast routing", panes), ...panes);
        try { await refresh(); } catch (e) { fail(status)(e); }
      },
      async poll() { await refresh(); },
      poll_ms: 5000,
    };
  })();

  // ── Scheduler  (CLI: --schedule, --schedule-history, --schedule-set, --schedule-del, --schedule-run) ──
  // ── Monitor ▸ Alerts  (CLI: none yet) ───────────────────────────────────────
  VIEWS.alerts = (() => {
    let status, box, note, last = "", showClosed = false;
    const SEV = { critical: "bad", warning: "warn", info: "info" };
    const at = (u) => (u ? new Date(u * 1000).toLocaleString() : "–");
    const dur = (s) => { s = Math.max(0, Math.round(s)); const d = Math.floor(s / 86400), hh = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
      return d ? d + "d " + hh + "h" : hh ? hh + "h " + m + "m" : m ? m + "m" : s + "s"; };
    const say2 = (t) => { note.textContent = t; setTimeout(() => { if (note.textContent === t) note.textContent = ""; }, 6000); };
    // Cluster (the Node menu): every node is asked for its alerts and the lists are put together; an action on an
    // alert goes to the node that raised it.  n is a node of state.nodes, or undefined for the node the menu picked.
    const ask = (n, method, path, body) => (n ? api(method, nodePath(n, path), body, true) : api(method, path, body));
    async function call(path, body, done, n) {
      try { const r = await ask(n, "POST", "/api/alerts/" + path, body); if (r.data && r.data.message) say2(r.data.message); clear(status); await VIEWS.alerts.poll(true); refreshAlertMark(); if (done) done(); } catch (e) { fail(status)(e); }
    }
    async function load() {
      if (!many()) return (await api("GET", "/api/alerts")).data;
      const gw = pickedGw();
      const res = await Promise.all(pickedNodes().map((n) => ask(n, "GET", "/api/alerts").then((r) => ({ n, v: r.data }), (e) => ({ n, err: e.message }))));
      const ok = res.filter((r) => r.v);
      if (!ok.length) throw new Error(res.map((r) => nodeLabel(r.n) + ": " + r.err).join("; "));
      const out = { node: gw ? "gateway " + gwLabel(gw) : "the cluster", cluster: true, now: Math.max(...ok.map((r) => r.v.now || 0)), rules: ok[0].v.rules || [], alerts: [], silences: [],
        unreached: res.filter((r) => !r.v).map((r) => nodeLabel(r.n) + " (" + r.err + ")") };
      for (const { n, v } of ok) {
        // a gateway's: its own alerts and the ones about the node itself (CPU, disk, …), not another gateway's
        for (const a of v.alerts || []) if (!gw || !(a.gateways || []).length || a.gateways.includes(gw.group_id)) out.alerts.push({ ...a, _n: n, _node: nodeLabel(n) });
        for (const x of v.silences || []) out.silences.push({ ...x, _node: nodeLabel(n) });
      }
      // open before closed, newest first, then a fixed order for alerts opened in the same second
      // (node, rule, subject, id) so the rows do not swap places from one poll to the next
      const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
      out.alerts.sort((a, b) => (!a.closed - !b.closed) * -1 || (b.opened - a.opened) ||
        cmp(a._node, b._node) || cmp(a.rule || "", b.rule || "") || cmp(a.subject || "", b.subject || "") || cmp(a.id, b.id));
      return out;
    }
    const copy = async (text) => { try { await navigator.clipboard.writeText(text); } catch (_) { /* no permission */ } };
    function draw(v) {
      const sig = JSON.stringify([v, showClosed]);
      if (sig === last) return;
      last = sig;
      const rules = Object.fromEntries(v.rules.map((r) => [r.id, r]));
      const real = box; box = h("div", {});
      try {
        const list = v.alerts.filter((a) => showClosed || !a.closed);
        const open = v.alerts.filter((a) => !a.closed);
        const text = (a) => "[" + a.severity + "] " + a.title + (a.subject ? " (" + a.subject + ")" : "") + ": " + a.message;
        const menu = (a) => {
          const d = rules[a.rule] || {};
          const more = [];
          if (!a.closed) for (const f of d.fix || []) more.push([ALERT_FIX[f] || f, () => call("fix", { id: a.id, action: f }, null, a._n)]);
          // from the cluster's list: to that page of the node that raised it
          if (d.go) more.push(["Go to " + (TABS.find((t) => t[0] === d.go) || [0, d.go])[1], () => { if (a._n) { state.tab = d.go; setTarget(a._n.self ? null : a._n.addr); } else selectTab(d.go); }]);
          more.push(["Edit rule…", () => { state.alertRule = a.rule; selectTab("cfg_alerts"); }]);
          const items = a.closed ? [["Copy", () => copy(text(a))], "-", ["More", more]] : [
            a.acked ? ["Unacknowledge", () => call("ack", { id: a.id, ack: false }, null, a._n)] : ["Acknowledge", () => call("ack", { id: a.id, ack: true }, null, a._n)],
            ["Silence…", [["15 minutes", 15], ["1 hour", 60], ["4 hours", 240], ["1 day", 1440], ["7 days", 10080]].map(([l, m]) => [l, () => call("silence", { id: a.id, minutes: m }, null, a._n)])],
            a.silenced_until ? ["Unsilence", () => call("silence", { id: a.id, minutes: 0 }, null, a._n)] : null,
            ["Mark resolved", () => call("resolve", { id: a.id }, null, a._n)],
            ["Copy", () => copy(text(a))], "-", ["More", more]].filter(Boolean);
          return rowMenu(items);
        };
        const stateCell = (a) => {
          if (a.closed) return [pill("closed", "ok"), " ", h("span", { class: "small muted" }, ({ cleared: "cleared by itself", manual: "marked resolved" + (a.resolved_by ? " by " + a.resolved_by : ""), "rule off": "rule turned off" })[a.resolution] || a.resolution)];
          const out = [];
          if (a.silenced_until) out.push(pill("silenced", ""), " ", h("span", { class: "small muted" }, "until " + at(a.silenced_until)));
          else if (a.acked) out.push(pill("acknowledged", "info"), " ", h("span", { class: "small muted" }, a.acked_by ? "by " + a.acked_by : ""));
          else if (a.recovering) out.push(pill("recovering", "warn"));
          else out.push(pill("open", SEV[a.severity] || ""));
          return out;
        };
        const row = (a) => h("tr", { tabindex: "0", class: a.closed ? "paused" : "", oncontextmenu: menu(a) },
          v.cluster ? h("td", {}, a._node) : null,
          h("td", {}, pill(a.severity, SEV[a.severity] || "")),
          h("td", {}, a.title, a.subject ? h("div", { class: "mono small muted subj" }, a.subject) : null),
          h("td", { class: "wrap" }, a.message),
          h("td", { title: a.closed ? "closed " + at(a.closed) : "" }, at(a.opened), h("div", { class: "small muted" }, a.closed ? "lasted " + dur(a.closed - a.opened) : "for " + dur(v.now - a.opened))),
          h("td", {}, stateCell(a)),
          h("td", { class: "num" }, a.count > 1 ? "×" + a.count : ""));
        const closedBox = h("input", { type: "checkbox", checked: showClosed });
        closedBox.addEventListener("change", () => { showClosed = closedBox.checked; draw(v); });
        const crit = open.filter((a) => a.severity === "critical" && !a.silenced_until && !a.acked).length;
        const heads = [...(v.cluster ? ["Node"] : []), "Severity", "Alert", "What is wrong", "Since", "State", ""];
        box.append(section("Alerts of " + v.node,
          h("div", { class: "toolbar" }, h("label", { class: "nt-opt" }, closedBox, " Show closed"),
            h("span", { class: "muted small" }, open.length ? open.length + " open" + (crit ? ", " + crit + " critical" : "") : "Nothing is open."),
            (v.unreached || []).length ? h("span", { class: "bad-text small" }, "Not reached: " + v.unreached.join(", ")) : null),
          h("div", { class: "scroll" }, h("table", { class: "tight alerts" },
            h("thead", {}, h("tr", {}, heads.map((x) => h("th", {}, x)))),
            h("tbody", {}, list.length ? list.map(row) : h("tr", {}, h("td", { colspan: heads.length, class: "empty" }, showClosed ? "No alerts yet." : "No open alerts.")))))));
        if (v.silences.length) box.append(section("Silences",
          h("div", { class: "scroll" }, h("table", { class: "tight" },
            h("thead", {}, h("tr", {}, [...(v.cluster ? ["Node"] : []), "Alert", "Subject", "Until", "By"].map((x) => h("th", {}, x)))),
            h("tbody", {}, v.silences.map((s) => h("tr", {}, v.cluster ? h("td", {}, s._node) : null, h("td", {}, (rules[s.rule] || { title: s.rule || "any" }).title), h("td", { class: "mono" }, s.subject || "any"), h("td", {}, at(s.until)), h("td", {}, s.by || ""))))))));
      } finally { morph(real, box); box = real; }
    }
    return {
      async mount(main) {
        status = h("div", { "aria-live": "polite" }); note = h("div", { class: "hint", "aria-live": "polite" }); box = h("div", {}); last = "";
        main.append(status, note, box);
        try { draw(await load()); } catch (e) { fail(status)(e); }
      },
      async poll(force) { if (force) last = ""; draw(await load()); },
      poll_ms: 5000,
    };
  })();

  VIEWS.scheduler = (() => {
    let status, box, last = "", clip = null;
    try { clip = JSON.parse(localStorage.getItem("ntpdir_sched_clip") || "null"); } catch (_) { clip = null; }
    const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const NTH = [[1, "1st"], [2, "2nd"], [3, "3rd"], [4, "4th"], [-1, "last"]];
    const MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    let localTimes = false; // run times are UTC, like the schedules; the Local time box on the history shows them in this browser's zone
    try { localTimes = localStorage.getItem("sched_local_times") === "1"; } catch (_) { /* no storage */ }
    const when = (u) => (!u ? "–" : localTimes ? new Date(u * 1000).toLocaleString([], { timeZoneName: "short" }) : new Date(u * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC");

    async function call(path, body, done) {
      try { await api("POST", "/api/schedule/" + path, body); if (done) done(); clear(status); await VIEWS.scheduler.poll(true); } catch (e) { fail(status)(e); }
    }
    const nodeName = (id) => { const n = state.nodes.find((x) => x.node_id === id); return n ? (nodeLabel(n)) : id.slice(0, 8); };
    const actionLabel = (t, actions) => (t.action === "shell" ? "Shell command" : (actions || {})[t.action] || t.action);

    function copyTask(t) {
      clip = JSON.parse(JSON.stringify(t));
      try { localStorage.setItem("ntpdir_sched_clip", JSON.stringify(clip)); } catch (_) { /* no storage */ }
      VIEWS.scheduler.poll(true).catch(() => {});   // the Paste entries appear
      say(status, "info", "Copied “" + t.name + "”. Right-click ▸ Paste adds a copy.");
      setTimeout(() => clear(status), 2500);
    }
    function pasteTask(existing) {
      if (!clip) return;
      const names = new Set(existing.map((t) => t.name.toLowerCase()));
      let name = clip.name + " copy", i = 2;
      while (names.has(name.toLowerCase())) name = clip.name + " copy " + i++;
      const t = Object.assign({}, clip, { name }); delete t.id;
      call("task", { task: t });
    }

    function editor(task, existing) {
      const t = Object.assign({ freq: "daily", at: "12:00:00", action: "stats_clear", window_sec: 0, timeout_sec: 300, days: [1], day: 1, nths: [], weekdays: [], month: 1, every: 1 }, task || {});
      if (t.nth && !(t.nths || []).length) { t.nths = [t.nth]; t.weekdays = [t.weekday || 0]; }
      const isNew = !task;
      const err = h("div", { "aria-live": "polite" });
      const d = h("dialog", { class: "cv-dialog sched-dialog", "aria-label": isNew ? "New task" : "Edit task" });
      const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
      d.addEventListener("close", () => d.remove());
      const name = h("input", { type: "text", maxlength: "80", value: t.name || "", "aria-label": "Name", autocomplete: "off" });
      const acts = Object.entries(editorActions);
      const action = h("select", { "aria-label": "Action" }, acts.map(([k, l]) => h("option", { value: k, selected: k === t.action }, l)), h("option", { value: "shell", selected: t.action === "shell" }, "Run a shell command"));
      const cmd = h("textarea", { rows: "4", spellcheck: "false", maxlength: "4096", "aria-label": "Command", class: "mono" }); cmd.value = t.command || "";
      const tmo = h("input", { type: "number", min: "1", max: "86400", value: String(t.timeout_sec || 300), "aria-label": "Time limit in seconds" });
      const ign = h("input", { type: "checkbox", checked: !!t.ignore_exit });
      const shellBox = h("div", {}, h("label", { class: "f wide" }, "Command", cmd),
        h("label", { class: "f" }, "Stop it after (seconds)", tmo),
        h("label", { class: "f check" }, ign, "Ignore the exit status"));
      const allNodes = h("input", { type: "radio", name: "sched-where", checked: !(t.nodes || []).length });
      const someNodes = h("input", { type: "radio", name: "sched-where", checked: (t.nodes || []).length > 0 });
      const nodeBoxes = state.nodes.map((n) => ({ n, el: h("input", { type: "checkbox", checked: (t.nodes || []).includes(n.node_id), disabled: !n.node_id }) }));
      const nodesList = h("div", { class: "sched-nodes" }, nodeBoxes.map(({ n, el }) => h("label", { class: "f check" }, el, nodeLabel(n) + (n.self ? " (this node)" : ""))));
      const allLabel = h("label", { class: "f check" }, allNodes, "Every node of the cluster");
      const where = state.nodes.length > 1
        ? h("div", { class: "f wide" }, h("span", {}, "Runs on"), allLabel, h("label", { class: "f check" }, someNodes, "Only these nodes:"), nodesList)
        : h("div", { class: "hint" }, "Runs on this node.");
      const freq = h("select", { "aria-label": "How often" }, [["once", "Once"], ["hourly", "Hourly"], ["daily", "Daily"], ["weekly", "Weekly"], ["monthly", "Monthly"], ["yearly", "Yearly"]].map(([k, l]) => h("option", { value: k, selected: k === t.freq }, l)));
      const dateIn = h("input", { type: "date", value: t.date || new Date(Date.now() + 86400000).toISOString().slice(0, 10), "aria-label": "Date (UTC)" });
      const every = h("input", { type: "number", min: "1", max: "720", value: String(t.every || 1), "aria-label": "Every how many" });
      const everyUnit = h("span", {});
      const at = h("input", { type: "time", step: "60", value: (t.at || "12:00:00").slice(0, 5), "aria-label": "Time of day" });
      const minute = h("input", { type: "number", min: "0", max: "59", value: String(+(t.at || "00:00:00").split(":")[1] || 0), "aria-label": "Minute past the hour" });
      const days = WD.map((w, i) => ({ i, el: h("input", { type: "checkbox", checked: (t.days || []).includes(i) }) }));
      const dayRow = h("div", { class: "sched-days" }, days.map(({ i, el }) => h("label", { class: "f check" }, el, WD[i].slice(0, 3))));
      const byDay = h("input", { type: "radio", name: "sched-by", checked: !(t.nths || []).length });
      const byNth = h("input", { type: "radio", name: "sched-by", checked: (t.nths || []).length > 0 });
      const dom = h("select", { "aria-label": "Day of the month" }, Array.from({ length: 31 }, (_, i) => h("option", { value: String(i + 1), selected: t.day === i + 1 }, String(i + 1))), h("option", { value: "-1", selected: t.day === -1 }, "last day"));
      const nths = NTH.map(([v, l]) => ({ v, el: h("input", { type: "checkbox", checked: (t.nths || []).includes(v) || (!(t.nths || []).length && v === 3) }) }));
      const nthRow = h("span", { class: "sched-days" }, nths.map(({ v, el }) => h("label", { class: "f check" }, el, NTH.find((x) => x[0] === v)[1])));
      const eachSel = h("select", { "aria-label": "Which of those days" }, h("option", { value: "first", selected: !t.each_day && !t.pick_day }, "first of those days only"), h("option", { value: "each", selected: !!t.each_day }, "each of those days"), h("option", { value: "pick", selected: !!t.pick_day }, "one of those days, chosen per node"));
      const wds = WD.map((w, i) => ({ i, el: h("input", { type: "checkbox", checked: (t.weekdays || []).includes(i) || (!(t.weekdays || []).length && i === 6) }) }));
      const wdRow = h("span", { class: "sched-days" }, wds.map(({ i, el }) => h("label", { class: "f check" }, el, WD[i].slice(0, 3))));
      const month = h("select", { "aria-label": "Month" }, MON.map((m, i) => h("option", { value: String(i + 1), selected: t.month === i + 1 }, m)));
      const monthRow = h("label", { class: "f" }, "Month", month);
      const months = MON.map((m, i) => ({ i, el: h("input", { type: "checkbox", checked: (t.months || []).includes(i + 1) }) }));
      const monthsRow = h("div", { class: "f wide", title: "Tick the months it runs in; none ticked means every month" }, h("span", {}, "Only in"),
        h("div", { class: "sched-days sched-months" }, months.map(({ i, el }) => h("label", { class: "f check" }, el, MON[i].slice(0, 3)))));
      const dayBox = h("div", { class: "f wide" }, h("span", {}, "On"),
        h("label", { class: "f check" }, byDay, "day", dom, " of the month"),
        h("div", { class: "f check sched-nthrow" }, byNth, "the", nthRow, wdRow, "of the month, run on", eachSel));
      // The offset window of an older version is shown as its To time when it fits (whole minutes, under a day, under an hour for an hourly task); otherwise it is kept as it was.
      let legacyWin = t.until ? 0 : t.window_sec || 0, toTime = t.until || ""; // with a To time the saved window_sec is only that To time worked out: clearing To must clear it
      if (!toTime && legacyWin > 0 && legacyWin % 60 === 0 && legacyWin < (t.freq === "hourly" ? 3600 : 86400)) {
        const [ah, am] = (t.at || "00:00:00").split(":").map(Number), e = ah * 60 + am + legacyWin / 60;
        toTime = String(Math.floor(e / 60) % 24).padStart(2, "0") + ":" + String(e % 60).padStart(2, "0"); legacyWin = 0;
      }
      const until = h("input", { type: "time", value: t.freq === "hourly" ? "" : toTime, "aria-label": "To (UTC)" });
      const untilMin = h("input", { type: "number", min: "0", max: "59", value: t.freq === "hourly" && toTime ? String(+toTime.split(":")[1]) : "", "aria-label": "To minute past the hour" });
      const enabled = h("input", { type: "checkbox", checked: !t.disabled });
      const rows = {
        shell: shellBox, date: h("label", { class: "f" }, "On (UTC)", dateIn), every: h("label", { class: "f" }, "Every", h("span", { class: "sched-every" }, every, everyUnit)),
        at: h("div", { class: "f sched-range" }, h("label", { class: "f" }, "At (UTC)", at), h("label", { class: "f" }, "To (optional)", until)), minute: h("div", { class: "f sched-range" }, h("label", { class: "f" }, "At minute", minute), h("label", { class: "f" }, "To minute (optional)", untilMin)), days: h("div", { class: "f wide" }, h("span", {}, "On"), dayRow), month: monthRow, day: dayBox, months: monthsRow,
      };
      const sync = () => {
        const f = freq.value;
        rows.shell.hidden = action.value !== "shell";
        const unitName = { once: "", hourly: "hour", daily: "day", weekly: "week", monthly: "month", yearly: "year" }[f];
        everyUnit.textContent = " " + unitName + (+every.value === 1 ? "" : "s");
        every.max = { hourly: 720, daily: 366, weekly: 52, monthly: 24, yearly: 10 }[f];
        rows.date.hidden = f !== "once"; rows.every.hidden = f === "once";
        rows.at.hidden = f === "hourly"; rows.minute.hidden = f !== "hourly";
        rows.months.hidden = !["daily", "weekly", "monthly"].includes(f); rows.days.hidden = f !== "weekly"; rows.month.hidden = f !== "yearly"; rows.day.hidden = f !== "monthly" && f !== "yearly";
        dom.disabled = !byDay.checked; nths.concat(wds).forEach((x) => { x.el.disabled = !byNth.checked; }); eachSel.disabled = !byNth.checked;
        // with auto-update on, the online update is for one node: the release staged on it reaches the others
        const oneNode = action.value === "update_online" && editorAuto && state.nodes.length > 1;
        allLabel.hidden = oneNode;
        if (oneNode) {
          someNodes.checked = true;
          const on = nodeBoxes.filter((x) => x.el.checked);
          if (!on.length) { const me = nodeBoxes.find((x) => x.n.self) || nodeBoxes[0]; if (me) me.el.checked = true; }
          else on.slice(1).forEach((x) => { x.el.checked = false; });
        }
        nodesList.hidden = !someNodes.checked;
      };
      [action, freq, every, byDay, byNth, allNodes, someNodes, until].forEach((el) => el.addEventListener("change", sync));
      nodeBoxes.forEach(({ el }) => el.addEventListener("change", () => { if (action.value === "update_online" && editorAuto && state.nodes.length > 1 && el.checked) nodeBoxes.forEach((x) => { if (x.el !== el) x.el.checked = false; }); }));
      every.addEventListener("input", sync); until.addEventListener("input", sync);
      const submit = (ev) => {
        ev.preventDefault();
        const f = freq.value;
        const task = { id: isNew ? "" : t.id, name: name.value.trim(), action: action.value, freq: f, every: f === "once" ? 1 : Math.max(1, +every.value || 1),
          window_sec: (f === "hourly" ? untilMin.value !== "" : until.value !== "") ? 0 : (f === "hourly" && legacyWin >= 3600 ? 0 : legacyWin), disabled: !enabled.checked };
        if (action.value === "shell") { task.command = cmd.value; task.timeout_sec = +tmo.value || 300; task.ignore_exit = ign.checked; }
        if (f === "hourly") { const m = Math.min(59, Math.max(0, +minute.value || 0)); task.at = "00:" + String(m).padStart(2, "0") + ":00"; } else task.at = at.value.length === 5 ? at.value + ":00" : at.value;
        if (f === "once") { if (!dateIn.value) { errorBox(err, "Pick the date."); return; } task.date = dateIn.value; }
        if (f === "weekly") task.days = days.filter((x) => x.el.checked).map((x) => x.i);
        if (f === "monthly" || f === "yearly") { if (byNth.checked) { task.nths = nths.filter((x) => x.el.checked).map((x) => x.v); task.weekdays = wds.filter((x) => x.el.checked).map((x) => x.i); if (!task.nths.length || !task.weekdays.length) { errorBox(err, "Pick at least one occurrence and one weekday."); return; } task.each_day = eachSel.value === "each"; task.pick_day = eachSel.value === "pick"; } else task.day = +dom.value; }
        if (f === "yearly") task.month = +month.value;
        if (["daily", "weekly", "monthly"].includes(f)) { const ms = months.filter((x) => x.el.checked).map((x) => x.i + 1); if (ms.length && ms.length < 12) task.months = ms; }
        if (f === "hourly" && untilMin.value !== "") {
          const um = Math.min(59, Math.max(0, +untilMin.value || 0));
          if (um === Math.min(59, Math.max(0, +minute.value || 0))) { errorBox(err, "The To minute must differ from the At minute."); return; }
          task.until = "00:" + String(um).padStart(2, "0");
        } else if (f !== "hourly" && until.value) task.until = until.value.slice(0, 5);
        if (state.nodes.length > 1 && someNodes.checked) task.nodes = nodeBoxes.filter((x) => x.el.checked).map((x) => x.n.node_id);
        if (state.nodes.length > 1 && someNodes.checked && !task.nodes.length) { errorBox(err, "Pick at least one node, or choose every node."); return; }
        if (!task.name) { errorBox(err, "Give the task a name."); return; }
        api("POST", "/api/schedule/task", { task }).then(() => { close(); VIEWS.scheduler.poll(true); }).catch((e) => { if (e.message !== "unauthenticated") errorBox(err, e.message); });
      };
      d.append(h("button", { class: "dlg-x", type: "button", "aria-label": "Close", title: "Close", onclick: close }, "✕"), h("h2", {}, isNew ? "New task" : "Edit task"),
        h("form", { onsubmit: submit },
          h("div", { class: "grid" },
            h("label", { class: "f wide" }, "Name", name),
            h("label", { class: "f wide" }, "Does", action), rows.shell, where,
            h("label", { class: "f" }, "How often", freq), rows.date, rows.every, rows.at, rows.minute, rows.days, rows.month, rows.day, rows.months,
            h("label", { class: "f check wide" }, enabled, "Enabled")),
          err,
          h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, isNew ? "Add task" : "Save"), h("button", { class: "btn", type: "button", onclick: close }, "Cancel"))));
      root.append(d); sync(); d.showModal(); name.focus();
    }
    let editorActions = {}, editorAuto = false;

    const openRuns = new Set();   // history rows whose output is expanded: kept open when the page redraws
    function draw(st) {
      const sig = JSON.stringify([Object.assign({}, st, { now: 0 }), localTimes, openRuns.size, clip && clip.name, state.nodes.map((n) => [n.node_id, nodeLabel(n)])]);
      if (sig === last) return;
      last = sig;
      editorActions = st.actions || {}; editorAuto = !!st.auto_update;
      const tasks = st.tasks.map((v) => v.task);
      const real = box; box = h("div", {});
      try {
        const menu = (v) => rowMenu([["Edit…", () => editor(v.task, tasks)], ["Copy", () => copyTask(v.task)], clip ? ["Paste", () => pasteTask(tasks)] : null, "-",
          ["Run now on…", [["this node", () => { if (confirm("Run “" + v.name + "” on this node now?")) call("run", { id: v.id }); }],
            ["all nodes", () => { if (confirm("Run “" + v.name + "” on every node it is for now? The nodes start 1 minute apart, each when it is free.")) call("run", { id: v.id, all: true }); }]]],
          [v.disabled ? "Enable" : "Disable", () => call("task", { task: Object.assign({}, v.task, { disabled: !v.disabled }) })], "-",
          ["Delete", () => { if (confirm("Delete the task “" + v.name + "”?")) call("delete", { id: v.id }); }, "danger"]].filter(Boolean));
        const emptyMenu = rowMenu([["New task…", () => editor(null, tasks)], clip ? ["Paste", () => pasteTask(tasks)] : null].filter(Boolean));
        const lastCell = (v) => v.last ? h("span", { title: v.last.output || "" }, pill(v.last.status, v.last.status === "ok" ? "ok" : v.last.status === "failed" ? "bad" : v.last.status === "running" ? "info" : "warn"), " ", when(v.last.start)) : h("span", { class: "muted" }, "never");
        const where = (v) => (v.task.nodes || []).length ? v.task.nodes.map(nodeName).join(", ") : "every node";
        const row = (v) => h("tr", { tabindex: "0", class: v.disabled ? "paused" : "", oncontextmenu: menu(v), ondblclick: () => editor(v.task, tasks) },
          h("td", {}, v.name), h("td", {}, actionLabel(v.task, st.actions), v.task.action === "shell" ? h("div", { class: "mono small muted sched-cmd", title: v.task.command }, v.task.command) : null),
          h("td", {}, where(v)), h("td", {}, v.describe),
          h("td", {}, v.disabled ? pill("disabled", "") : !v.applies ? h("span", { class: "muted" }, "not for this node") : v.running ? pill("running", "info") : v.queued ? pill("waiting for another task", "warn") : v.next_run ? h("span", { title: "scheduled for " + when(v.next) }, when(v.next_run)) : "–"),
          h("td", {}, lastCell(v)));
        box.append(section("Scheduled tasks",
          h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "button", onclick: () => editor(null, tasks) }, "New task")),
          h("div", { class: "scroll", oncontextmenu: emptyMenu }, h("table", { class: "sched" },
            h("thead", {}, h("tr", {}, ["Task", "Does", "Runs on", "Schedule", ["Next run", "(this node)"], ["Last run", "(this node)"]].map((x) => (Array.isArray(x) ? h("th", {}, x[0], h("br"), x[1]) : h("th", {}, x))))),
            h("tbody", {}, st.tasks.length ? st.tasks.map(row) : h("tr", {}, h("td", { colspan: 6, class: "empty" }, "No tasks yet. Add one with New task, or right-click here.")))))));
        const localBox = h("input", { type: "checkbox", checked: localTimes });
        localBox.addEventListener("change", () => { localTimes = localBox.checked; try { localStorage.setItem("sched_local_times", localTimes ? "1" : "0"); } catch (_) { /* no storage */ } last = ""; draw(st); });
        box.append(h("div", { class: "card" }, h("header", {}, h("h2", {}, tc("History of this node")), h("label", { class: "nt-opt sched-local", title: "Show the times in this browser's time zone instead of UTC" }, localBox, " Local time")), h("div", { class: "body" },
          h("div", { class: "scroll" }, h("table", { class: "sched" },
            h("thead", {}, h("tr", {}, ["Started", "Task", "Result", "Output"].map((x) => h("th", {}, x)))),
            h("tbody", {}, st.history.length ? st.history.slice(0, 60).map((r) => h("tr", {},
              h("td", {}, when(r.start)), h("td", {}, r.name),
              h("td", {}, pill(r.status, r.status === "ok" ? "ok" : r.status === "failed" ? "bad" : r.status === "running" ? "info" : "warn"), r.end && r.end > r.start ? h("span", { class: "small muted" }, " " + (r.end - r.start) + " s") : null),
              h("td", { class: "wrap" }, r.output ? h("details", { open: openRuns.has(r.task + "|" + r.start), ontoggle: (e) => { const k = r.task + "|" + r.start; if (e.target.open) openRuns.add(k); else openRuns.delete(k); } }, h("summary", {}, r.output.split("\n")[0].slice(0, 100)), h("pre", { class: "nt-out" }, r.output)) : ""))) : h("tr", {}, h("td", { colspan: 4, class: "empty" }, "Nothing has run on this node yet."))))))));
      } finally { morph(real, box); box = real; }
    }

    return {
      async mount(main) {
        status = h("div", { "aria-live": "polite" }); box = h("div", {}); last = "";
        main.append(status, box);
        try { draw((await api("GET", "/api/schedule")).data); } catch (e) { fail(status)(e); }
      },
      async poll(force) { if (force) last = ""; draw((await api("GET", "/api/schedule")).data); },
      poll_ms: 5000,
    };
  })();

  // ── Users  (CLI: --users, --user-add, --user-passwd, --user-expiry, --user-del) ──
  VIEWS.usersLocal = (() => {
    // Layout: the accounts in a list on the left, the chosen one (or the "new user" / "existing account" form) on the right.
    let status, listBox, detail, filterIn, users = [], others = [], group = "", readGroup = "", sel = null, mode = "user", otherList = null;
    const dateText = (u) => (u.expires ? new Date(u.expires * 1000).toISOString().slice(0, 10) : "never");
    const toUnix = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? Math.floor(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 12) / 1000) : 0);
    const me = () => (state.session && state.session.user) || "";
    const current = () => users.find((u) => u.name === sel) || null;
    // Access: full (may change things) or read-only; offered only while a read-only group is set
    const accessSel = (ro) => h("select", { "aria-label": "Access" }, h("option", { value: "full" }, "Full access"), h("option", { value: "ro", selected: ro ? "" : null }, "Read-only"));

    async function call(path, body, done) {
      try {
        const r = (await api("POST", "/api/users/" + path, body)).data;
        if (r.partial) say(status, "bad", r.message); else clear(status); // success shows in the list; only a node that missed it is worth saying
        if (done) done();
        await VIEWS.users.poll();
      } catch (e) { fail(status)(e); }
    }

    function drawList() {
      const real = listBox; listBox = h("div", { class: "ulist" });
      try {
        const flt = parseFilter(filterIn ? filterIn.value : "");
        const shown = users.filter((u) => flt.match((w) => u.name.toLowerCase().includes(w)));
        if (!users.length) listBox.append(h("div", { class: "empty" }, "Nobody is in the " + group + " group, so nobody can sign in."));
        else if (!shown.length) listBox.append(h("div", { class: "empty" }, "No user matches."));
        shown.forEach((u) => {
          const on = mode === "user" && u.name === sel;
          listBox.append(h("button", { type: "button", class: "uitem" + (on ? " on" : ""), "data-user": u.name,
            onclick: () => { sel = u.name; mode = "user"; drawList(); drawDetail(); } },
            h("span", { class: "uname" }, u.name, u.name === me() ? h("span", { class: "pill info tiny" }, "you") : null, u.read_only ? h("span", { class: "pill tiny" }, "read-only") : null),
            u.expired ? h("span", { class: "usub bad" }, "expired " + dateText(u)) : h("span", { class: "usub" }, u.expires ? "expires " + dateText(u) : "never expires")));
        });
      } finally { morph(real, listBox); listBox = real; }
    }

    let shown = "";   // what the detail panel is showing: the mode and the account
    function drawDetail() {
      shown = mode + "/" + (mode === "user" ? sel : "");
      clear(detail);
      if (mode === "new") {
        const name = h("input", { type: "text", autocomplete: "off", spellcheck: "false", autocapitalize: "none", maxlength: "32" });
        const pw = h("input", { type: "password", autocomplete: "new-password" });
        const exp = h("input", { type: "date" });
        const acc = readGroup ? accessSel(false) : null;
        const add = () => call("add", { username: name.value.trim(), password: pw.value, expires: toUnix(exp.value), read_only: !!acc && acc.value === "ro" }, () => { sel = name.value.trim(); mode = "user"; });
        pw.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
        detail.append(h("header", {}, h("h2", {}, tc("New user"))), h("div", { class: "body" },
          h("div", { class: "grid c3" }, h("label", { class: "f" }, "Name", name), h("label", { class: "f" }, "Password", pw), h("label", { class: "f" }, "Expires (blank = never)", exp), acc ? h("label", { class: "f" }, "Access", acc) : null),
          h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "button", onclick: add }, "Add user"))));
        name.focus();
        return;
      }
      if (mode === "existing") {
        const who = h("input", { type: "text", list: "users-others", autocomplete: "off", spellcheck: "false", autocapitalize: "none", maxlength: "64" });
        const acc = readGroup ? accessSel(false) : null;
        const grant = () => call("grant", { username: who.value.trim(), read_only: !!acc && acc.value === "ro" }, () => { sel = who.value.trim(); mode = "user"; });
        who.addEventListener("keydown", (e) => { if (e.key === "Enter") grant(); });
        detail.append(h("header", {}, h("h2", {}, tc("Add an existing account"))), h("div", { class: "body" },
          h("p", { class: "muted small" }, "An account that already exists on this host, including one from a directory (Active Directory, LDAP through sssd), can be allowed to sign in here by adding it to the " + group + " group. A directory account keeps its password in the directory."),
          h("div", { class: "grid c3" }, h("label", { class: "f" }, "Name", who, otherList), acc ? h("label", { class: "f" }, "Access", acc) : null),
          h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "button", onclick: grant }, "Add to group"))));
        who.focus();
        return;
      }
      const u = current();
      if (!u) { detail.append(h("div", { class: "empty" }, users.length ? "Choose a user on the left." : "Add a user to get started.")); return; }
      const self = u.name === me();
      const pw = h("input", { type: "password", autocomplete: "new-password", "aria-label": "New password for " + u.name });
      const d = h("input", { type: "date", value: u.expires ? dateText(u) : "", "aria-label": "Expiry date for " + u.name });
      const acc = readGroup && !self ? accessSel(!!u.read_only) : null;
      const note = h("span", { class: "usaved", "aria-live": "polite" });
      // Save sends what changed: a new password if one was typed, the date if it differs (blank = never expires)
      const save = async () => {
        const was = u.expires ? dateText(u) : "";
        const accChanged = !!acc && (acc.value === "ro") !== !!u.read_only;
        if (!pw.value && d.value === was && !accChanged) { note.textContent = "Nothing to save"; return; }
        note.textContent = "";
        if (pw.value) {
          let ok = true;
          await call("password", { username: u.name, password: pw.value }, () => { pw.value = ""; });
          if (pw.value) ok = false;   // still there: the call failed and the message is shown above
          if (!ok) return;
        }
        if (d.value !== was) await call("expiry", { username: u.name, expires: d.value ? toUnix(d.value) : 0 });
        if (accChanged) await call("access", { username: u.name, read_only: acc.value === "ro" });
        drawDetail();
        const n = detail.querySelector(".usaved"); if (n) n.textContent = "Saved";
      };
      pw.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
      const body = h("div", { class: "body ubody" },
        h("div", { class: "urow" }, h("label", { class: "f grow" }, "New password", pw)),
        h("div", { class: "urow" }, h("label", { class: "f grow" }, "Expires (blank = never)", d)),
        acc ? h("div", { class: "urow" }, h("label", { class: "f grow" }, "Access", acc)) : null);
      const left = [];
      if (!self) {
        left.push(h("button", { class: "btn", type: "button", onclick: () => {
          if (confirm("Disable " + u.name + "?\n\nThe account is kept; it just cannot sign in here any more.")) call("revoke", { username: u.name });
        } }, "Disable"),
        h("button", { class: "btn danger", type: "button", onclick: () => {
          if (confirm("Delete the account " + u.name + "?")) call("delete", { username: u.name });
        } }, "Delete"));
      }
      body.append(h("div", { class: "urow actions" }, ...left, h("span", { class: "grow" }), note, h("button", { class: "btn primary", type: "button", onclick: save }, "Save")));
      detail.append(h("header", {}, h("h2", {}, u.name)), body);
    }

    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        listBox = h("div", { class: "ulist" });
        detail = h("div", { class: "card udetail" });
        otherList = h("datalist", { id: "users-others" });
        filterIn = h("input", { type: "text", class: "ufilter", placeholder: "Filter", "aria-label": "Filter users", autocomplete: "off", spellcheck: "false", oninput: drawList });
        sel = null; mode = "user";
        const left = h("div", { class: "card ulistcard" },
          h("header", { class: "bar" }, h("h2", {}, tc("Users")), h("span", { class: "grow" }),
            h("button", { class: "btn primary small", type: "button", onclick: () => { mode = "new"; drawList(); drawDetail(); } }, "+ New")),
          h("div", { class: "ufilterbar" }, filterIn),
          listBox,
          h("div", { class: "ufoot" }, h("button", { class: "btn", type: "button", onclick: () => { mode = "existing"; drawList(); drawDetail(); } }, "Add an existing account…")));
        main.append(status, h("div", { class: "usersplit" }, left, detail));
      },
      async poll() {
        const r = (await api("GET", "/api/users")).data;
        users = r.users || [];
        others = r.others || [];
        group = r.group;
        readGroup = r.read_group || "";
        if (otherList) clear(otherList).append(...others.map((n) => h("option", { value: n })));
        if (mode === "user" && !current()) sel = users.length ? users[0].name : null;
        drawList();
        // the panel is left alone on a poll so what is being typed survives, and redrawn when what it should show has changed
        if (!detail.firstChild || shown !== mode + "/" + (mode === "user" ? sel : "")) drawDetail();
      },
    };
  })();

  // Configure ▸ Users: two tabs, Local (the accounts of this host) and SSO (Google / Microsoft sign-in and who may use it)
  VIEWS.users = (() => {
    return {
      mount(main) {
        const TABS = [["Local", VIEWS.usersLocal], ["LDAP", VIEWS.cfg_ldap], ["SSO", VIEWS.cfg_sso]];
        const panes = TABS.map(([, v]) => { const p = h("div", { role: "tabpanel" }); v.mount(p); return p; });
        const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
        function show(i, focus) {
          state.usersTab = i;
          if (document.getElementById("help-panel") && document.getElementById("help-panel").classList.contains("open") && state.tab === "users") queueMicrotask(fillHelp);
          panes.forEach((p, j) => { p.hidden = j !== i; });
          buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
          if (focus) buttons[i].focus();
        }
        const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Users" }, buttons);
        strip.addEventListener("keydown", (e) => {
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          e.preventDefault();
          show((state.usersTab + d + TABS.length) % TABS.length, true);
        });
        main.append(strip, ...panes);
        show(state.usersTab >= 0 && state.usersTab < TABS.length ? state.usersTab : 0);
      },
      poll: () => VIEWS.usersLocal.poll(),
    };
  })();

  // ── Node, Operate  (CLI: --assert-agc, --node-pause/-resume/-status, --power) ──
  VIEWS.node = (() => {
    let status, pending, act, whenSel, mins, clock, takeBtn, npBtn, npPaused = false;
    const radio = (name, value, label, checked, ...extra) => {
      const r = h("input", { type: "radio", name, value, checked: !!checked });
      return h("label", { class: "opt" }, r, " ", label, ...extra);
    };
    const val = (name) => { const r = document.querySelector('input[name="' + name + '"]:checked'); return r ? r.value : ""; };

    const showNodePause = () => {
      npBtn.textContent = npPaused ? "Resume this node" : "Pause this node";
      npBtn.className = npPaused ? "btn primary" : "btn danger";
    };
    async function takeOver() {
      if (!confirm("Make this node the gateway controller for all groups?\n\nThe node that currently answers for the shared address is asked to step down once this node has taken the role.")) return;
      takeBtn.disabled = true;
      try {
        const r = await api("POST", "/api/assert-agc", {});
        if (!r.ok) say(status, "bad", r.error || "Could not take over as the gateway controller");
        else say(status, "info", "Asked to take over: " + (r.messages || []).join(" · "));   // what happened, per group and address family
      } catch (e) { fail(status)(e); }
      finally { takeBtn.disabled = false; }
    }
    async function toggleNodePause() {
      const want = !npPaused;
      if (want && !confirm("Pause this node?\n\nAll of its gateways stop serving and the other nodes take over. Clients are not interrupted as long as another node is serving. Resume it when you are done.")) return;
      try {
        await api("POST", "/api/nodepause", { paused: want });
        npPaused = want; showNodePause();
      } catch (e) { fail(status)(e); }
    }

    async function go(req) {
      const verb = req.action === "restart" ? "restart" : "shut down";
      const whenText = req.when === "now" ? "now" : req.when === "in" ? "in " + req.minutes + " minute(s)" : "at " + req.time;
      if (!confirm(verb.charAt(0).toUpperCase() + verb.slice(1) + " the whole host " + whenText + "?\n\n" +
        (req.action === "restart" ? "The host reboots and you lose access to this page until it is back." : "The host powers off and stays off until it is powered on again.") +
        (req.when === "now" ? "" : "\n\nThe gateway is not checked for cover at the scheduled time; make sure another member is serving by then."))) return;
      try {
        const r = (await api("POST", "/api/power", req)).data;
        say(status, "info", "Host " + (req.action === "restart" ? "restart" : "shutdown") + " " + r.when + ".");
        await VIEWS.node.poll();
      } catch (e) {
        // a gateway would lose its last serving member: say so and let the admin decide
        if (/^not safe to /.test(e.message || "") && confirm(e.message.replace(/ \(to go ahead anyway.*$/, "") + "\n\nGo ahead anyway? Clients of that gateway will be interrupted.")) {
          try { const r = (await api("POST", "/api/power", { ...req, force: true })).data; say(status, "info", "Host " + (req.action === "restart" ? "restart" : "shutdown") + " " + r.when + "."); await VIEWS.node.poll(); } catch (e2) { fail(status)(e2); }
          return;
        }
        fail(status)(e);
      }
    }

    function execute() {
      const req = { action: val("power-act") || "restart", when: val("power-when") || "now" };
      if (req.when === "in") {
        req.minutes = parseInt(mins.value, 10);
        if (!(req.minutes >= 1 && req.minutes <= 10080)) { say(status, "bad", "Enter a number of minutes between 1 and 10080."); return; }
      } else if (req.when === "at") {
        req.time = clock.value;
        if (!/^\d{2}:\d{2}$/.test(req.time)) { say(status, "bad", "Choose a time of day."); return; }
      }
      go(req);
    }

    return {
      mount(main) {
        status = h("div", { "aria-live": "polite" });
        pending = h("div", {});
        mins = h("input", { type: "number", min: "1", max: "10080", value: "5", class: "narrow", "aria-label": "Minutes", onfocus: () => { document.querySelector('input[name="power-when"][value="in"]').checked = true; } });
        clock = h("input", { type: "time", "aria-label": "Time of day", onfocus: () => { document.querySelector('input[name="power-when"][value="at"]').checked = true; } });
        takeBtn = h("button", { class: "btn warn", type: "button", onclick: takeOver }, "Make this node the gateway controller");
        npBtn = h("button", { class: "btn", type: "button", onclick: toggleNodePause }, "…");
        main.append(status,
          section("Gateway controller", h("div", { class: "toolbar" }, takeBtn)),
          section("Maintenance", h("div", { class: "toolbar" }, npBtn)),
          section("Host",
            h("fieldset", { class: "radios" }, h("legend", {}, "Action"),
              radio("power-act", "restart", "Restart host", true), radio("power-act", "shutdown", "Shut down host", false)),
            h("fieldset", { class: "radios" }, h("legend", {}, "When"),
              radio("power-when", "now", "Now", true),
              radio("power-when", "in", "In ", false, mins, " minutes"),
              radio("power-when", "at", "At ", false, clock, " (24-hour)"),
              pending),   // the scheduled-action line and Cancel it sit in this box
            h("div", { class: "toolbar" },
              h("button", { class: "btn danger", type: "button", onclick: execute }, "Execute"))));
      },
      async poll() {
        try { const np = (await api("GET", "/api/nodepause")).data; npPaused = !!np.paused; showNodePause(); if (np.auto) say(status, "bad", "This node paused itself: " + np.auto + ". It starts again by itself to check, or press Resume to try at once."); } catch (_) { /* keep the last state */ }
        const p = (await api("GET", "/api/power")).data;
        clear(pending);
        if (p.scheduled) {
          pending.append(h("div", { class: "muted" },
            "A " + p.action + " is scheduled for " + when(p.at) + ". ",
            h("button", { class: "linkbtn", type: "button", onclick: async () => {
              try { await api("POST", "/api/power", { action: "cancel" }); say(status, "info", "The scheduled " + p.action + " is cancelled."); await VIEWS.node.poll(); } catch (e) { fail(status)(e); }
            } }, "Cancel it")));
        }
      },
      poll_ms: 5000,
    };
  })();

  // ── boot ──────────────────────────────────────────────────────────────────
  (async () => {
    try {
      state.session = await api("GET", "/api/session");
      checkBuild(state.session.version);
      showShell();
    } catch (e) {
      if (e.message !== "unauthenticated") showLogin();
    }
  })();
})();

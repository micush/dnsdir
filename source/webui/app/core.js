"use strict";
// DNSDirector web GUI: what every page shares (state, the API, drawing helpers, the shell, sign-in).  No framework, no
// innerHTML: every value from the server goes through textContent, so nothing it returns can inject markup.
//
// The GUI is classic scripts that share one global scope, loaded in order by index.html:
// this file, one file per page (each adds its view to VIEWS), and boot.js last.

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
const LOCAL_API = /^\/api\/(login|logout|session|proxy|tshoot\/download|cache\/flush|cache\/clear|cache\/delete|cache\/add)(\/|\?|$)/;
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
        // a wrong name or password, not a server that is busy or away: the box shakes.  From here and not from the style sheet, so that it
        // does on a system that asks for less motion too.
        if (ex.status === 401 || ex.status === 429) form.closest(".card").animate([0, -12, 12, -12, 12, -12, 12, -6, 0].map((x) => ({ transform: "translateX(" + x + "px)" })), { duration: 500, easing: "ease-in-out" });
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
      h("h1", {}, "DNSDirector"),
      form, ssoBox)), err)));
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
  ["Operate", [["node", "Node"], ["cluster", "Cluster"], ["opdns", "DNS Cache"], ["anycastop", "Anycast"], ["scheduler", "Scheduler"], ["history", "History"], ["updates", "Upgrade"]]],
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

// Ctrl-click (on a Mac ⌘-click) on a chevron opens or closes all of its kind: what was clicked goes the other way, and the rest go with
// it.  The cards and lines that fold (<details>), all of the page or the dialog, do it here. The tree of Operate ▸ DNS Cache does it where it is drawn.
const allOfThem = (e) => e.ctrlKey || e.metaKey;
document.addEventListener("click", (e) => {
  const sum = allOfThem(e) && !e.defaultPrevented && e.target.closest ? e.target.closest("summary") : null, one = sum && sum.parentElement;
  if (!one || one.tagName !== "DETAILS") return;
  const inner = e.target.closest("a,button,input,select,label");
  if (inner && sum.contains(inner)) return;
  e.preventDefault();
  const open = !one.open;
  for (const d of (one.closest("dialog,[role=dialog],#main") || document).querySelectorAll("details")) d.open = open;
});

// The sidebar has one group open, the one of the page shown; navAll (Ctrl-click) keeps all of them open until a heading is clicked again.
let navAll = false;
function navGroups(isOpen) {
  for (const g of root.querySelectorAll(".nav-group")) {
    const label = g.querySelector(".nav-group-label"), open = isOpen(g.dataset.group, g.classList.contains("single"), label.classList.contains("open"));
    label.classList.toggle("open", open);
    label.setAttribute("aria-expanded", String(open));
    g.querySelector(".nav-items").classList.toggle("hidden", !open);
  }
}
const openNavGroup = (name) => navGroups((g, single) => (navAll && !single) || g === name);

function showShell() {
  stopAllTimers();
  clear(root);
  const s = state.session;
  const groups = [[TOPO, []]].concat(NAV_GROUPS).map(([name, items]) => h("div", { class: "nav-group", "data-group": name },
    h("button", { type: "button", class: "nav-group-label", "aria-expanded": "false",
      onclick: (e) => {
        if (allOfThem(e)) { navAll = e.currentTarget.getAttribute("aria-expanded") !== "true"; navGroups(() => navAll); return; }
        navAll = false;
        if (name === TOPO) selectTab("topology"); else openNavGroup(name);
      } },
      h("span", { class: "nav-chevron" }), name),
    h("div", { class: "nav-items hidden" },
      items.map(([id, label]) => h("button", { type: "button", class: "nav-item", "data-tab": id, onclick: () => selectTab(id) }, label)))));
  const nav = h("nav", { class: "side", "aria-label": "Sections" },
    h("div", { class: "mark" }, h("div", { class: "brand" }, "DNSDirector"),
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
    [n.addr, nodeLabel(n) + (n.is_primary ? " · primary" : "") + (n.reachable ? "" : n.checking ? " · checking…" : " · unreachable"), !n.reachable && n.addr !== state.target]));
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

// Gateways  (CLI: --show-gateways, --show-neighbors)
// Virtual MACs (Monitor ▸ Gateways ▸ Test): asks this node to check that replies addressed to a virtual MAC reach it, and shows what
// it found.  Nothing changes unless the person presses "Use real MAC addresses", which is offered only when the test says they are not delivered.
const vmacWords = { delivered: "delivered", "not-delivered": "NOT delivered", inconclusive: "inconclusive" };
const vmacLine = (r) => "Virtual MACs: " + (vmacWords[r.verdict] || r.verdict) + " — " + r.detail;

// Shown only when this node is part of a multi-node cluster.
const sharedTag = (f) => (f.shared && state.clustered
  ? h("span", { class: "pill info tiny", title: "Replicated from the cluster's primary. Changes made here are accepted by the primary first." }, "shared") : null);

// A small table for a list of lines made of a few columns (Sort list, single sign-on users): rows to edit in place, drag to
// reorder, a filter box, paging, a and a right-click menu (Edit, Copy, Paste, Add row, Move, Delete).
// spec: {cols: [{name, ph, opts?}], parse(line) -> [cell, ...], format(cells) -> [line, ...], mark(cells) -> true when the row is
// not complete (outlined and not saved), empty: text for no rows}.
const rowClips = {};
// the short lists (a handful of rows) have no filter box and no paging; the long ones (clients, domains, users) do
const SMALL_TABLES = new Set(["ldapservers", "servers", "fallback", "neighbors", "morevip4", "morevip6", "community", "snmpacl", "metricsacl", "guiacl", "mcpacl", "queries", "exempt"]);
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
    empty.textContent = data.length ? "No rows match the filter." : (spec.empty || "No rows.") + " Right-click here ▸ Add.";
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
  guiacl: oneCol("guiacl", "Address or network", "10.1.0.0/24, 192.0.2.5, 2001:db8::/32", "Nobody may open the GUI there."),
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
    h("td", {}, p.reachable ? pill("yes", "ok") : p.checking ? pill("checking…", "info") : p.restarting ? pill("restarting", "info") : pill("NO", "bad"), p.updating || p.restarting ? [" ", pill("updating", "warn")] : null),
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
    const days = c.expired ? 0 : Number(c.days_left), shared = c.source === "gui", selfS = c.source === "self-signed";
    const tone = c.error || c.expired ? "bad" : c.expires_soon ? "warn" : "ok";
    clear(info).append(...(c.error ? [] : [KIT.top(
      KIT.hero({ score: Math.min(1, days / 90), tone, text: c.expired ? "0" : String(days), cap: "days left", head: c.expired ? "The certificate has expired" : c.expires_soon ? "The certificate expires soon" : "The certificate is valid", sub: "until " + when(c.not_after) }),
      KIT.tiles([
        { tone: selfS || shared ? "warn" : "ok", icon: "cert", label: "Trust", value: shared ? "Same as the GUI" : selfS ? "Self-signed" : "Custom", sub: shared ? "probably not valid for these names" : selfS ? "browsers show a warning" : "from your own authority" },
        { tone: "t3", icon: "tag", label: "Issued to", value: h("span", { class: "dash-tile-small" }, c.subject), sub: "by " + c.issuer },
        { tone: "t7", icon: "globe", label: "Names", value: String(new Set([...(c.dns_names || []), ...(c.ip_addresses || [])]).size), sub: "DNS names and addresses" },
        { tone: "t5", icon: "box", label: "Source", value: h("span", { class: "dash-tile-small" }, sourceLabel[c.source] || c.source), sub: c.chain_length + " in the chain" }]))]),
      h("div", { class: "card" },
      h("header", {}, h("h2", {}, tc("Current certificate")), pill(c.source === "self-signed" ? "Not trusted by browsers" : c.source === "gui" ? "Same as the GUI" : "Custom", c.source === "self-signed" || c.source === "gui" ? "warn" : "ok"), c.error ? pill("problem", "bad") : left),
      h("div", { class: "body" }, c.error ? h("div", { class: "notice bad" }, c.error) : kv([
        ["Where it comes from", sourceLabel[c.source] || c.source],
        ["Issued to", c.subject], ["Issued by", c.issuer + (c.self_signed ? " (itself)" : "")],
        ["Valid for", [...new Set([...(c.dns_names || []), ...(c.ip_addresses || [])])].join(", ") || "–"],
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
          h("p", { class: "hint" }, DNSCERT ? "Without a certificate of its own, DNS over TLS and HTTPS present the GUI's." : "DNSDirector can make its own certificate. Browsers do not trust it, but connections are still encrypted."),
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

// ── charts that can be dragged through time ──────────────────────────────────
// chartPan lets the charts in root be dragged: right is earlier, left is forward again.  o: span() is the stretch shown, first() the
// oldest there is (0: not known), show(secs) writes the dates for a drag of so many seconds back, go(secs) is the end of one.  It
// answers with busy(): a drag is under way.  A chart takes part when it says how long it is (chartSpan); what moves in it are the
// groups made by chartWindow.  end() is called when a drag moved nothing.
const chartPan = (root, o) => {
  let pan = null;
  root.classList.add("chartpan");
  const move = (secs) => { for (const g of root.querySelectorAll("svg.qchart")) if (g.qsecs) for (const m of g.querySelectorAll(".qmove")) m.setAttribute("transform", "translate(" + ((g.qoff || 0) + secs) / g.qsecs * g.qwidth + " 0)"); };
  root.addEventListener("pointerdown", (e) => {
    const on1 = e.target.closest(".qhit, .qmove"), svg = on1 && on1.closest("svg.qchart"), hit = svg && svg.querySelector(".qhit");
    if (e.button || pan || !hit || !svg.qsecs || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const s = o.span();
    if (!s || !(s.to > s.from)) return;
    const first = o.first(), perPx = svg.qsecs / (hit.getBoundingClientRect().width || 1), x = e.clientX, id = e.pointerId;
    const back = first ? Math.max(0, s.from - first) : 3650 * 86400, on = Math.max(0, Date.now() / 1000 - s.to);
    let secs = 0, moved = false;
    const drag = (ev) => {
      if (ev.pointerId !== id || (!moved && Math.abs(ev.clientX - x) < 5)) return;
      moved = true;
      document.documentElement.classList.add("qpanning");
      secs = Math.max(-on, Math.min(back, (ev.clientX - x) * perPx));
      move(secs); o.show(secs);
    };
    const end = (ev) => {
      if (ev.pointerId !== id) return;
      for (const [k, f] of [["pointermove", drag], ["pointerup", end], ["pointercancel", end]]) document.removeEventListener(k, f);
      document.documentElement.classList.remove("qpanning");
      pan = null;
      if (!root.isConnected) return;
      if (!moved) { o.end(); return; }
      const eat = (c) => { c.stopPropagation(); c.preventDefault(); };   // the click that ends a drag opens nothing
      window.addEventListener("click", eat, true); setTimeout(() => window.removeEventListener("click", eat, true), 0);
      if (!secs || ev.type === "pointercancel") { move(0); o.show(0); o.end(); return; }
      for (const g of root.querySelectorAll("svg.qchart")) g.qoff = (g.qoff || 0) + secs;   // they stay where they were let go until the new ones are there
      o.go(secs);
    };
    pan = { id };
    for (const [k, f] of [["pointermove", drag], ["pointerup", end], ["pointercancel", end]]) document.addEventListener(k, f);
  });
  return { busy: () => !!pan };
};
// chartWindow adds a part of a chart whose content moves with a drag, cut off at its sides, and answers with the group to draw in
const chartWindow = (svg, x, y, w, ht) => {
  const el = (tag, attrs) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const g = el("g", { class: "qmove" }), box = el("svg", { x, y, width: w, height: ht, viewBox: [x, y, w, ht].join(" ") });
  box.append(g); svg.append(box);
  return g;
};
// chartSpan says how many seconds the width of a chart's plot stands for (0: it cannot be dragged)
const chartSpan = (svg, secs, width) => { if (secs > 0) { svg.qsecs = secs; svg.qwidth = width; svg.classList.add("qpan"); } };
const spanText = (s) => {
  const a = new Date(s.from * 1000), b = new Date(s.to * 1000);
  const day = (d) => d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  if (s.to - s.from > 2 * 86400) return day(a) + " – " + day(b);
  const hm = (d) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return day(a) + " " + hm(a) + " – " + (day(a) === day(b) ? "" : day(b) + " ") + hm(b);
};
// dragRange is the time range of a page with draggable charts: the stretch a drag moved to (instead of the one up to now), its dates and
// the way back to now (the element .at, beside the range).  o: secs() is the length of the range picked (0: it cannot be moved), base()
// a picked stretch that does not end now, else null; custom() the two date fields when they are what is picked, else null; snap(s) a
// stretch as the page can show it; load() asks for the page's numbers again; now() goes back to the present.
const dragRange = (o) => {
  let moved = null, oldest = 0, start = null, waiting = false, missed = false;
  const pans = [], at = h("span", { class: "rangeat" });
  const now = () => Math.floor(Date.now() / 1000);
  const field = (sec) => { const d = new Date(sec * 1000); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const custom = () => (o.custom && o.custom()) || null;
  const busy = () => pans.some((p) => p.busy());
  const shown = () => {
    const c = custom();
    if (c) return { from: Math.floor(new Date(c[0].value) / 1000), to: Math.floor(new Date(c[1].value) / 1000) };
    return moved || (o.base && o.base()) || (o.secs() ? { from: now() - o.secs(), to: now() } : null);
  };
  const write = (s) => at.replaceChildren(...(s ? [h("span", {}, spanText(s)), h("a", { href: "#", onclick: (e) => { e.preventDefault(); moved = null; write(null); o.now(); } }, "Now")] : []));
  const by = (secs) => { const s = { from: Math.round(start.from - secs), to: Math.round(start.to - secs) }; return o.snap && !custom() ? o.snap(s) : s; };
  return {
    at,
    moved: () => moved,
    // draw() before the numbers of a page are drawn: false while a drag is under way (they are asked for again after it)
    draw: () => { waiting = false; missed = busy(); return !missed; },
    hold: () => busy() || waiting,   // the charts are not where their numbers say: nothing draws them again from the old ones
    first: (sec) => { oldest = sec || 0; },   // the oldest there is; not known: no further back than what is shown
    reset: () => { moved = null; write(null); },
    attach: (root) => {
      pans.push(chartPan(root, {
        span: () => (start = shown()), first: () => (typeof oldest === "function" ? oldest() : oldest) || start.from,
        show: (secs) => { const c = custom(); if (c) { const s = by(secs); c[0].value = field(s.from); c[1].value = field(s.to); } else write(secs ? by(secs) : moved); },
        end: () => { if (missed) { missed = false; o.load(); } },
        go: (secs) => {
          if (!custom()) { const s = by(secs); moved = s.to >= Date.now() / 1000 - (s.to - s.from) / 200 ? null : s; write(moved); }
          waiting = true; missed = false; o.load();
        } }));
    },
  };
};

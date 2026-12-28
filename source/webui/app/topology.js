"use strict";
// DNSDirector web GUI: the topology page.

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
    const times = chartWindow(svg, 0, H - B, W, B), lines = chartWindow(svg, L - 1, T - 3, pw + 2, ph + 6);   // what a drag moves
    chartSpan(svg, (n - 1) * d.step, pw);
    const ticks = Math.min(8, n);
    const long = d.step >= 600 && d.to - d.from > 20 * 3600;
    for (let k = 0; k < ticks; k++) {
      const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
      times.append(sv("text", { class: "qax", x: x(i), y: H - 8, "text-anchor": k === 0 ? "start" : k === ticks - 1 ? "end" : "middle" }, stampV(d.start + i * d.step, d.step, long)));
    }
    for (const s of series) {
      let path = "", pen = false;
      s.values.forEach((v, i) => { if (v < 0) { pen = false; return; } path += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1); pen = true; });
      if (path) lines.append(sv("path", { class: "qline " + s.cls, d: path }));
      // a minute with data between two without has no line to show it: a dot, so it is not mistaken for nothing
      s.values.forEach((v, i) => { if (v >= 0 && !(i > 0 && s.values[i - 1] >= 0) && !(i < n - 1 && s.values[i + 1] >= 0)) lines.append(sv("circle", { class: "qpt " + s.cls, r: 2.5, cx: x(i).toFixed(1), cy: y(v).toFixed(1) })); });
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
  const STATS_SPAN = { "1h": 3600, "1d": 86400, "7d": 7 * 86400 };
  async function statsDialog(spec, rng, dragged) {   // spec: { key, title, kind }; dragged: the graphs were (core.js), and the stretch they were left at is what to show
    rng = rng || "1h";
    let d = dlg && dlg.dataset.stats === spec.key ? dlg : null;
    if (!d) {
      const sum = h("p", { class: "hint" }, "Loading…");
      const body = h("div", {});
      const tabs = h("div", { class: "toolbar" }, h("span", { class: "segs", role: "group", "aria-label": "Time range" }, [["1h", "Last hour"], ["1d", "Last day"], ["7d", "Last week"]].map(([k, l]) =>
        h("button", { class: "seg", type: "button", "data-r": k, onclick: () => statsDialog(spec, k) }, l))));
      const nodes = h("span", { class: "hint stats-nodes" });   // a gateway's graphs: which nodes' history this is (filled in below)
      const drag = dragRange({ secs: () => STATS_SPAN[d.rng], load: () => statsDialog(spec, d.rng, true), now: () => statsDialog(spec, d.rng) });
      drag.attach(body);
      tabs.append(drag.at, nodes);
      d = openDialog("Statistics — " + spec.title, tabs, sum, body);
      d.prepend(h("button", { class: "dlg-x", type: "button", "aria-label": "Close", title: "Close", onclick: closeEditor }, "✕"));   // first, so it floats to the top-right corner and sticks there
      d.dataset.stats = spec.key;
      d.style.width = "min(46rem, calc(100vw - 2rem))";   // CSSOM, allowed by the CSP
      d.sum = sum; d.body = body; d.nodes = nodes; d.drag = drag; d.seq = 0;
    }
    for (const b of d.querySelectorAll(".segs .seg")) b.setAttribute("aria-pressed", b.dataset.r === rng ? "true" : "false");
    d.rng = rng;
    if (!dragged) d.drag.reset();
    const at = d.drag.moved(), my = ++d.seq;
    const sum = d.sum, body = d.body;
    try {
      const r = (await api("GET", "/api/serverstats?addr=" + encodeURIComponent(spec.key) + "&from=" + (at ? at.from + "&to=" + at.to : rng))).data;
      if (dlg !== d || d.seq !== my) return;   // closed, or another range was chosen meanwhile
      if (!d.drag.draw()) return;   // not from under the pointer
      d.drag.first(r.oldest);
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
  // Add ▸ Anycast address / DNS server (or NTP server) / Node (one item per node that was removed from the gateway) / DNSDirector address (ntpdir, with DNSDirector on the host)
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

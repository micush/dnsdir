"use strict";
// DNSDirector web GUI: the stats page.

// 2,710,532 -> 2.71M, 100,555,111 -> 100.56M: rounded to two decimals (a trailing 0 dropped), M, B, T from a million up; below a million in full
const shortCount = (v) => {
  v = Number(v || 0);
  if (v < 1e6) return Number(v).toLocaleString();
  const units = ["M", "B", "T"];
  let i = 0, x = v / 1e6;
  while (i < units.length - 1 && Math.round(x * 100) / 100 >= 1000) { x /= 1000; i++; }
  return String(Math.round(x * 100) / 100) + units[i];
};
const csvShare = (n, t) => (t > 0 ? Math.round((n / t) * 1e6) / 1e4 : "");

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
  const SPAN = { "1h": 3600, "1d": 86400, "7d": 7 * 86400, "30d": 30 * 86400 };
  let drag;   // the chart dragged through time (core.js)
  let range = "1h", qpsView = false, clientsView = false, sel = "", pickClient = "", pickDomain = "", pickProto = "", last = null, lastAt = 0, seq = 0, topPage = { c: 0, d: 0 }, topKey = { c: "", d: "" }, cFilter = "", dFilter = "", filterTimer = 0;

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
    } else if (drag.moved()) { from = String(drag.moved().from); to = String(drag.moved().to); }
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
    const times = chartWindow(svg, 0, H - B, W, B), lines = chartWindow(svg, L - 1, T - 3, pw + 2, ph + 6);   // what a drag moves
    chartSpan(svg, (n - 1) * d.step, pw);
    const ticks = Math.min(8, n);
    for (let k = 0; k < ticks; k++) {
      const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
      times.append(sv("text", { class: "qax", x: x(i), y: H - 8, "text-anchor": k === 0 ? "start" : k === ticks - 1 ? "end" : "middle" }, when2(d.start + i * d.step, d.step)));
    }
    for (const s of shown) {
      const pts = d[s.key].slice(0, n).map((v, i) => x(i).toFixed(1) + "," + y(v).toFixed(1)).join(" ");
      lines.append(sv("polyline", { class: "qline " + s.cls, points: pts }));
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
    // a different question starts a list on page one, but only the list whose rows it changes: picking a client changes
    // the domains, not the clients, so Top Clients stays on the page the click was made on (and the other way round)
    const tk = { c: [range, sel, pickDomain, pickProto, cFilter].join("|"), d: [range, sel, pickClient, dFilter].join("|") };
    for (const k of ["c", "d"]) if (tk[k] !== topKey[k]) { topKey[k] = tk[k]; topPage[k] = 0; }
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
      if (!drag.draw()) return;   // not from under the pointer
      drag.first(d.oldest);
      draw(d);
      if (wantUpd && u) drawUpdates(u); else clear(upds);
    } catch (e) { fail(status)(e); }
  }

  function setRange(r) {
    range = r;
    drag.reset();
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
      drag = dragRange({ secs: () => SPAN[range] || (last && last.to > last.from ? last.to - last.from : 0), custom: () => (range === "custom" ? [fromIn, toIn] : null), load, now: () => setRange(range) });
      bar = h("div", { class: "toolbar qbar" }, h("span", { class: "segs", role: "group", "aria-label": "Time range" }, [...rangeBtns.values()]),
        h("button", { class: "btn", type: "button", title: isGw() ? "Pick this node or Cluster to clear" : "Forget the counts and top lists", disabled: isGw() ? "" : null, onclick: clearStats }, "Clear"), customRow, drag.at);
      tiles = h("div", { class: "qtiles" });
      chartBox = h("div", { class: "card qchartcard" });
      drag.attach(chartBox);
      pies = h("div", { class: "qpies" });
      tops = h("div", { class: "grid2" });
      upds = h("div", { class: "qupd" });
      foot = h("p", { class: "hint" });
      cnote = h("div", {});
      main.append(status, bar, cnote, tiles, h("div", { class: "card" }, h("div", { class: "body" }, chartBox)), pies, tops, upds, foot);
      setRange(range);
    },
    async poll() {
      if (range === "custom" || drag.moved() || drag.hold()) return;   // what is past does not change
      if (Date.now() - lastAt >= REFRESH_MS) await load();
    },
  };
})();

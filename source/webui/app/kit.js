"use strict";
// InsightDirector web GUI: the pieces the Dashboard and Devices are made of (a health ring, tiles with an icon and a number,
// rounded cards with the accent line), for the other pages to use.  Their look is in style.css (.dash-card, .dash-tile, .dash-ring).
const KIT = (() => {
  const SVGNS = "http://www.w3.org/2000/svg";
  const sv = (tag, attrs, ...kids) => {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
    return el;
  };
  const ICON = {
    dev: "M4 7h16v10H4zM8 17v3M16 17v3M7 11h.01M11 11h6",
    port: "M5 9h14v8H5zM8 9V6h8v3M8 13h.01M11 13h.01M14 13h.01M17 13h.01",
    flow: "M3 12h4l3-7 4 14 3-7h4",
    route: "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 15V9a4 4 0 0 1 4-4h6M18 9v6a4 4 0 0 1-4 4H8",
    probe: "M12 21a9 9 0 1 0-9-9M12 12l6-6M3 12h2M12 3v2",
    bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
    ok: "M5 13l4 4L19 7",
    warn: "M12 4 2.5 20h19zM12 10v4M12 17h.01",
    bad: "M6 6l12 12M18 6 6 18",
    clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
    node: "M4 5h16v5H4zM4 14h16v5H4zM8 7.5h.01M8 16.5h.01",
    nodes: "M12 5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM19 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM12 5v6M12 11l-7 6M12 11l7 6",
    shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
    key: "M14 10a4 4 0 1 0-3.9 4L14 18h3v3h3v-3l-6-6zM8 10h.01",
    user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
    cert: "M6 3h12v14H6zM9 8h6M9 12h6M9 21l3-3 3 3v-4H9z",
    gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-2-4-2 1-2-1V5h-4v2l-2 1-2-1-2 4 2 1v2l-2 1 2 4 2-1 2 1v2h4v-2l2-1 2 1 2-4-2-1z",
    up: "M12 19V5M6 11l6-6 6 6",
    down: "M12 5v14M6 13l6 6 6-6",
    list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
    globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
    tag: "M3 12V4h8l10 10-8 8zM7.5 8h.01",
    box: "M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8",
  };
  const icon = (name) => sv("svg", { viewBox: "0 0 24 24", class: "dash-ico", "aria-hidden": "true" }, sv("path", { d: ICON[name] || name }));
  // a tile: {tone: ok|warn|bad|t1|t3|t7, icon, label, value, sub, extra, go}; go makes it a button
  const tile = (o) => h(o.go ? "button" : "div", { class: "dash-tile" + (o.tone ? " c-" + o.tone : ""), type: o.go ? "button" : null, onclick: o.go || null, title: o.title || null },
    h("div", { class: "dash-tile-top" }, o.icon ? icon(o.icon) : null, h("span", { class: "dash-tile-l" }, o.label)),
    h("div", { class: "dash-tile-v" }, o.value), h("div", { class: "dash-tile-s" }, o.sub || " "), o.extra || null);
  const tiles = (list) => { const l = list.filter(Boolean); return h("div", { class: "dash-tiles kit-tiles n" + Math.min(l.length, 6) }, l.map(tile)); };
  // a card: a title, a small line beside it, and what goes in it (a header of .card, so a page's own tables fit in it)
  const card = (title, sub, ...kids) => h("section", { class: "dash-card kit-card" },
    title ? h("header", { class: "dash-head" }, h("h2", {}, tc(title)), sub ? h("span", { class: "dash-sub" }, sub) : null) : null, ...kids);
  // the health ring: score 0..1, a caption under the number, tone ok|warn|bad|idle
  let ids = 0;
  function ring(score, tone, text, cap) {
    const R = 78, C = 2 * Math.PI * R, g = "kit-ring-" + (++ids);
    // the arc always carries its final value; the sweep-in is a CSS animation (.kit-ring), which runs only when the element is
    // made, so a ring that is morphed into the one on screen on a poll keeps still
    const off = C * (1 - Math.max(0, Math.min(1, score)));
    const val = sv("circle", { cx: 100, cy: 100, r: R, class: "ring-val", stroke: "url(#" + g + ")", "stroke-dasharray": C, "stroke-dashoffset": off, transform: "rotate(-90 100 100)" });
    return sv("svg", { class: "dash-ring kit-ring st-" + tone, viewBox: "0 0 200 200", role: "img", "aria-label": cap + " " + text },
      sv("defs", {}, sv("linearGradient", { id: g, x1: "0", y1: "0", x2: "1", y2: "1" }, sv("stop", { offset: "0", class: "ring-a" }), sv("stop", { offset: "1", class: "ring-b" }))),
      sv("circle", { cx: 100, cy: 100, r: R, class: "ring-track" }),
      ...Array.from({ length: 60 }, (_, i) => { const a = (i / 60) * 2 * Math.PI; return sv("line", { x1: 100 + 92 * Math.sin(a), y1: 100 - 92 * Math.cos(a), x2: 100 + (i % 5 ? 95 : 98) * Math.sin(a), y2: 100 - (i % 5 ? 95 : 98) * Math.cos(a), class: "ring-tick" }); }),
      val, sv("text", { x: 100, y: 104, class: "ring-pct" }, text), sv("text", { x: 100, y: 130, class: "ring-cap" }, String(cap).toUpperCase()));
  }
  // the hero: the ring on a glow, a headline and a line; {score, tone, text, cap, head, sub, kids}
  const hero = (o) => h("section", { class: "dash-card dash-hero kit-hero" }, h("div", { class: "dash-hero-in" }, h("div", { class: "dash-glow st-" + o.tone }), ring(o.score, o.tone, o.text, o.cap),
    h("div", { class: "dash-hero-text" }, h("div", { class: "dash-hero-h" }, o.head), h("div", { class: "dash-hero-s" }, o.sub || ""), ...(o.kids || []))));
  // a row of a hero and its tiles, as the Dashboard has them: the hero at the left, the tiles at the right
  const top = (heroEl, tilesEl) => h("div", { class: "kit-top" }, heroEl, tilesEl);
  // the cluster as the Monitor and Operate pages both show it: the members reachable (ring), and the numbers that tell the nodes apart
  function clusterTop(v) {
    const peers = v.peers || [], n = peers.length, up = peers.filter((p) => p.reachable || p.self).length;
    const vers = new Set(peers.filter((p) => p.version).map((p) => p.version));
    const tone = !n ? "idle" : up === n ? "ok" : up ? "warn" : "bad";
    const me = peers.find((p) => p.self);
    return top(
      hero({ score: n ? up / n : 1, tone, text: up + "/" + n, cap: "reachable", head: !n ? "No members" : up === n ? "All " + n + (n === 1 ? " node is" : " nodes are") + " reachable" : (n - up) + " of " + n + " nodes not reachable",
        sub: "Primary " + (v.primary_addr || "–") + " · epoch " + v.epoch }),
      tiles([
        { tone: "t1", icon: "node", label: "This node", value: h("span", { class: "dash-tile-small" }, (me && me.hostname) || v.self || "–"), sub: String(v.role || "").toUpperCase() },
        { tone: "t3", icon: "nodes", label: "Epoch", value: v.epoch, sub: "shared settings rev. " + v.shared_rev },
        { tone: vers.size > 1 ? "warn" : "ok", icon: "tag", label: "Version", value: vers.size > 1 ? vers.size + " differ" : [...vers][0] || "–", sub: vers.size > 1 ? [...vers].join(", ") : "same on every node" },
        { tone: v.last_sync_error || v.conflict ? "bad" : "ok", icon: v.last_sync_error || v.conflict ? "warn" : "ok", label: "Sync", value: v.last_sync_error || v.conflict ? "Failing" : "In sync", sub: v.last_sync_error || v.conflict || "last sync succeeded" }]));
  }
  // a small area under a line for a list of numbers, in the colour of a tone (a tile's extra)
  function spark(values, tone) {
    const n = values.length, mx = Math.max(1, ...values), W = 120, H = 28, x = (i) => (n < 2 ? 0 : (i * W) / (n - 1)), y = (v) => H - 2 - (v / mx) * (H - 6);
    const line = values.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(" ");
    return sv("svg", { class: "kit-spark c-" + (tone || "t1"), viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", "aria-hidden": "true" },
      sv("path", { d: line + " L" + W + " " + H + " L0 " + H + " Z", class: "sp-area" }), sv("path", { d: line, class: "sp-line" }));
  }
  return { sv, icon, tile, tiles, card, ring, hero, top, clusterTop, spark };
})();

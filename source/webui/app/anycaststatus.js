"use strict";
// DNSDirector web GUI: the anycaststatus page.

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
  // the top of both panes: the sessions as a ring, FRR and the last apply as tiles, the pane's own two tiles, and the addresses announced
  function top(box, st, hero, own) {
    const ann = st.addresses.filter((a) => a.up).length;
    box.append(KIT.top(KIT.hero(hero), KIT.tiles([...own,
      { tone: !st.installed || !st.running ? "bad" : "ok", icon: !st.installed || !st.running ? "bad" : "ok", label: "FRR", value: !st.installed ? "Missing" : st.running ? "Running" : "Stopped", sub: !st.installed ? "not installed" : st.running ? "answering" : "not answering" },
      { tone: st.applied && st.applied.ok ? "ok" : "bad", icon: st.applied && st.applied.ok ? "ok" : "bad", label: "Last apply", value: st.applied && st.applied.ok ? "OK" : "Failed", sub: st.applied && !st.applied.ok ? st.applied.detail || "" : "configuration is in place" },
      { tone: "t7", icon: "globe", label: "Anycast", value: ann + "/" + st.addresses.length, sub: "addresses announced" }])));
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
    const live = new Map(st.peers.map((p) => [p.peer, p]));
    const nb = c.neighbors.filter((n) => !n.disabled), est = nb.filter((n) => (live.get(n.peer) || {}).state === "Established").length, bfdUp = nb.filter((n) => (live.get(n.peer) || {}).bfd === "up").length;
    top(box, st, { score: nb.length ? est / nb.length : 1, tone: !nb.length ? "idle" : est === nb.length ? "ok" : est ? "warn" : "bad", text: est + "/" + nb.length, cap: "established",
      head: !nb.length ? "No neighbors yet" : est === nb.length ? "All " + nb.length + (nb.length === 1 ? " BGP session is" : " BGP sessions are") + " established" : (nb.length - est) + " of " + nb.length + " BGP sessions are not established",
      sub: "AS " + c.asn + (c.router_id ? " · router id " + c.router_id : "") }, [
      { tone: "t1", icon: "route", label: "Local AS", value: String(c.asn), sub: c.router_id ? "router id " + c.router_id : "" },
      { tone: "t3", icon: "up", label: "BFD up", value: bfdUp + "/" + nb.length, sub: "sessions with BFD" },
      { tone: "t7", icon: "flow", label: "Prefixes sent", value: String(st.peers.reduce((a, p) => a + (p.state === "Established" ? Number(p.sent) || 0 : 0), 0)), sub: "to established neighbors" }]);
    for (const n of st.notes || []) box.append(h("div", { class: "muted kit-note" }, n));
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
    const full = os.peers.filter((p) => p.state === "Full").length, want = oc.interfaces.filter((f) => !f.disabled).length;
    top(box, os, { score: want ? Math.min(1, full / want) : 1, tone: !want ? "idle" : full >= want ? "ok" : full ? "warn" : "bad", text: full + "/" + want, cap: "full",
      head: !want ? "No OSPF interfaces" : full >= want ? "Every OSPF interface has a full neighbor" : (want - Math.min(want, full)) + " of " + want + " OSPF interfaces lack a full neighbor",
      sub: "router id " + oc.router_id }, [
      { tone: "t1", icon: "route", label: "Router ID", value: h("span", { class: "dash-tile-small" }, oc.router_id || "–"), sub: oc.interfaces.length + " interface" + (oc.interfaces.length === 1 ? "" : "s") },
      { tone: "t3", icon: "up", label: "Neighbors", value: String(os.peers.length), sub: os.peers.filter((p) => p.bfd === "up").length + " with BFD up" },
      { tone: "t7", icon: "flow", label: "Areas", value: String(new Set(oc.interfaces.map((f) => f.area)).size), sub: "in use" }]);
    for (const n of (os.notes || []).filter((n) => !/^Nothing is announced/.test(n))) box.append(h("div", { class: "muted kit-note" }, n));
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

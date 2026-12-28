"use strict";
// DNSDirector web GUI: the alerts page.

// Configure ▸ General, Gateway groups, DNS proxy, Web GUI and Cluster: one page each, all made from the one form
// (every page shows its own panel and saves through the same call).

// Configure ▸ Alerts: where alerts are sent, and the rules.  The rules come from the node (its catalog), the settings go back
// in the dns.alerts block; only a rule that was touched is written out in full, so the others keep following the defaults.
const ALERT_FIX = { recheck: "Check the upstream servers now", flush_cache: "Empty the answer cache", restart_dns: "Restart the DNS listeners", renew_certificate: "Renew the automatic certificate" };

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
      // the top: how it stands (the ring) and what is open, by kind, as tiles
      const live = open.filter((x) => !x.silenced_until), need = live.filter((x) => !x.acked);
      const nCrit = need.filter((x) => x.severity === "critical").length, nWarn = need.filter((x) => x.severity === "warning").length;
      const tone = nCrit ? "bad" : nWarn ? "warn" : "ok";
      box.append(KIT.top(
        KIT.hero({ score: Math.max(.12, 1 - nCrit * .34 - nWarn * .12), tone, text: String(need.length), cap: "need attention",
          head: need.length ? need.length + (need.length === 1 ? " alert needs" : " alerts need") + " attention" : "Nothing needs attention",
          sub: v.node + " · " + open.length + " open, " + open.filter((x) => x.acked).length + " acknowledged, " + open.filter((x) => x.silenced_until).length + " silenced" }),
        KIT.tiles([
          { tone: "bad", icon: "bad", label: "Critical", value: nCrit, sub: nCrit ? "not acknowledged" : "none open" },
          { tone: "warn", icon: "warn", label: "Warnings", value: nWarn, sub: nWarn ? "not acknowledged" : "none open" },
          { tone: "t1", icon: "ok", label: "Acknowledged", value: open.filter((x) => x.acked).length, sub: "someone is on it" },
          { tone: "t7", icon: "clock", label: "Silenced", value: open.filter((x) => x.silenced_until).length + " / " + v.silences.length, sub: "alerts / silence rules" }])));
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

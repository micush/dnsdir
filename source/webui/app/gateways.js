"use strict";
// DNSDirector web GUI: the gateways page.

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
      // the top: how many members of every group are forwarding and answering, then the numbers that tell the groups apart
      const mem = r.data.flatMap((g) => g.members), good = (m) => (m.state === "active" || m.state === "forward") && m.service_up !== false;
      const nGood = mem.filter(good).length, expired = mem.filter((m) => m.state === "expired").length, silent = mem.filter((m) => m.service_up === false).length;
      const gaps = mem.filter((m) => !m.local && m.hello_avg_ms).map((m) => m.hello_avg_ms), agcs = r.data.filter((g) => g.agc).length;
      const tone = !mem.length ? "idle" : nGood === mem.length ? "ok" : nGood ? "warn" : "bad";
      out.append(KIT.top(
        KIT.hero({ score: mem.length ? nGood / mem.length : 1, tone, text: nGood + "/" + mem.length, cap: "forwarding",
          head: nGood === mem.length ? "All " + r.data.length + (r.data.length === 1 ? " gateway is" : " gateways are") + " healthy" : (mem.length - nGood) + " of " + mem.length + " members need attention",
          sub: r.data.length + (r.data.length === 1 ? " group" : " groups") + " · " + agcs + " with an AGC" }),
        KIT.tiles([
          { tone: "t1", icon: "route", label: "Groups", value: r.data.length, sub: r.data.map((g) => g.name || "Group " + g.group_id).join(", ") },
          { tone: expired ? "bad" : "ok", icon: expired ? "bad" : "ok", label: "Expired", value: expired, sub: expired ? "members that stopped sending hellos" : "every member is sending hellos" },
          { tone: silent ? "warn" : "ok", icon: silent ? "warn" : "ok", label: "Service", value: (mem.length - silent) + "/" + mem.length, sub: silent ? silent + " not answering" : "every member answering" },
          { tone: "t7", icon: "clock", label: "Slowest hello", value: gaps.length ? Math.max(...gaps).toFixed(0) + " ms" : "–", sub: gaps.length ? "average gap, worst member" : "this node only" }])));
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

"use strict";
// AnyName web GUI: the dns page.

const fmtMs = (n) => (n == null ? "–" : Number(n).toFixed(2));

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
      // the top: how many upstream servers answer (the ring), beside the numbers of this node
      const srv = pools.flatMap((p) => p.servers.filter((x) => !x.fallback)), upN = srv.filter((x) => x.healthy).length, fbOnly = pools.some((p) => p.using_fallback);
      const ansPct = Number(d.queries) ? Math.round((100 * Number(d.answered)) / Number(d.queries)) : null;
      const heroEl = KIT.hero({ score: srv.length ? upN / srv.length : 1, tone: !srv.length ? "idle" : fbOnly || upN === 0 ? "bad" : upN < srv.length ? "warn" : "ok", text: upN + "/" + srv.length, cap: "servers up",
        head: !srv.length ? "No upstream servers" : fbOnly ? "Every server is down: using the fallback" : upN === srv.length ? "All " + srv.length + (srv.length === 1 ? " server is up" : " servers are up") : (srv.length - upN) + " of " + srv.length + " servers are down",
        sub: pools.length + (pools.length === 1 ? " pool" : " pools") + (ansPct === null ? "" : " · " + ansPct + "% of queries answered") });
      out.append(KIT.top(heroEl, h("div", { class: "stats kit-tiles" }, stat("Queries", d.queries), stat("Answered", d.answered), stat("SERVFAIL", d.servfail),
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
        })())));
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
            p.client_byte_rate ? pill("byte limit " + p.client_byte_rate.toLocaleString() + " B/s per network" + (p.byte_limited ? " · " + p.byte_limited.toLocaleString() + " held back" : ""), p.byte_limited ? "warn" : "info") : null,
            p.udp_global_qps || p.udp_global_bytes ? pill("UDP cap " + [p.udp_global_qps ? p.udp_global_qps.toLocaleString() + " q/s" : "", p.udp_global_bytes ? p.udp_global_bytes.toLocaleString() + " B/s" : ""].filter(Boolean).join(", ") + (p.global_limited ? " · " + p.global_limited.toLocaleString() + " held back" : ""), p.global_limited ? "warn" : "info") : null,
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

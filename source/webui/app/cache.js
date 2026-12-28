"use strict";
// DNSDirector web GUI: Operate ▸ DNS Cache, the answer cache of one node as a tree.  (CLI: --cache-show, --cache-add, --cache-delete)

VIEWS.opdns = (() => {
  const STEP = 200, MAX = 5000;
  let treeEl, details, noteEl, errEl, findEl;
  let pools, lists, open, limits, items, order, selected, anchor, find, drawn, rootOpen, seq = 0;

  const readOnly = () => !!(state.session && state.session.read_only);
  const num = (n) => Number(n).toLocaleString();
  const answers = (n) => num(n) + (n === 1 ? " answer" : " answers");
  const fail = (e) => { errEl.textContent = e && e.message ? e.message : String(e || ""); };
  const folderKey = (pool, dir) => "d:" + pool + ":" + dir;
  const q = (o) => Object.entries(o).map(([k, v]) => k + "=" + encodeURIComponent(v)).join("&");
  const call = async (path) => (await api("GET", path)).data;

  // the listing of one folder ("" is the top of a pool)
  async function load(pool, dir, into) {
    const key = folderKey(pool, dir);
    into[key] = await call("/api/cache/list?" + q({ pool, dir, find, max: limits[key] || STEP }));
  }

  // asks again for the pools and every open folder, so that all the counts that show are of the same moment; what is
  // gone leaves the tree and the selection.  The old tree stays up until the new one is complete.
  async function reload() {
    const mine = ++seq;
    errEl.textContent = "";
    try {
      const p = (await call("/api/cache/list")).pools;
      if (mine !== seq) return;
      const next = {}, found = {};
      const walk = async (pool, dir) => {
        await load(pool, dir, next);
        for (const e of next[folderKey(pool, dir)].entries) {
          const key = "e:" + pool + ":" + e.id;
          if (mine === seq && open.has(key)) await loadAnswer(key, pool, e.id, found);
        }
        for (const f of next[folderKey(pool, dir)].folders) {
          if (mine === seq && open.has(folderKey(pool, f.dir))) await walk(pool, f.dir);
        }
      };
      for (const pl of p) {
        if (p.length === 1 || open.has("p:" + pl.pool)) await walk(pl.pool, "");
        else await load(pl.pool, "", next); // for its count
      }
      if (mine === seq) { pools = p; lists = next; details = found; }
    } catch (e) { if (mine === seq) fail(e); }
    if (mine !== seq) return;
    drawn = true;
    draw();
    for (const k of [...selected]) if (!items.has(k)) selected.delete(k);
    draw();
  }

  // the rows that show, top to bottom
  function rows() {
    const out = [];
    items = new Map();
    const add = (it) => { items.set(it.key, it); out.push(it); };
    const walk = (pool, dir, depth, parent) => {
      const l = lists[folderKey(pool, dir)];
      if (!l) return;
      for (const f of l.folders) {
        const key = folderKey(pool, f.dir);
        add({ key, kind: "folder", pool, dir: f.dir, label: f.label, name: f.name, count: f.count, failures: f.failures, depth, parent, open: open.has(key) });
        if (open.has(key)) walk(pool, f.dir, depth + 1, key);
      }
      const more = (n, what) => out.push({ key: "m:" + what + folderKey(pool, dir), kind: "more", pool, dir, depth, left: n });
      if (l.more_folders) more(l.more_folders, "f");
      for (const e of l.entries) {
        const label = e.type + "  " + e.transport + (e.transport === "UDP" ? " " + e.udp_size : "") + (e.flags ? "  " + e.flags : "") + (e.subnet ? "  " + e.subnet : "");
        const key = "e:" + pool + ":" + e.id;
        add({ key, kind: "entry", pool, id: e.id, label, name: (e.name || ".") + " " + label, count: 1, entry: e, depth, parent, open: open.has(key) });
        if (open.has(key)) for (const text of details[key] || []) out.push({ kind: "info", text, depth: depth + 1 });
      }
      if (l.more_entries) more(l.more_entries, "e");
    };
    if (pools.length) {
      // the root of the tree, "." : everything this node has cached
      const total = (p) => (lists[folderKey(p.pool, "")] || {}).total || 0;
      add({ key: "root", kind: "root", pool: pools[0].pool, label: ".", name: ".", count: pools.reduce((a, p) => a + total(p), 0), depth: 0, parent: null, open: rootOpen });
      if (rootOpen && pools.length === 1) walk(pools[0].pool, "", 1, "root");
      else if (rootOpen) for (const p of pools) {
        const key = "p:" + p.pool;
        add({ key, kind: "pool", pool: p.pool, label: p.label, name: p.label, count: total(p), depth: 1, parent: "root", open: open.has(key) });
        if (open.has(key)) walk(p.pool, "", 2, key);
      }
    }
    order = out.filter((r) => r.kind !== "more" && r.kind !== "info").map((r) => r.key);
    return out;
  }

  // what is selected, without what a selected folder already holds
  const chosen = () => [...selected].map((k) => items.get(k)).filter(Boolean).filter((it) => {
    for (let p = it.parent; p; p = items.get(p).parent) if (selected.has(p)) return false;
    return true;
  });

  async function toggleOpen(it) {
    const was = it.kind === "root" ? rootOpen : open.has(it.key);
    if (it.kind === "root") rootOpen = !was; else if (was) open.delete(it.key); else open.add(it.key);
    draw();
    if (was) return;
    if (it.kind === "entry") { await loadAnswer(it.key, it.pool, it.id, details); draw(); } else await reload();
  }

  // Ctrl-click on a chevron: every folder, then every answer, up to ALL of them (each is read from the node on its own, and is asked again
  // with every change).  Closing them closes all.
  const ALL = 200;
  async function toggleAll(on) {
    const mine = ++seq;
    if (!on) { open.clear(); rootOpen = false; draw(); return; }
    rootOpen = true;
    for (const p of pools) open.add("p:" + p.pool);
    const next = { ...lists }, found = { ...details }, todo = new Set(open);
    let level = pools.map((p) => ({ pool: p.pool, dir: "" })), entries = [], n = 0;
    const eight = async (l, f) => { for (let i = 0; i < l.length && mine === seq; i += 8) await Promise.all(l.slice(i, i + 8).map(f)); };
    try {
      while (level.length && n < ALL && mine === seq) {
        const now = level.slice(0, ALL - n), rest = level.slice(now.length);
        await eight(now, async (x) => { if (!next[folderKey(x.pool, x.dir)]) await load(x.pool, x.dir, next); });
        if (mine !== seq) return;
        for (const x of now) {
          const l = next[folderKey(x.pool, x.dir)];
          if (x.dir) { todo.add(folderKey(x.pool, x.dir)); n++; }
          rest.push(...l.folders.map((f) => ({ pool: x.pool, dir: f.dir })));
          entries.push(...l.entries.map((e) => ({ key: "e:" + x.pool + ":" + e.id, pool: x.pool, id: e.id })));
        }
        level = rest;
      }
      const left = level.length + Math.max(0, entries.length - (ALL - n));
      entries = entries.slice(0, ALL - n);
      await eight(entries, async (e) => { if (!found[e.key]) await loadAnswer(e.key, e.pool, e.id, found); });
      if (mine !== seq) return;
      for (const e of entries) todo.add(e.key);
      open = todo; lists = next; details = found;
      if (left) noteEl.textContent = "Opened the first " + ALL + "; the rest are still closed";
    } catch (e) { if (mine === seq) fail(e); }
    if (mine === seq) draw();
  }

  function toggleSelect(it) {
    if (selected.has(it.key)) selected.delete(it.key); else selected.add(it.key);
    anchor = it.key;
    draw();
  }

  function clickRow(it, ev) {
    noteEl.textContent = "";
    if (allOfThem(ev) && !ev.shiftKey && ev.target.closest(".ctree-caret")) { toggleAll(!it.open); return; }   // on the name it selects
    if (ev.shiftKey) {
      const a = order.indexOf(anchor), b = order.indexOf(it.key);
      const range = a < 0 ? [it.key] : order.slice(Math.min(a, b), Math.max(a, b) + 1);
      if (!(ev.ctrlKey || ev.metaKey)) selected.clear();
      range.forEach((k) => selected.add(k));
      draw();
    } else if (ev.ctrlKey || ev.metaKey) toggleSelect(it);
    else {
      selected = new Set([it.key]);
      anchor = it.key;
      draw();
      toggleOpen(it);
    }
  }

  function menuRow(it, ev) {
    // on a Mac, Ctrl-click arrives here as the primary button: it adds to the selection
    if (ev.ctrlKey && ev.button === 0) { ev.preventDefault(); toggleSelect(it); return; }
    if (!selected.has(it.key)) { selected = new Set([it.key]); anchor = it.key; draw(); }
    if (readOnly()) { ev.preventDefault(); return; }
    const n = chosen().length;
    rowMenu([["Add…", () => askAdd(it)], [n > 1 ? "Delete " + n + " Items…" : "Delete…", askDelete, "danger"]])(ev);
  }

  function rowButton(it) {
    if (it.kind === "info") {
      const line = h("div", { class: "ctree-info" }, it.text);
      line.style.paddingLeft = 1.8 + it.depth * 1.1 + "rem";
      return line;
    }
    if (it.kind === "more") {
      const key = folderKey(it.pool, it.dir), at = limits[key] || STEP;
      const b = h("button", { type: "button", class: "ctree-row muted", disabled: at >= MAX, title: at >= MAX ? "Use Filter to narrow the list" : null,
        onclick: async () => { limits[key] = Math.min(MAX, at + STEP); await reload(); } },
        h("span", { class: "ctree-caret" }), h("span", { class: "ctree-name" }, num(it.left) + " more…"));
      b.style.paddingLeft = 0.5 + it.depth * 1.1 + "rem";
      return b;
    }
    const e = it.entry;
    const b = h("button", { type: "button", class: "ctree-row" + (selected.has(it.key) ? " sel" : ""), "data-key": it.key, "aria-pressed": String(selected.has(it.key)),
      "aria-expanded": String(!!it.open), onclick: (ev) => clickRow(it, ev), oncontextmenu: (ev) => menuRow(it, ev) },
      h("span", { class: "ctree-caret" }, it.open ? "▾" : "▸"),
      h("span", { class: "ctree-name" }, it.label),
      h("span", { class: "ctree-meta" + ((e && e.failure) || it.failures ? " warn" : "") }, e ? (e.failure ? "failure" : e.rcode !== "NOERROR" ? e.rcode : "") : num(it.count)));
    b.style.paddingLeft = 0.5 + it.depth * 1.1 + "rem";
    return b;
  }

  function draw() {
    if (!drawn) return;
    const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
    const list = rows();
    const empty = !pools.length ? "The cache is off" : rootOpen && !items.get("root").count ? (find ? "No match" : "Nothing cached") : "";
    clear(treeEl).append(...list.map(rowButton), ...(empty ? [h("div", { class: "empty" }, empty)] : []));
    if (focused) for (const b of treeEl.children) if (b.dataset.key === focused) b.focus();
  }

  const TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "PTR", "SOA", "SRV", "TXT", "NAPTR", "DS", "DNSKEY", "HTTPS"];

  // fetch a name and put the answer into the cache; at is the row right-clicked, or null
  function askAdd(at) {
    if (readOnly() || !pools || !pools.length) return;
    errEl.textContent = "";
    const pool = at ? at.pool : pools[0].pool;
    const start = !at || at.kind === "pool" || at.kind === "root" ? "" : at.kind === "folder" ? at.name : at.entry.name;
    const d = h("dialog", { class: "cv-dialog", "aria-label": "Add to the cache" });
    const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
    d.addEventListener("close", () => d.remove());
    const nameEl = h("input", { type: "text", value: start, "aria-label": "Name", autocomplete: "off", spellcheck: "false" });
    const typeEl = h("select", { "aria-label": "Type" }, TYPES.map((t) => h("option", { value: t }, t)));
    if (at && at.kind === "entry" && TYPES.includes(at.entry.type)) typeEl.value = at.entry.type;
    const bad = h("div", { class: "bad-text", role: "alert" });
    const buttons = [];
    const go = async (path) => {
      const name = nameEl.value.trim();
      if (!name) { nameEl.focus(); return; }
      bad.textContent = "";
      buttons.forEach((b) => { b.disabled = true; });
      try {
        const r = (await api("POST", path, { pool: String(pool), name, type: typeEl.value })).data;
        close();
        await reload();
        const failed = (r.nodes || []).filter((n) => n.error);
        noteEl.textContent = "Added " + name + " " + typeEl.value + (r.rcode && r.rcode !== "NOERROR" ? " (" + r.rcode + ")" : "");
        if (failed.length) fail(failed.map((n) => n.name + ": " + n.error).join(" · "));
      } catch (e) {
        bad.textContent = e.message;
        buttons.forEach((b) => { b.disabled = false; });
      }
    };
    const here = state.target && currentNode() ? nodeLabel(currentNode()) : "This Node";
    const button = (text, path) => { const b = h("button", { class: "btn primary", type: "button", onclick: () => go(path) }, text); buttons.push(b); return b; };
    const first = state.clustered ? "/api/cache/add" : "/api/cache/add-node";
    nameEl.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); go(first); } });
    d.append(h("h2", {}, "Add to the cache"), pools.length > 1 ? h("div", { class: "muted small" }, (pools.find((p) => p.pool === pool) || {}).label || "") : "",
      h("div", { class: "cadd" }, nameEl, typeEl), bad,
      h("div", { class: "toolbar" },
        state.clustered ? [button("All Nodes", "/api/cache/add"), button(here + " Only", "/api/cache/add-node")] : button("Add", "/api/cache/add-node"),
        h("button", { class: "btn", type: "button", onclick: close }, "Cancel")));
    root.append(d);
    d.showModal();
    nameEl.focus();
  }

  const ago = (s) => s < 60 ? s + " s" : s < 3600 ? Math.floor(s / 60) + " min" : s < 86400 ? Math.floor(s / 3600) + " h" : Math.floor(s / 86400) + " d";

  // what an open answer shows under itself: its records, then how it is kept
  async function loadAnswer(key, pool, id, into) {
    try {
      const d = await call("/api/cache/entry?" + q({ pool, id_key: id }));
      const lines = d.records.map((r) => (r.section === "answer" ? "" : r.section + "  ") + r.name + "  " + r.ttl + "  " + r.type + "  " + r.data);
      if (!lines.length) lines.push(d.failure ? "remembered failure, no records" : "no records");
      lines.push([d.rcode, "expires in " + d.expires + " s of " + d.life, d.bytes + " B", d.subnet, d.added ? "any client" : ""].filter(Boolean).join(" · "));
      if (d.asked_by) lines.push("last asked by " + d.asked_by + (d.asked_name ? " (" + d.asked_name + ")" : "") + " · " + ago(d.asked_ago) + " ago");
      into[key] = lines;
    } catch (e) { into[key] = [e.message]; }
  }

  function askDelete() {
    if (readOnly()) return;
    const c = chosen();
    if (!c.length) return;
    errEl.textContent = "";
    const shown = find; // what was listed is what gets deleted
    const targets = c.map((i) => (i.kind === "root" ? { pool: -1, all: true, find: shown } : i.kind === "entry" ? { pool: i.pool, id: i.id } : i.kind === "pool" ? { pool: i.pool, all: true, find: shown } : { pool: i.pool, dir: i.dir, find: shown }));
    const d = h("dialog", { class: "cv-dialog", "aria-label": "Delete from the cache" });
    const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
    d.addEventListener("close", () => d.remove());
    const go = async (path) => {
      close();
      try {
        let n = 0;
        for (let i = 0; i < targets.length; i += 1000) n += (await api("POST", path, { items: targets.slice(i, i + 1000) })).data.deleted;
        selected.clear();
        await reload();
        noteEl.textContent = "Deleted " + num(n);
      } catch (e) { fail(e); }
    };
    const names = c.slice(0, 5).map((i) => h("div", { class: "mono" }, i.name));
    if (c.length > 5) names.push(h("div", { class: "muted" }, "and " + num(c.length - 5) + " more"));
    const cancel = h("button", { class: "btn", type: "button", onclick: close }, "Cancel");
    const here = state.target && currentNode() ? nodeLabel(currentNode()) : "This Node";
    d.append(h("h2", {}, "Delete " + answers(c.reduce((a, i) => a + i.count, 0)) + "?"), h("div", { class: "cdel-names" }, names),
      h("div", { class: "muted" }, shown && c.some((i) => i.kind !== "entry") ? "Only names containing “" + shown + "”" : ""),
      h("div", { class: "toolbar" },
        state.clustered ? [h("button", { class: "btn danger", type: "button", onclick: () => go("/api/cache/delete") }, "All Nodes"),
          h("button", { class: "btn danger", type: "button", onclick: () => go("/api/cache/delete-node") }, here + " Only")]
          : h("button", { class: "btn danger", type: "button", onclick: () => go("/api/cache/delete-node") }, "Delete"),
        cancel));
    root.append(d);
    d.showModal();
    cancel.focus();
  }

  return {
    mount(main) {
      pools = []; lists = {}; details = {}; limits = {}; open = new Set(); items = new Map(); order = []; selected = new Set(); anchor = null; find = ""; drawn = false; rootOpen = true;
      let wait = null;
      findEl = h("input", { type: "search", class: "cfind", placeholder: "Filter", "aria-label": "Filter", autocomplete: "off", spellcheck: "false",
        oninput: () => { clearTimeout(wait); wait = setTimeout(() => { if (findEl.value.trim() === find) return; find = findEl.value.trim(); selected.clear(); noteEl.textContent = ""; reload(); }, 400); } });
      noteEl = h("span", { class: "muted small", role: "status" });
      errEl = h("span", { class: "bad-text", role: "alert" });
      treeEl = h("div", { class: "ctree", "aria-label": "Cached names",
        onkeydown: (ev) => { if (ev.key === "Delete" || (ev.key === "Backspace" && ev.metaKey)) { ev.preventDefault(); askDelete(); } } });
      main.append(h("div", { class: "toolbar" }, findEl, h("button", { type: "button", class: "btn", onclick: () => { noteEl.textContent = ""; reload(); } }, "Refresh"), noteEl, errEl),
        h("div", { class: "card", oncontextmenu: (ev) => { if (ev.defaultPrevented) return; if (readOnly()) return; rowMenu([["Add…", () => askAdd(null)]])(ev); } }, treeEl));
      reload();
    },
  };
})();

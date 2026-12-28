"use strict";
// DNSDirector web GUI: the acme page.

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
        h("p", { class: "hint" }, waiting ? "Waiting for it: DNSDirector looks every 30 seconds and orders the certificate as soon as every CNAME is in place." : "Each is a CNAME at whoever hosts your DNS. After this, nothing in your DNS ever changes again."),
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

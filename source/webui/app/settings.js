"use strict";
// DNSDirector web GUI: the settings page.

// ── configuration  (CLI: --show-config, --configure) ──────────────────────
const LB = ["roundrobin", "weighted", "hostpinned", "failover"];
const GROUP_FIELDS = [
  { shared: true, k: "name", l: "Name", t: "text", hint: "Optional label." },
  { shared: true, k: "group_id", l: "Group ID", t: "int", def: 1, min: 1, max: 255 },
  { k: "interface", l: "Interface", t: "text" },
  { shared: true, k: "fqdn", l: "VIP FQDN", t: "text", hint: "Optional, e.g. vip.example.com." },
  { shared: true, k: "anycast_fqdn", l: "Anycast FQDN", t: "text", hint: "Optional, e.g. any.example.com." },
  { br: true },
  { shared: true, k: "vip4", l: "IPv4 VIP/prefix", t: "text", hint: "e.g. 10.0.0.1/24 — empty to disable" },
  { shared: true, k: "vip6", l: "IPv6 VIP/prefix", t: "text", hint: "e.g. 2001:db8::1/64 — empty to disable" },
  { shared: true, k: "more_vip4", l: "More IPv4 addresses", t: "rows", rows: "morevip4", wide: true, hint: "Same subnet, one per row." },
  { shared: true, k: "more_vip6", l: "More IPv6 addresses", t: "rows", rows: "morevip6", wide: true, hint: "Same subnet, one per row." },
  { k: "priority", l: "Priority", t: "int", def: 100, min: 0, max: 255 },
  { shared: true, k: "lb_method", l: "LB method", t: "select", options: LB },
  { k: "weight", l: "Weight", t: "int", def: 100, min: 0, max: 255 },
  { shared: true, k: "hello_ms", l: "Hello interval (ms)", t: "int", max: 65535, def: 150, min: 1 },
  { shared: true, k: "hold_ms", l: "Hold time (ms)", t: "int", max: 65535, def: 750, min: 1 },
  { shared: true, k: "max_afns", l: "Max forwarders", t: "int", def: 128, min: 1, max: 255 },
  { shared: true, k: "key", l: "HMAC shared key", t: "text", weakKey: true },
  { k: "preempt", l: "Preemption", t: "bool" },
  { shared: true, k: "real_macs", l: "Use real MAC addresses (no virtual MACs)", t: "bool" },
  { shared: true, k: "neighbors", l: "Neighbors (unicast mode)", t: "rows", rows: "neighbors", wide: true, hint: "Empty: multicast." },
];
const DNS_FIELDS = [
  { section: "Upstream servers", note: "Default for gateways without servers." },
  { shared: true, k: "servers", l: "Servers", t: "rows", rows: "servers", wide: true, hint: "IP, IP:port, tls:// or https://." },
  { shared: true, k: "fallback_servers", l: "Fallback servers", t: "rows", rows: "fallback", wide: true, hint: "Used only while none above is up." },
  { shared: true, k: "bootstrap", l: "Bootstrap servers", t: "rows", rows: "bootstrap", wide: true, hint: "IP addresses only." },
  { shared: true, k: "queries", l: "Probe queries", t: "rows", rows: "queries", wide: true, hint: "A name and a record type." },
  { section: "Load Balancing", cols: 3, note: "For every gateway without its own." },
  { shared: true, k: "spread", l: "Spread queries over servers of similar speed (round-robin)", t: "bool" },
  { shared: true, k: "spread_band", l: "Spread band (% of fastest)", t: "int", def: 20, min: 1, max: 1000 },
  { shared: true, k: "down_percent", l: "Down at (% of tests failing)", t: "int", def: 100, min: 1, max: 100 },
  { shared: true, k: "fail_threshold", l: "Failures before down", t: "int", def: 2, min: 1 },
  { shared: true, k: "max_attempts", l: "Max servers tried", t: "int", def: 3, min: 1 },
  { shared: true, k: "latency_alpha", l: "Latency smoothing (0–1]", t: "float", range: "above 0 up to 1", def: 0.3 },
  { section: "Listeners", cols: 3, note: "0 turns one off." },
  { shared: true, k: "listen_port", l: "DNS port (UDP and TCP)", t: "int", def: 53, min: 1, max: 65535 },
  { shared: true, k: "dot_port", l: "DNS over TLS port", t: "int", def: 0, min: 0, max: 65535, hint: "0 = off." },
  { shared: true, k: "doh_port", l: "DNS over HTTPS port", t: "int", def: 0, min: 0, max: 65535, hint: "0 = off." },
  { shared: true, k: "tls_cert_file", l: "Certificate file (optional)", t: "text" },
  { shared: true, k: "tls_key_file", l: "Key file (optional)", t: "text" },
  { shared: true, k: "listen_local", l: "Local listeners", t: "bool" },
  { shared: true, k: "forward_updates", l: "Forward dynamic DNS updates to the zone's primary server", t: "bool" },
  { section: "Sort List" },
  { shared: true, k: "sortlist_on", l: "Sort list enabled", t: "bool" },
  { shared: true, k: "sortlist", l: "Sort list", t: "rows", rows: "sortlist", wide: true, hint: "Read from the top." },
  { shared: true, k: "familyfilter_on", l: "Family filter enabled", t: "bool" },
  { shared: true, k: "familyfilter", l: "Family filter", t: "rows", rows: "familyfilter", wide: true, hint: "Read from the top." },
  { section: "Fast Lane" },
  { shared: true, k: "fastlane", l: "Fast Lane enabled", t: "bool" },
  { shared: true, k: "fastlane_ttl", l: "Answer TTL (s)", t: "int", zeroDef: true, def: 30, min: 0, max: 3600 },
  { shared: true, k: "fastlane_exclude", l: "Never narrowed", t: "rows", rows: "fastlaneexclude", wide: true, hint: "= in front: that name only." },
  { section: "Policy-Based Resolution" },
  { shared: true, k: "policy_on", l: "Policy-Based Resolution enabled", t: "bool" },
  { shared: true, k: "policy_log", l: "Log policy matches", t: "bool" },
  { shared: true, k: "policy_block_ttl", l: "Blocked answer cache (s)", t: "int", zeroDef: true, def: 14400, min: 0, max: 604800 },
  { shared: true, k: "policy", l: "Policy rows", t: "policy", wide: true },
  { section: "Conditional Forwarding" },
  { shared: true, k: "forward_lists", l: "Zone lists", t: "zones", wide: true },
  { section: "Block Lists", hdr: "blockpause", note: "Tick the lists to block." },
  { shared: true, k: "block_lists", l: "Lists", t: "blocklists", wide: true },
  { shared: true, k: "block_action", l: "Blocked answer", t: "select", options: ["null", "nxdomain", "nodata", "refused"], hint: "null, nxdomain, nodata or refused." },
  { shared: true, k: "block_update_hours", l: "Update every (hours)", t: "int", zeroDef: true, def: 24, min: 0, max: 720 },
  { shared: true, k: "allow_domains", l: "Always allow", t: "rows", rows: "allowdomains", wide: true, hint: "One per row. Never blocked." },
  { section: "Client Rate Limiting", note: "Per node. This node is never limited." },
  { shared: true, k: "allowed_clients", l: "Allowed clients", t: "rows", rows: "allowedclients", wide: true, hint: "One per row. Empty: everyone." },
  { shared: true, k: "client_rate", l: "Queries per second", t: "int", min: 0, max: 10000000, hint: "0 = no limit." },
  { shared: true, k: "client_burst", l: "Burst (queries at once)", t: "int", min: 0, max: 100000000, hint: "0 = twice the rate, at least 10." },
  { shared: true, k: "client_action", l: "Over the limit", t: "select", options: ["drop", "truncate", "refused"] },
  { shared: true, k: "client_limits", l: "Per-client limits", t: "rows", rows: "limits", wide: true, hint: "Address or network, queries/s." },
  { shared: true, k: "domain_limits", l: "Per-domain limits", t: "rows", rows: "domainlimits", wide: true },
  { shared: true, k: "client_exempt", l: "Never limited", t: "rows", rows: "exempt", wide: true, hint: "Exempt from the rate limit." },
  { section: "Amplification Protection", cols: 3, note: "UDP only. Per node." },
  { shared: true, k: "any_action", l: "ANY queries", t: "select", options: ["hinfo", "truncate", "refused", "full"], hint: "hinfo = RFC 8482." },
  { shared: true, k: "max_udp_size", l: "Largest UDP answer (bytes)", t: "int", def: 1232, min: 512, max: 65535 },
  { shared: true, k: "client_byte_rate", l: "Bytes per second per network", t: "int", min: 0, max: 2000000000, hint: "IPv4 /24, IPv6 /56. 0 = off." },
  { shared: true, k: "client_byte_burst", l: "Byte burst", t: "int", min: 0, max: 2000000000, hint: "0 = twice the rate." },
  { shared: true, k: "udp_global_qps", l: "All clients: queries per second", t: "int", min: 0, max: 100000000, hint: "0 = no cap." },
  { shared: true, k: "udp_global_bytes", l: "All clients: bytes per second", t: "int", min: 0, max: 2000000000, hint: "0 = no cap." },
  { shared: true, k: "udp_global_action", l: "Over the global cap", t: "select", options: ["truncate", "drop"] },
  { section: "Client network (ECS)" },
  { shared: true, k: "ecs", l: "Pass the client's network to the servers", t: "bool" },
  { shared: true, k: "ecs_prefix4", l: "IPv4 prefix bits", t: "int", def: 24, min: 1, max: 32 },
  { shared: true, k: "ecs_prefix6", l: "IPv6 prefix bits", t: "int", def: 56, min: 1, max: 128 },
  { section: "Cache" },
  { shared: true, k: "cache", l: "Answer repeated queries from a cache", t: "bool" },
  { shared: true, k: "cache_entries", l: "Most answers kept", t: "int", def: 1000000, min: 100, max: 1000000000 },
  { shared: true, k: "cache_max_ttl", l: "Cache TTL (s)", t: "int", def: 3600, min: 1, max: 604800 },
  { shared: true, k: "failure_cache_seconds", l: "Failure cache (s)", t: "int", def: 60, min: 0, max: 300 },
  { shared: true, k: "cache_prefetch", l: "Refresh popular answers before they expire", t: "bool" },
  { shared: true, k: "cache_prefetch_percent", l: "TTL refresh percentage", t: "int", def: 10, min: 1, max: 50 },
  { shared: true, k: "cache_prefetch_hits", l: "Refresh after this many hits", t: "int", def: 2, min: 1, max: 1000 },
  { section: "Query hardening" },
  { shared: true, k: "randomize_case", l: "Randomize the case of names sent to the servers", t: "bool", hint: "0x20 case randomisation." },
  { section: "Timing" },
  { shared: true, k: "probe_interval_ms", l: "Probe interval (ms)", t: "int", def: 5000, min: 1 },
  { shared: true, k: "probe_timeout_ms", l: "Probe timeout (ms)", t: "int", def: 1000, min: 1 },
  { shared: true, k: "query_timeout_ms", l: "Forward timeout (ms)", t: "int", def: 1500, min: 1 },
  { section: "Client names", note: "Set from Top Clients ▸ Name…" },
  { shared: true, k: "register_key_name", l: "Registration key name", t: "text" },
  { shared: true, k: "register_key", l: "Registration key (base64)", t: "text" },
  { shared: true, k: "register_ttl", l: "Registered record TTL (s)", t: "int", zeroDef: true, def: 300, min: 0, max: 604800 },
];
// Configure ▸ Users ▸ SSO: a tab for the settings every provider shares (the console's address, who may sign in) and one for each provider
const SSO_TABS = [
  ["General", ["sso_base_url", "sso_users"]],
  ["Google", ["sso_google_client_id", "sso_google_client_secret"]],
  ["Microsoft", ["sso_entra_tenant", "sso_entra_client_id", "sso_entra_client_secret"]],
  ["OpenID Connect", ["sso_oidc_name", "sso_oidc_issuer", "sso_oidc_client_id", "sso_oidc_client_secret", "sso_oidc_skip_verify"]],
];
function ssoTabs(obj) {
  const sets = SSO_TABS.map(([, keys]) => fieldset(SSO_FIELDS.filter((f) => keys.includes(f.k)).map((f) => ({ ...f, brk: false })), obj));
  const panes = sets.map((fs) => h("div", { role: "tabpanel" }, fs.el));
  const buttons = SSO_TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab sub", onclick: () => show(i) }, name));
  function show(i, focus) {
    state.ssoTab = i;
    refreshHelp();
    panes.forEach((pn, j) => { pn.hidden = j !== i; });
    buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
    if (focus) buttons[i].focus();
  }
  const strip = h("div", { class: "dtabs sub", role: "tablist", "aria-label": "Single sign-on" }, buttons);
  strip.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    show((state.ssoTab + d + SSO_TABS.length) % SSO_TABS.length, true);
  });
  show(state.ssoTab >= 0 && state.ssoTab < SSO_TABS.length ? state.ssoTab : 0);
  return { el: h("div", {}, strip, ...panes), get: () => Object.assign({}, ...sets.map((fs) => fs.get())) };
}

// Configure ▸ Users ▸ LDAP: sign-in with a directory (Active Directory, Samba 4), and a Test button that says what happens
const LDAP_FIELDS = [
  { shared: true, k: "ldap_servers", l: "LDAP servers", t: "rows", rows: "ldapservers", wide: true },
  { shared: true, k: "ldap_skip_verify", l: "Do not check the server's certificate", t: "bool" },
  { shared: true, k: "ldap_bind_dn", l: "Bind account", t: "text" },
  { shared: true, k: "ldap_bind_password", l: "Bind password", t: "secret" },
  { shared: true, k: "ldap_base_dn", l: "Search base", t: "text" },
  { shared: true, k: "ldap_rw_group", l: "Full-access group", t: "text" },
  { shared: true, k: "ldap_ro_group", l: "Read-only group", t: "text" },
];
function ldapTab(obj) {
  const fs = fieldset(LDAP_FIELDS, obj);
  // two lines: bind account, bind password and search base; then the full-access and the read-only group
  fs.el.classList.add("ldap6");
  [...fs.el.querySelectorAll(":scope > label.f:not(.check)")].forEach((el, i) => el.classList.add(i < 3 ? "span2" : "span3"));
  const user = h("input", { type: "text", autocomplete: "off", spellcheck: "false", "aria-label": "User name to test", placeholder: "alice" });
  const pass = h("input", { type: "password", autocomplete: "new-password", "aria-label": "Password to test", placeholder: "optional" });
  const out = h("pre", { class: "ldap-out hidden", role: "status", "aria-live": "polite" });
  const btn = h("button", { type: "button", class: "btn" }, "Test");
  const run = async () => {
    btn.disabled = true;
    out.classList.remove("hidden");
    out.textContent = "Trying…";
    try {
      const d = (await api("POST", "/api/ldap/test", { username: user.value.trim(), password: pass.value }, true)).data;
      out.textContent = (d.ok ? "OK" + (d.read_only ? " (read-only access)" : "") : "Not accepted") + "\n" + d.steps.map((x) => "  " + x).join("\n");
    } catch (e) { out.textContent = "Could not test: " + (e.message || e); }
    btn.disabled = false;
  };
  btn.addEventListener("click", run);
  for (const i of [user, pass]) i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });
  const test = h("div", { class: "ldap-test" },
    h("h3", {}, "Test"),
    h("div", { class: "ldap-test-row" },
      h("label", { class: "f" }, "User name", user), h("label", { class: "f" }, "Password", pass), btn),
    out);
  test.addEventListener("change", (e) => e.stopPropagation());   // the test boxes are not settings
  return { el: h("div", {}, fs.el, test), get: fs.get };
}

const WEB_FIELDS = [
  { k: "listen", l: "Listen address", t: "port", def: "53853" },
  { shared: true, k: "group", l: "Login groups", t: "text" },
  { shared: true, k: "read_group", l: "Read-only groups", t: "text" },
  { k: "pam_service", l: "PAM service", t: "text" },
  { k: "session_idle_minutes", l: "Session idle timeout (min)", t: "int", def: 30, min: 1 },
  { shared: true, k: "max_failed_logins", l: "Failed logins before lockout", t: "int", max: 1000, def: 3, min: 1 },
  { shared: true, k: "failed_login_window_minutes", l: "…within this many minutes", t: "int", max: 10080, def: 1, min: 1 },
  { shared: true, k: "lockout_minutes", l: "Lockout lasts (minutes)", t: "int", max: 10080, def: 15, min: 1 },
  { shared: true, k: "min_password_length", l: "Minimum password length", t: "int", zeroDef: true, def: 8, min: 0, max: 128 },
  { shared: true, k: "gateway_gui_acl", l: "Allowed on gateway addresses", t: "rows", rows: "guiacl", wide: true },
];
const SSO_FIELDS = [
  { shared: true, k: "sso_base_url", brk: true, l: "Address of this console", t: "text" },
  { shared: true, k: "sso_google_client_id", brk: true, l: "Google client ID", t: "text" },
  { shared: true, k: "sso_google_client_secret", l: "Google client secret", t: "secret" },
  { shared: true, k: "sso_entra_tenant", brk: true, l: "Microsoft tenant ID", t: "text" },
  { shared: true, k: "sso_entra_client_id", l: "Microsoft client ID", t: "text" },
  { shared: true, k: "sso_entra_client_secret", l: "Microsoft client secret", t: "secret" },
  { shared: true, k: "sso_oidc_name", brk: true, l: "OpenID Connect button name", t: "text" },
  { shared: true, k: "sso_oidc_issuer", l: "OpenID Connect issuer", t: "text" },
  { shared: true, k: "sso_oidc_client_id", l: "OpenID Connect client ID", t: "text" },
  { shared: true, k: "sso_oidc_client_secret", l: "OpenID Connect client secret", t: "secret" },
  { shared: true, k: "sso_oidc_skip_verify", l: "Do not check the provider's certificate", t: "bool" },
  { shared: true, k: "sso_users", l: "Users", t: "rows", rows: "ssousers", wide: true },
];
const SNMP_FIELDS = [
  { k: "location", l: "Location", t: "text" },
  { shared: true, k: "snmp_contact", l: "Contact", t: "text" },
  { shared: true, k: "snmp_communities", l: "Community strings", t: "rows", rows: "community", wide: true },
  { shared: true, k: "snmp_acl", l: "Allowed sources", t: "rows", rows: "snmpacl", wide: true },
];
const PROM_FIELDS = [
  { shared: true, k: "metrics_acl", l: "Allowed sources", t: "rows", rows: "metricsacl", wide: true },
];
// Configure ▸ Settings ▸ General ▸ Neighbor discovery (lldp.go)
const LLDP_FIELDS = [
  { shared: true, k: "lldp", l: "Run LLDP on every node", t: "bool" },
];
const MCP_FIELDS = [
  { shared: true, k: "mcp_port", l: "Port", t: "int", min: 1, max: 65535, def: 443 },
  { shared: true, k: "mcp_acl", l: "Allowed sources", t: "rows", rows: "mcpacl", wide: true },
  { shared: true, k: "mcp_keys", l: "Keys", t: "mcpkeys", wide: true },
];
const CLUSTER_FIELDS = [
  { k: "listen", l: "Binding address", t: "port", def: "53854" },
  { k: "self", l: "Advertised address", t: "text" },
  { k: "sync_interval_sec", l: "Sync interval (s)", t: "int", def: 5, min: 1, max: 3600 },
];
// Configure ▸ Settings ▸ Logs: where this node sends its log (per node, never replicated)
const SYSLOG_FIELDS = [
  { k: "enabled", l: "Send the log to a syslog server", t: "bool", hint: "" },
  { k: "protocol", l: "Protocol", t: "select", options: ["tcp", "udp", "tls"] },
  { k: "server", l: "Server", t: "text" },
  { k: "facility", l: "Facility", t: "select", options: ["daemon", "user", "auth", "authpriv", "local0", "local1", "local2", "local3", "local4", "local5", "local6", "local7"] },
  { k: "format", l: "Message format", t: "select", options: ["rfc5424", "rfc3164"] },
  { k: "ca_file", l: "CA certificate file (tls)", t: "text" },
  { k: "tls_insecure", l: "Do not check the server's certificate (tls)", t: "bool" },
];
// Configure ▸ Settings ▸ DNS: this node puts its own addresses into DNS (per node, never replicated)
const DNSREG_FIELDS = [
  { k: "enabled", l: "Register this node's addresses in DNS", t: "bool" },
  { k: "key", l: "TSIG key", t: "secret", hint: "NAME:SECRET[:ALG], or a key file path." },
  { k: "domain", l: "Domain", t: "text", hint: "Empty: the resolver's search domain." },
  { k: "server", l: "Server", t: "text", hint: "Empty: the zone's primary (from the SOA)." },
  { k: "interval_sec", l: "Check every (s)", t: "int", min: 30, max: 86400, def: 300 },
  { k: "ttl", l: "TTL (s)", t: "int", min: 1, max: 604800, def: 900 },
  { k: "skip_interfaces", l: "Leave out interfaces", t: "text", hint: "Names or patterns, e.g. docker*, veth*" },
];
const LOG_FIELDS = [{ k: "log_level", l: "Log level", t: "select", options: ["debug", "info", "warning", "error"] }];
const GENERAL_FIELDS = [
  { k: "self_check", l: "Pause this node when its own DNS stops answering", t: "bool", hint: "Asks its own listeners now and then." },
];

// Policy-Based Resolution: a table of rows (source client, source name, destination servers, destination name) edited
// like a spreadsheet.  The rows live in a list and the table shows one page of it, optionally narrowed by a filter, so
// thousands of rows stay quick.  The rows are read from the top and the first match wins, so their order is kept and
// numbered.  Right-click a row for Edit, Copy, Paste, Add, Move and Delete; drag the handle to reorder on a page.
let policyClip = null;
const POLICY_LOCAL = /^(A|AAAA|CNAME|TXT|TTL)\s/i;
function policyTable(rows) {
  const NAMES = ["Source client", "Source name", "Destination servers", "Destination name"];
  // a local answer is shown in the destination name column, wherever it was written
  const data = rows.map((r) => {
    const sv = r.servers || [];
    return sv.length === 1 && POLICY_LOCAL.test(sv[0]) ? { v: [r.client, r.name, "", sv[0]] } : { v: [r.client, r.name, sv.join(", "), r.dest || ""] };
  });
  let page = 0, size = 50, dragging = null;

  const tbody = h("tbody", {});
  const tbl = h("table", { class: "policy" },
    h("thead", {}, h("tr", {}, h("th", { "aria-label": "Row number and order" }, "#"), ...NAMES.map((n) => h("th", {}, n)))), tbody);
  const empty = h("div", { class: "policy-empty" }, "");
  const wrap = h("div", { class: "policy-wrap" }, tbl, empty);

  const filter = h("input", { type: "text", class: "policy-filter", placeholder: "Filter or test rows", title: "Type text to keep the rows with it in any cell. test:NAME keeps the rows that match that name (any client); test:NAME 10.1.1.1 only those that also match that client. The first of them answers the query.", "aria-label": "Filter policy rows", autocomplete: "off", spellcheck: "false" });
  const count = h("span", { class: "policy-count muted" }, "");
  const sizeSel = h("select", { "aria-label": "Rows per page" }, [25, 50, 100, 250, 500].map((n) => h("option", { value: String(n) }, n + " per page")));
  sizeSel.value = String(size);
  const mkBtn = (label, title) => h("button", { type: "button", class: "btn small", title, "aria-label": title }, label);
  const first = mkBtn("«", "First page"), prev = mkBtn("‹", "Previous page"), next = mkBtn("›", "Next page"), last = mkBtn("»", "Last page");
  const pageIn = h("input", { type: "number", min: "1", class: "policy-page", "aria-label": "Page number" });
  const pages = h("span", { class: "muted" }, "");
  const pager = h("span", { class: "policy-pager" }, first, prev, pageIn, pages, next, last);
  const bar = h("div", { class: "policy-bar" }, filter, count, h("span", { class: "grow" }), pager, sizeSel);
  const box = h("div", { class: "policy-box" }, bar, wrap);
  // the filter and paging controls are not settings: they must not trigger a save
  bar.addEventListener("change", (e) => e.stopPropagation());

  const changed = () => tbl.dispatchEvent(new Event("change", { bubbles: true }));
  // test:NAME [CLIENT] keeps the rows a query for NAME (from CLIENT, when given) would match, the way the daemon reads them
  const wild = (p, s) => {   // "*" any run of characters, "?" any one character
    let pi = 0, si = 0, star = -1, mark = 0;
    while (si < s.length) {
      if (pi < p.length && p[pi] === "*") { star = pi; mark = si; pi++; }
      else if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) { pi++; si++; }
      else if (star >= 0) { mark++; si = mark; pi = star + 1; }
      else return false;
    }
    while (pi < p.length && p[pi] === "*") pi++;
    return pi === p.length;
  };
  const nameMatches = (cell, name) => {
    let c = cell.trim().toLowerCase().replace(/\.$/, "");
    if (c === "" || c === "*") return true;
    if (!/[*?]/.test(c.startsWith("*.") ? c.slice(2) : c)) {
      if (c.startsWith("*.")) { const r = c.slice(2); return name === r || name.endsWith("." + r); }
      return name === c;
    }
    const any = c.startsWith("*.");
    let pat = (any ? c.slice(2) : c).split(".");
    if (any) pat = ["**", ...pat];
    const ls = name.split(".");
    const ok = Array.from({ length: pat.length + 1 }, () => new Array(ls.length + 1).fill(false));
    ok[0][0] = true;
    for (let i = 1; i <= pat.length; i++) {
      for (let j = 0; j <= ls.length; j++) {
        if (pat[i - 1] === "**") ok[i][j] = ok[i - 1][j] || (j > 0 && ok[i][j - 1]);
        else if (j > 0) ok[i][j] = ok[i - 1][j - 1] && wild(pat[i - 1], ls[j - 1]);
      }
    }
    return ok[pat.length][ls.length];
  };
  const parseIP = (str) => {   // { bits, n } or null
    str = str.trim();
    if (/^\d+\.\d+\.\d+\.\d+$/.test(str)) {
      const p = str.split(".").map(Number);
      return p.some((x) => x > 255) ? null : { bits: 32, n: p.reduce((a, x) => a * 256n + BigInt(x), 0n) };
    }
    if (!str.includes(":")) return null;
    const halves = str.split("::");
    if (halves.length > 2) return null;
    const g = (x) => (x ? x.split(":") : []);
    const a = g(halves[0]), c = halves.length === 2 ? g(halves[1]) : [];
    if (halves.length === 1 && a.length !== 8) return null;
    const fill = 8 - a.length - c.length;
    if (fill < 0) return null;
    let n = 0n;
    for (const hx of [...a, ...(halves.length === 2 ? Array(fill).fill("0") : []), ...c]) {
      if (!/^[0-9a-f]{1,4}$/i.test(hx)) return null;
      n = (n << 16n) | BigInt(parseInt(hx, 16));
    }
    return { bits: 128, n };
  };
  const inNet = (entry, ip) => {
    const [a, len] = entry.split("/");
    const net = parseIP(a);
    if (!net || net.bits !== ip.bits) return false;
    const l = len === undefined ? net.bits : Number(len);
    if (!(l >= 0 && l <= net.bits)) return false;
    const sh = BigInt(net.bits - l);
    return (ip.n >> sh) === (net.n >> sh);
  };
  const clientMatches = (cell, ip) => {
    const es = cell.split(",").map((x) => x.trim()).filter(Boolean);
    const pos = es.filter((x) => !x.startsWith("!")), neg = es.filter((x) => x.startsWith("!")).map((x) => x.slice(1).trim());
    if (neg.some((x) => inNet(x, ip))) return false;
    if (!pos.length || pos.some((x) => x === "*" || x.toLowerCase() === "any")) return true;
    return pos.some((x) => inNet(x, ip));
  };
  let testing = null;   // while the filter is a test: the name (and client) asked about
  const visible = () => {
    const raw = filter.value.trim();
    const tm = /^test:\s*(\S+)(?:\s+(\S+))?$/i.exec(raw);
    testing = null;
    if (tm) {
      const name = tm[1].toLowerCase().replace(/\.$/, ""), cl = tm[2] ? parseIP(tm[2]) : null;
      testing = { name, client: tm[2] || "", bad: !!tm[2] && !cl };
      if (testing.bad) return [];
      return data.filter((r) => nameMatches(r.v[1] || "", name) && (!cl || clientMatches(r.v[0] || "", cl)));
    }
    const flt = parseFilter(raw);
    return flt.empty ? data : data.filter((r) => flt.match((w) => r.v.some((x) => x.toLowerCase().includes(w))));
  };
  const mark = (tr, row) => { tr.classList.toggle("incomplete", !row.v[2].trim() && !row.v[3].trim()); };
  const copyText = (vals) => vals.join("\t");
  const parseText = (txt) => txt.split(/\r?\n/).map((l) => l.split("\t").map((x) => x.trim())).filter((c) => c.length > 1 && c.some(Boolean))
    .map((c) => [c[0] || "*", c[1] || "*", c[2] || "", c[3] || ""]);
  const clearMarks = () => tbody.querySelectorAll(".drop-above, .drop-below").forEach((x) => x.classList.remove("drop-above", "drop-below"));
  const trOf = (row) => [...tbody.children].find((t) => t._row === row);

  // show the page; with `follow`, the page that holds that row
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
    if (testing && vis.length) count.textContent += ` · row ${data.indexOf(vis[0]) + 1} answers ${testing.name}`;
    empty.textContent = testing && testing.bad ? `“${testing.client}” is not an address.` : testing ? "" : data.length ? "No rows match the filter." : "No rows. Right-click here ▸ Add row.";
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
    for (let i = 0; i < 4; i++) {
      const inp = h("input", { type: "text", autocomplete: "off", spellcheck: "false", "aria-label": NAMES[i] });
      inp.value = row.v[i] || "";
      inp.addEventListener("input", () => { row.v[i] = inp.value; mark(tr, row); });
      tr.append(h("td", {}, inp));
    }
    grip.addEventListener("dragstart", (e) => {
      dragging = row;
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", "policy-row"); e.dataTransfer.setDragImage(tr, 0, 0); } catch (x) { /* a browser without drag images */ }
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
    tr.addEventListener("contextmenu", (e) => rowMenu(menuFor(row))(e)); // the items depend on where the row is now
    mark(tr, row);
    return tr;
  }
  // add a row after `after` (the end when none); the filter is cleared so the new row shows
  function insert(vals, after) {
    const row = { v: [vals[0] || "", vals[1] || "", vals[2] || "", vals[3] || ""] };
    data.splice(after ? data.indexOf(after) + 1 : data.length, 0, row);
    filter.value = "";
    render(row);
    return row;
  }
  const focusRow = (row) => { const t = trOf(row); if (t) t.querySelector("input").focus(); };
  async function paste(after) {
    let list = [];
    try { list = parseText(await navigator.clipboard.readText()); } catch (e) { /* no permission: the last copied row is used */ }
    if (!list.length && policyClip) list = [policyClip];
    if (!list.length) return;
    let at = after;
    for (const v of list) at = insert(v, at);
    changed();
  }
  function menuFor(row) {
    const vis = visible(), i = vis.indexOf(row), di = data.indexOf(row);
    return [
      ["Edit", () => focusRow(row)],
      ["Copy", () => { policyClip = row.v.map((x) => x.trim()); try { navigator.clipboard.writeText(copyText(policyClip)); } catch (e) { /* the row stays in the page's own clipboard */ } }],
      ["Paste", () => paste(row)],
      ["Add", () => focusRow(insert(["*", "*", "", ""], row))],
      ...(i > 0 ? [["Move up", () => moveTo(row, vis[i - 1], false)]] : []),
      ...(i >= 0 && i < vis.length - 1 ? [["Move down", () => moveTo(row, vis[i + 1], true)]] : []),
      ...(di > 0 ? [["Move to top", () => moveTo(row, data[0], false)]] : []),
      ...(di < data.length - 1 ? [["Move to bottom", () => moveTo(row, data[data.length - 1], true)]] : []),
      ["Delete", () => { data.splice(data.indexOf(row), 1); render(); changed(); }, "danger"],
    ];
  }
  wrap.addEventListener("contextmenu", rowMenu([
    ["Add", () => focusRow(insert(["*", "*", "", ""], null))],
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
    // a row with neither servers nor a destination name is not sent (it is marked until it has one); a blank client or source name is "*"
    get: () => data.map((r) => r.v.map((x) => x.trim())).filter((c) => c[2] || c[3])
      .map((c) => ({ client: c[0] || "*", name: c[1] || "*", servers: POLICY_LOCAL.test(c[2]) ? [c[2]] : c[2].split(/[\s,]+/).filter(Boolean), ...(c[3] && c[3] !== "*" ? { dest: c[3] } : {}) })),
  };
}

// Configure ▸ DNS ▸ Resolution ▸ Block Lists: the lists on offer, grouped, each with a tick; your own lists (a name and an
// address) below them.  The tick state is what is saved (block_lists: [{id}] and [{name, url}]); the numbers beside each list
// are this node's own (it downloads its own copy), read from /api/blocklists.
// what /api/blocktest says, in a sentence (the saved settings and the lists downloaded on this node; policy rows are not looked at)
function blockVerdictText(t) {
  if (t.allowed) return t.list ? t.name + " is on the Always allow list, so " + t.title + " does not block it." : t.name + " is on the Always allow list; no block list has it.";
  return t.list ? t.name + " is blocked by " + t.title + " (answer: " + t.action + ")." : t.name + " is on no block list.";
}
// The button in the Block Lists header: Pause stops every list blocking on every node for an hour and empties the answer caches;
// while paused it reads Resume (the time blocking comes back is its tooltip).  The state is read from /api/blocklists.
function blockPauseButton() {
  let until = 0, busy = false, err = "", timer = 0;
  const btn = h("button", { type: "button", class: "btn hdr" }, "Pause");
  const paint = () => {
    btn.disabled = busy;
    btn.textContent = until ? "Resume" : "Pause";
    btn.title = err || (until ? "Paused until " + new Date(until * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
  };
  const arm = () => {
    clearTimeout(timer);
    if (until) timer = setTimeout(load, Math.max(1000, until * 1000 - Date.now() + 1500));
  };
  async function load() {
    if (!btn.isConnected && timer) return;
    try { until = Number(((await api("GET", "/api/blocklists")).data || {}).paused_until || 0); } catch (e) { /* the editor below shows read errors */ }
    if (until * 1000 <= Date.now()) until = 0;
    paint(); arm();
  }
  btn.addEventListener("click", async () => {
    busy = true; err = ""; paint();
    try {
      const r = (await api("POST", "/api/blocklists/pause", until ? { paused: false } : { paused: true, seconds: 3600 })).data || {};
      until = r.paused ? Number(r.paused_until || 0) : 0;
    } catch (e) { err = e.message; }
    busy = false; paint(); arm();
  });
  paint();
  load();
  return btn;
}
function blockListsEditor(refs) {
  const sel = new Set(), urls = {}, customs = [];
  for (const r of refs || []) {
    if (r.id) { sel.add(r.id); if (r.url) urls[r.id] = r.url; } else customs.push({ name: r.name || "", url: r.url || "" });
  }
  let report = null, failed = "";
  const cells = new Map();   // list id (or custom address) -> the cell that shows its state
  const root = h("div", { class: "blocklists" });
  const msg = h("p", { class: "hint" }, "Reading the lists on offer…");
  const num = (n) => Number(n || 0).toLocaleString();
  const stateOf = (l, k) => {
    if (!l) return h("span", { class: "muted" }, sel.has(k) || k.includes("://") ? "not saved yet" : "");
    const bits = [];
    if (l.error) bits.push(h("span", { class: "bl-err" }, (l.entries ? "last download failed, the older copy is in use: " : "download failed: ") + l.error));
    else if (l.updated) bits.push(h("span", { class: "muted" }, "updated " + new Date(l.updated * 1000).toLocaleString()));
    else bits.push(h("span", { class: "muted" }, "waiting for the first download"));
    if (l.entries) bits.push(h("span", { class: "muted" }, " · " + num(l.entries) + " domains"));
    if (l.blocked) bits.push(h("span", { class: "muted" }, " · " + num(l.blocked) + " blocked here"));
    return h("span", {}, ...bits);
  };
  const paint = () => {
    for (const [k, td] of cells) {
      const l = report && report.lists.find((x) => (x.custom ? x.url === k : x.id === k));
      td.replaceChildren(stateOf(l, k));
    }
    if (report) msg.textContent = report.error ? report.error : (report.domains ? num(report.domains) + " different domains are blocked on this node." : "No list is downloaded on this node yet.");
  };
  const risk = { low: "", moderate: "may break some sites", high: "breaks sites" };
  function build() {
    cells.clear();
    const parts = [];
    if (!report) { root.replaceChildren(msg); return; }
    let group = null, box = null;
    for (const c of report.catalog) {
      if (c.group !== group) { group = c.group; box = h("div", { class: "bl-group" }, h("h4", {}, group)); parts.push(box); }
      const cb = h("input", { type: "checkbox", checked: sel.has(c.id), "aria-label": c.name });
      cb.addEventListener("change", () => { if (cb.checked) sel.add(c.id); else sel.delete(c.id); });
      const st = h("div", { class: "bl-state" });
      cells.set(c.id, st);
      box.append(h("label", { class: "bl-row" }, cb,
        h("div", {}, h("b", {}, c.name), c.risk && risk[c.risk] ? h("span", { class: "pill warn" }, risk[c.risk]) : null,
          h("div", { class: "hint" }, c.desc + (c.entries ? " About " + num(c.entries) + " domains." : "")), st)));
    }
    const cbox = h("div", { class: "bl-group" }, h("h4", {}, "Your own lists"));
    const addRow = (c) => {
      const name = h("input", { type: "text", placeholder: "Name", "aria-label": "List name", autocomplete: "off", spellcheck: "false", value: c.name });
      const url = h("input", { type: "text", placeholder: "https://example.com/list.txt (hosts file, domain list or ad-block rules)", "aria-label": "List address", autocomplete: "off", spellcheck: "false", value: c.url });
      name.addEventListener("input", () => { c.name = name.value; });
      url.addEventListener("input", () => { c.url = url.value; });
      const del = h("button", { type: "button", class: "btn small", title: "Remove this list", "aria-label": "Remove this list" }, "✕");
      const st = h("div", { class: "bl-state" });
      if (c.url) cells.set(c.url.trim(), st);
      const row = h("div", { class: "bl-custom" }, name, url, del, st);
      del.addEventListener("click", () => { customs.splice(customs.indexOf(c), 1); row.remove(); row.dispatchEvent(new Event("change", { bubbles: true })); });
      cbox.insertBefore(row, add);
    };
    const add = h("button", { type: "button", class: "btn small" }, "Add a list");
    cbox.append(add);
    add.addEventListener("click", () => { const c = { name: "", url: "" }; customs.push(c); addRow(c); });
    customs.forEach(addRow);
    const upd = h("button", { type: "button", class: "btn small", title: "Download every list now instead of waiting for the next update" }, "Update now");
    upd.addEventListener("click", async () => {
      upd.disabled = true;
      try { await api("POST", "/api/blocklists/update", { name: "" }); msg.textContent = "Downloading…"; } catch (e) { msg.textContent = e.message; }
      for (const ms of [3000, 10000, 30000]) setTimeout(load, ms);
      setTimeout(() => { upd.disabled = false; }, 3000);
    });
    const probe = h("input", { type: "text", class: "bl-probe", placeholder: "Check a name, e.g. ads.example.com", "aria-label": "Check a name against the block lists", autocomplete: "off", spellcheck: "false" });
    const verdict = h("span", { class: "hint" }, "");
    probe.addEventListener("change", (e) => e.stopPropagation());   // not a setting
    probe.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const n = probe.value.trim();
      if (!n) { verdict.textContent = ""; return; }
      try { verdict.textContent = blockVerdictText((await api("GET", "/api/blocktest?name=" + encodeURIComponent(n))).data); } catch (er) { verdict.textContent = er.message; }
    });
    root.replaceChildren(h("div", { class: "bl-bar" }, upd, msg), h("div", { class: "bl-bar" }, probe, verdict), ...parts, cbox);
    paint();
  }
  async function load() {
    try { report = (await api("GET", "/api/blocklists")).data; failed = ""; } catch (e) { failed = e.message; }
    if (!root.isConnected && cells.size) return;
    if (!report) { msg.textContent = "The lists on offer could not be read: " + failed; return; }
    if (!cells.size) build(); else paint();
  }
  root.replaceChildren(msg);
  load();
  return {
    el: root,
    get: () => {
      const out = [];
      // lists on offer in the order they are shown, then your own; when the catalog could not be read the saved ones stay as they were
      const ids = report ? report.catalog.map((c) => c.id) : [...sel];
      for (const id of ids) if (sel.has(id)) out.push(urls[id] ? { id, url: urls[id] } : { id });
      for (const c of customs) if (c.name.trim() || c.url.trim()) out.push({ name: c.name.trim(), url: c.url.trim() });
      return out;
    },
  };
}

// Configure ▸ DNS ▸ Resolution ▸ Conditional Forwarding: the zone lists as a table, one zone to a row (List, Zone).
// The rows with the same list name are that list; it is stored as one "name: zone, zone" line per list (forward_lists),
// in the order the lists first appear and the zones in row order (the first zone of a list is the one an Internal server is
// probed with when it has no probe domain of its own).
let zoneClip = null;
function zoneTable(lines) {
  const NAMES = ["List", "Zone"];
  const data = [];
  for (const line of lines || []) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const name = line.slice(0, i).trim(), zs = line.slice(i + 1).split(/[\s,;]+/).filter(Boolean);
    if (!zs.length) data.push({ v: [name, ""] });   // a list with no zone yet keeps its row
    for (const z of zs) data.push({ v: [name, z] });
  }
  let page = 0, size = 50, dragging = null;

  const tbody = h("tbody", {});
  const tbl = h("table", { class: "policy zones" },
    h("thead", {}, h("tr", {}, h("th", { "aria-label": "Row number and order" }, "#"), ...NAMES.map((n) => h("th", {}, n)))), tbody);
  const empty = h("div", { class: "policy-empty" }, "");
  const wrap = h("div", { class: "policy-wrap" }, tbl, empty);

  const filter = h("input", { type: "text", class: "policy-filter", placeholder: "Filter or test rows", title: "Type text to keep the rows with it in any cell. test:NAME keeps the zone that name falls in (the most specific one it is in) and says where it goes.", "aria-label": "Filter zone rows", autocomplete: "off", spellcheck: "false" });
  const count = h("span", { class: "policy-count muted" }, "");
  const sizeSel = h("select", { "aria-label": "Rows per page" }, [25, 50, 100, 250, 500].map((n) => h("option", { value: String(n) }, n + " per page")));
  sizeSel.value = String(size);
  const mkBtn = (label, title) => h("button", { type: "button", class: "btn small", title, "aria-label": title }, label);
  const first = mkBtn("«", "First page"), prev = mkBtn("‹", "Previous page"), next = mkBtn("›", "Next page"), last = mkBtn("»", "Last page");
  const pageIn = h("input", { type: "number", min: "1", class: "policy-page", "aria-label": "Page number" });
  const pages = h("span", { class: "muted" }, "");
  const pager = h("span", { class: "policy-pager" }, first, prev, pageIn, pages, next, last);
  const bar = h("div", { class: "policy-bar" }, filter, count, h("span", { class: "grow" }), pager, sizeSel);
  const box = h("div", { class: "policy-box" }, bar, wrap);
  bar.addEventListener("change", (e) => e.stopPropagation());   // the filter and paging controls are not settings

  const changed = () => tbl.dispatchEvent(new Event("change", { bubbles: true }));
  const zoneOf = (cell) => cell.trim().toLowerCase().replace(/^\*\./, "").replace(/\.$/, "");
  const inZone = (zone, name) => zone !== "" && (name === zone || name.endsWith("." + zone));
  let testing = null;   // while the filter is a test: the name asked about, and the row that decides it
  const visible = () => {
    const raw = filter.value.trim();
    const tm = /^test:\s*(\S+)$/i.exec(raw);
    testing = null;
    if (tm) {
      const name = tm[1].toLowerCase().replace(/\.$/, "");
      const covers = data.filter((r) => inZone(zoneOf(r.v[1]), name));
      const win = covers.reduce((b, r) => (!b || zoneOf(r.v[1]).length > zoneOf(b.v[1]).length ? r : b), null);
      // only the zone that decides is kept (every row of it: the same zone may be in several lists), not the wider zones above it
      const rows = win ? covers.filter((r) => zoneOf(r.v[1]) === zoneOf(win.v[1])) : [];
      testing = { name, win, lists: [...new Set(rows.map((r) => r.v[0].trim().toLowerCase() || "?"))] };
      return rows;
    }
    const flt = parseFilter(raw);
    return flt.empty ? data : data.filter((r) => flt.match((w) => r.v.some((x) => x.toLowerCase().includes(w))));
  };
  const mark = (tr, row) => { tr.classList.toggle("incomplete", !row.v[0].trim() && !!row.v[1].trim()); };
  const copyText = (vals) => vals.join("\t");
  // pasted rows: "list <tab> zone", or just a zone (it goes in the list of the row pasted below)
  const parseText = (txt, dflt) => txt.split(/\r?\n/).map((l) => l.split("\t").map((x) => x.trim())).filter((c) => c.some(Boolean))
    .map((c) => (c.length > 1 ? [c[0], c[1]] : [dflt, c[0]]));
  const clearMarks = () => tbody.querySelectorAll(".drop-above, .drop-below").forEach((x) => x.classList.remove("drop-above", "drop-below"));
  const trOf = (row) => [...tbody.children].find((t) => t._row === row);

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
    if (testing && testing.win) count.textContent += ` · ${testing.name} goes to the servers of ${zoneOf(testing.win.v[1])} (list ${testing.lists.join(", ")}), the most specific zone it is in`;
    empty.textContent = testing ? (vis.length ? "" : `${testing.name} is in none of these zones, so it goes to the general servers.`) : data.length ? "No rows match the filter." : "No rows. Right-click here ▸ Add row.";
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
    for (let i = 0; i < 2; i++) {
      const inp = h("input", { type: "text", autocomplete: "off", spellcheck: "false", "aria-label": NAMES[i], placeholder: i ? "corp.example" : "corp" });
      inp.value = row.v[i] || "";
      inp.addEventListener("input", () => { row.v[i] = inp.value; mark(tr, row); });
      tr.append(h("td", {}, inp));
    }
    grip.addEventListener("dragstart", (e) => {
      dragging = row;
      e.dataTransfer.effectAllowed = "move";
      try { e.dataTransfer.setData("text/plain", "zone-row"); e.dataTransfer.setDragImage(tr, 0, 0); } catch (x) { /* a browser without drag images */ }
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
    mark(tr, row);
    return tr;
  }
  // add a row after `after` (the end when none); the filter is cleared so the new row shows
  function insert(vals, after) {
    const row = { v: [vals[0] || "", vals[1] || ""] };
    data.splice(after ? data.indexOf(after) + 1 : data.length, 0, row);
    filter.value = "";
    render(row);
    return row;
  }
  const focusRow = (row, col) => { const t = trOf(row); if (t) t.querySelectorAll("input")[col || 0].focus(); };
  const listOf = (row) => (row ? row.v[0] : (data.length ? data[data.length - 1].v[0] : ""));
  async function paste(after) {
    let list = [];
    try { list = parseText(await navigator.clipboard.readText(), listOf(after)); } catch (e) { /* no permission: the last copied row is used */ }
    if (!list.length && zoneClip) list = [zoneClip];
    if (!list.length) return;
    let at = after;
    for (const v of list) at = insert(v, at);
    changed();
  }
  function menuFor(row) {
    const vis = visible(), i = vis.indexOf(row), di = data.indexOf(row);
    return [
      ["Edit", () => focusRow(row, 1)],
      ["Copy", () => { zoneClip = row.v.map((x) => x.trim()); try { navigator.clipboard.writeText(copyText(zoneClip)); } catch (e) { /* the row stays in the page's own clipboard */ } }],
      ["Paste", () => paste(row)],
      ["Add", () => focusRow(insert([row.v[0], ""], row), 1)],
      ...(i > 0 ? [["Move up", () => moveTo(row, vis[i - 1], false)]] : []),
      ...(i >= 0 && i < vis.length - 1 ? [["Move down", () => moveTo(row, vis[i + 1], true)]] : []),
      ...(di > 0 ? [["Move to top", () => moveTo(row, data[0], false)]] : []),
      ...(di < data.length - 1 ? [["Move to bottom", () => moveTo(row, data[data.length - 1], true)]] : []),
      ["Delete", () => { data.splice(data.indexOf(row), 1); render(); changed(); }, "danger"],
    ];
  }
  wrap.addEventListener("contextmenu", rowMenu([
    ["Add", () => focusRow(insert([listOf(null), ""], null), listOf(null) ? 1 : 0)],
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
    // the rows with the same list name are one list, "name: zone, zone"; a row with no list name is not saved (it is marked)
    get: () => {
      const order = [], by = new Map();
      for (const r of data) {
        const n = r.v[0].trim().toLowerCase();
        if (!n) continue;
        if (!by.has(n)) { by.set(n, []); order.push(n); }
        const z = r.v[1].trim();
        if (z) by.get(n).push(z);
      }
      return order.map((n) => n + ": " + by.get(n).join(", "));
    },
  };
}

// Build inputs for one object; returns {el, get()} where get() reads values back with types.
// With asCards, every {section} spec starts a card of its own (title in the header, optional note above the fields).
// the gateway keys everybody knows, and the shortest key not called short (keep in step with gkey.go)
const WELL_KNOWN_KEYS = ["", "dnsdir", "dgw", "ddgw", "change-me", "changeme", "secret", "password", "key", "test", "default"];
const isWeakKey = (k) => k.length < 12 || WELL_KNOWN_KEYS.includes(k.trim().toLowerCase());

// A small eye (struck through while the value is shown), drawn with DOM calls: no innerHTML.
function eyeIcon(struck) {
  const NS = "http://www.w3.org/2000/svg";
  const el = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = el("svg", { viewBox: "0 0 24 24", width: "14", height: "14", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" });
  svg.append(el("path", { d: "M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z" }), el("circle", { cx: "12", cy: "12", r: "3" }));
  if (struck) svg.append(el("path", { d: "M3 3l18 18" }));
  return svg;
}
// a password box with an eye beside it: click to read the value, click again to hide it
function revealBox(inp) {
  const b = document.createElement("button");
  b.type = "button"; b.className = "reveal"; b.title = "Show";
  b.append(eyeIcon(false));
  b.setAttribute("aria-pressed", "false");
  b.setAttribute("aria-label", "Show " + (inp.getAttribute("aria-label") || "value"));
  b.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation();
    const on = inp.type === "password";
    inp.type = on ? "text" : "password";
    b.title = on ? "Hide" : "Show";
    b.replaceChildren(eyeIcon(on));
    b.setAttribute("aria-pressed", String(on));
  });
  const wrap = document.createElement("span");
  wrap.className = "reveal-wrap";
  wrap.append(inp, b);
  return wrap;
}
const MCP_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
function randomKey() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return "dnsdir_" + btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function dialog(title, body) {
  const d = h("dialog", { class: "cv-dialog", "aria-label": title });
  const close = () => { try { d.close(); } catch (_) { /* closed */ } d.remove(); };
  d.addEventListener("close", () => d.remove());
  d.append(h("h2", {}, title), ...body(close));
  root.append(d);
  d.showModal();
  return d;
}
// The MCP keys (Configure ▸ Monitoring ▸ MCP): a name, ro or rw, and the key (kept, so Show can display it again; an old key has
// only its hash).  Add key makes a random key here, shows it, and sends it with the next save.  A change is a "change" event,
// so the page saves it like any other field.
function mcpKeysEditor(list) {
  const keys = (list || []).map((k) => ({ ...k }));
  const el = h("div", { class: "mcpkeys" });
  const changed = () => { draw(); el.dispatchEvent(new Event("change", { bubbles: true })); };
  const NAME_RE = MCP_NAME_RE;
  const day = (t) => (t ? new Date(t * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : "");
  const shown = (k) => !!k.key && k.key !== "(hidden)";   // a key made before keys were kept has a hash only; a read-only account is not given it
  // a new key under the same name and access: whatever used the old one is refused from the next save
  function replaceKey(k) {
    if (!confirm("Replace the key " + k.name + "?\n\nWhatever uses the old key can no longer connect to /mcp.")) return;
    const key = randomKey();
    k.key = key; delete k.hash; k.created = Math.floor(Date.now() / 1000);
    changed();
  }
  // the same look as the address list above (rowTable): a numbered table, edited in place, right-click for the rest
  function draw() {
    const tbody = h("tbody", {}, keys.map((k, i) => {
      const name = h("input", { type: "text", autocomplete: "off", spellcheck: "false", maxlength: "40", "aria-label": "Name", value: k.name,
        title: "Who or what holds the key; renaming it does not change the key" });
      name.addEventListener("change", (ev) => {
        const n = name.value.trim();
        if (!NAME_RE.test(n) || keys.some((x) => x !== k && x.name.toLowerCase() === n.toLowerCase())) { ev.stopPropagation(); name.value = k.name; return; }   // not saved: the old name comes back
        k.name = n;
      });
      const acc = h("select", { "aria-label": "Access of " + k.name }, ["ro", "rw"].map((a) => h("option", { value: a }, a)));
      acc.value = k.access || "ro";
      acc.addEventListener("change", () => { k.access = acc.value; });
      // the key in a password box like every other secret with an eye beside it; an old key has none to show
      const keyIn = h("input", { type: shown(k) ? "password" : "text", readonly: true, autocomplete: "off", spellcheck: "false", "aria-label": "Key of " + k.name, class: "mono",
        value: shown(k) ? k.key : k.key || "", placeholder: "not kept: Replace key" });
      const tr = h("tr", {},
        h("td", { class: "grip" }, h("span", { class: "rownum" }, String(i + 1))),
        h("td", {}, name),
        h("td", {}, acc),
        h("td", { class: "ctext" }, day(k.created)),
        h("td", {}, shown(k) ? revealBox(keyIn) : keyIn));
      tr.addEventListener("contextmenu", rowMenu([
        ["Add key", addKey],
        ["Copy key", () => { try { navigator.clipboard.writeText(k.key); } catch (_) { /* nothing to copy to */ } }, "", null, shown(k) ? "" : "No key is kept for this row: Replace key"],
        ["Replace key", () => replaceKey(k)],
        ["Delete", () => { if (confirm("Delete the key " + k.name + "?\n\nWhatever uses it can no longer connect to /mcp.")) { keys.splice(keys.indexOf(k), 1); changed(); } }, "danger"],
      ]));
      return tr;
    }));
    const tbl = h("table", { class: "policy zones rows mcpkeytab" },
      h("thead", {}, h("tr", {}, h("th", { "aria-label": "Row number" }, "#"), h("th", {}, "Name"), h("th", {}, "Access"), h("th", {}, "Added"), h("th", {}, "Key"))), tbody);
    const empty = h("div", { class: "policy-empty" }, "No keys: only the sources above may use /mcp. Right-click here ▸ Add key.");
    empty.hidden = keys.length > 0;
    const wrap = h("div", { class: "policy-wrap" }, tbl, empty);
    wrap.addEventListener("contextmenu", (e) => { if (!e.target.closest("tbody tr")) rowMenu([["Add key", addKey]])(e); });
    clear(el).append(h("div", { class: "policy-box rows wide" }, wrap));
  }
  function addKey() {
    const name = h("input", { type: "text", autocomplete: "off", spellcheck: "false", maxlength: "40", placeholder: "e.g. laptop, claude-ops", "aria-label": "Name" });
    const access = h("select", { "aria-label": "Access" }, h("option", { value: "ro" }, "ro — read only"), h("option", { value: "rw" }, "rw — read and change"));
    const err = h("div", { "aria-live": "polite" });
    dialog("Add an MCP key", (close) => [h("form", { onsubmit: (ev) => {
      ev.preventDefault();
      const n = name.value.trim();
      if (!NAME_RE.test(n)) { errorBox(err, "Give it a name of up to 40 letters, digits, dots, dashes and underscores: who or what will hold it."); return; }
      if (keys.some((k) => k.name.toLowerCase() === n.toLowerCase())) { errorBox(err, "There is already a key named " + n + "."); return; }
      const key = randomKey();
      const entry = { name: n, access: access.value, key, created: Math.floor(Date.now() / 1000) };
      keys.push(entry);
      close();
      changed();
    } },
    h("label", { class: "f wide" }, "Name", name, h("span", { class: "hint" }, "Who or what holds the key. Its changes are logged and kept in the configuration history as mcp:NAME@ADDRESS.")),
    h("label", { class: "f wide" }, "Access", access),
    err,
    h("div", { class: "toolbar" }, h("button", { class: "btn primary", type: "submit" }, "Create key"), h("button", { class: "btn", type: "button", onclick: close }, "Cancel")))]);
    name.focus();
  }
  draw();
  return { el, get: () => keys.map((k) => (k.key ? { name: k.name, access: k.access || "ro", key: k.key, created: k.created } : { name: k.name, access: k.access || "ro", hash: k.hash, created: k.created })) };
}

// the range under a number field, with its default, on one line: "10 to 600 s. Default 30."
function rangeText(f) {
  if (f.t !== "int" && f.t !== "float") return "";
  const u = f.unit ? " " + f.unit : "";
  const r = f.range ? f.range : f.min != null && f.max != null ? f.min + " to " + f.max + u : f.min != null ? f.min + " or more" + u : f.max != null ? "up to " + f.max + u : "";
  const d = f.def != null ? "Default " + f.def + "." : "";
  return [r ? r + "." : "", d].filter(Boolean).join(" ");
}
function fieldset(specs, obj, asCards) {
  const getters = {};
  let grid = h("div", { class: "grid" });
  const wrap = asCards ? h("div", {}) : grid;
  for (const f of specs) {
    if (f.section) {
      if (!asCards) { // a heading inside the one grid
        grid.append(h("div", { class: "fsec" }, h("h3", {}, tc(f.section)), f.note ? h("p", { class: "hint nomargin" }, f.note) : null));
        continue;
      }
      grid = h("div", { class: f.cols === 3 ? "grid c3" : "grid" });
      wrap.append(h("div", { class: "card" }, f.hdr === "blockpause" ? h("header", { class: "bar" }, h("h2", {}, tc(f.section)), h("span", { class: "grow" }), blockPauseButton()) : h("header", {}, h("h2", {}, tc(f.section))),
        h("div", { class: "body" }, f.note ? h("p", { class: "hint" }, f.note) : null, grid)));
      continue;
    }
    if (f.br) { grid.append(h("div", { class: "fbreak" })); continue; }   // the next field starts a new row
    const v = obj[f.k];
    let input, get;
    if (f.t === "bool") {
      input = h("input", { type: "checkbox", checked: !!v });
      get = () => input.checked;
      grid.append(h("label", { class: "f check" }, input, f.l, sharedTag(f)));
      getters[f.k] = get;
      continue;
    }
    if (f.t === "zones") {
      const zt = zoneTable(v || []);
      getters[f.k] = zt.get;
      grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), zt.el,
        h("span", { class: "hint" }, "One zone to a row; the rows with the same list name are that list. A zone covers itself and every name below it. Give servers their lists on the Topology page. Type test:NAME in the filter to see which zone a name falls in.")));
      continue;
    }
    if (f.t === "rows") {
      const rt = rowTable(ROW_TABLES[f.rows], f.rows === "fallback" ? fbRows(obj) : v || []);
      getters[f.k] = rt.get;
      grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), rt.el, f.hint ? h("span", { class: "hint" }, f.hint) : null));
      continue;
    }
    if (f.t === "mcpkeys") {
      const mk = mcpKeysEditor(v || []);
      getters[f.k] = mk.get;
      grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), mk.el));   // what keys are and do is in the help, like the address list above
      continue;
    }
    if (f.t === "blocklists") {
      const bl = blockListsEditor(v || []);
      getters[f.k] = bl.get;
      grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), bl.el));
      continue;
    }
    if (f.t === "policy") {
      const pol = policyTable(v || []);
      getters[f.k] = pol.get;
      grid.append(h("div", { class: "f wide" }, h("span", {}, f.l, sharedTag(f)), pol.el));
      continue;
    }
    if (f.t === "select") {
      input = h("select", {}, f.options.map((o) => h("option", { value: o, selected: o === v }, o)));
      get = () => input.value;
    } else if (f.t === "list" || f.t === "queries") {
      const lines = f.t === "queries" ? (v || []).map((q) => q.name + " " + q.type) : (v || []);
      input = h("textarea", { rows: 3, spellcheck: "false" });
      input.value = lines.join("\n");
      get = () => {
        const ls = input.value.split("\n").map((s) => s.trim()).filter(Boolean);
        if (f.t === "list") return ls;
        return ls.map((s) => { const p = s.split(/\s+/); return { name: p[0], type: (p[1] || "A").toUpperCase() }; });
      };
    } else if (f.t === "secret") {
      input = h("input", { type: "password", autocomplete: "new-password", spellcheck: "false" });
      input.value = v == null ? "" : v;
      get = () => (f.raw ? input.value : input.value.trim());   // raw: kept exactly as typed
    } else if (f.t === "port") {
      // a listen address kept as ":53853" in the file is shown as the port alone; one with a host in front is shown as it is
      input = h("input", { type: "text", inputmode: "numeric", autocomplete: "off", spellcheck: "false" });
      input.value = v == null || v === "" ? (f.def || "") : String(v).replace(/^:(\d+)$/, "$1");
      get = () => { const t = input.value.trim(); return /^\d+$/.test(t) ? ":" + t : t; };
    } else if (f.t === "int" || f.t === "float") {
      input = h("input", { type: "number", step: f.t === "float" ? "any" : "1", min: f.min, max: f.max });
      input.value = v == null || v === "" || (v === 0 && f.def != null && (f.min > 0 || f.zeroDef)) ? (f.def == null ? "" : f.def) : v;   // empty or "the default" is shown as the default itself
      get = () => (input.value === "" ? 0 : Number(input.value));
    } else {
      input = h("input", { type: "text", autocomplete: "off", spellcheck: "false" });
      input.value = v == null ? "" : v;
      get = () => input.value.trim();
    }
    getters[f.k] = get;
    // a well-known or short gateway key: a few words of red text beside the field, no more (it follows what is typed)
    const weak = f.weakKey ? h("span", { class: "hint weak-key" }) : null;
    if (weak) {
      const upd = () => { weak.textContent = isWeakKey(input.value) ? "Well known or short: anyone on the network can take over this gateway." : ""; };
      input.addEventListener("input", upd); upd();
    }
    grid.append(h("label", { class: "f" + (f.wide ? " wide" : "") + (f.brk ? " brk" : "") }, h("span", {}, f.l, sharedTag(f)), input, (f.hint || rangeText(f)) ? h("span", { class: "hint" }, [f.hint, rangeText(f)].filter(Boolean).join(" ")) : null, weak));
  }
  return { el: wrap, get: () => Object.fromEntries(Object.entries(getters).map(([k, g]) => [k, g()])) };
}
const alertsForm = (acfg) => {
  acfg = acfg || {};
  const saved = acfg.rules || {}, dirty = new Set(), rows = {};
  const webhook = h("input", { type: "text", value: acfg.webhook || "", placeholder: "https://hooks.example.com/…", spellcheck: "false", autocomplete: "off", "aria-label": "Webhook address" });
  const repeat = h("input", { type: "number", min: "0", max: "720", value: String(acfg.repeat_hours || 0), "aria-label": "Repeat every (hours)" });
  const testOut = h("span", { class: "hint" });
  const test = h("button", { type: "button", class: "btn", onclick: async () => {
    testOut.textContent = "Sending…";
    try { await api("POST", "/api/alerts/test", {}); testOut.textContent = "The webhook took the message."; } catch (e) { testOut.textContent = "Not sent: " + e.message; }
  } }, "Send test");
  const rulesBox = h("div", {});
  const num = (v, max) => h("input", { type: "number", min: "0", max: String(max || 100000), step: "any", value: String(v), class: "arule-n" });
  const sel = (opts, v) => h("select", {}, opts.map(([k, l]) => h("option", { value: k, selected: k === v }, l)));
  async function fill() {
    let rules;
    try { rules = (await api("GET", "/api/alerts")).data.rules; } catch (e) { clear(rulesBox).append(h("div", { class: "hint" }, "The rules could not be read from this node: " + e.message)); return; }
    const tbody = h("tbody", {});
    const GROUPS = [["dns", "DNS servers"], ["ntp", "NTP"], ["gateways", "Gateways"], ["stats", "Traffic"], ["cfg", "Certificates and backups"], ["host", "Host"]];
    const groupOf = (r) => (r.go === "cfg_web" || r.go === "cfg_backup" ? "cfg" : r.go || "host");
    const unitSpan = (t) => h("span", { class: "arule-u" }, t);
    const cell = (...k) => h("td", {}, h("div", { class: "arule-c" }, ...k));
    const dash = () => h("td", {}, h("span", { class: "muted", "aria-label": "Not used" }, "–"));
    for (const [gk, gname] of GROUPS) {
      const list = rules.filter((r) => groupOf(r) === gk);
      if (!list.length) continue;
      tbody.append(h("tr", { class: "agroup" }, h("th", { colspan: "7", scope: "colgroup" }, gname)));
      for (const r of list) {
        const c = { en: h("input", { type: "checkbox", checked: r.enabled, "aria-label": "On: " + r.title }), sev: sel([["info", "Info"], ["warning", "Warning"], ["critical", "Critical"]], r.severity_now),
          clearMode: sel([["checks", "checks"], ["minutes", "min"]], r.clear_mode), clear: num(r.clear) };
        c.sev.setAttribute("aria-label", "Severity: " + r.title); c.clear.setAttribute("aria-label", "Clear after: " + r.title);
        c.clearMode.setAttribute("aria-label", "Clear after, counted in: " + r.title);
        c.sev.className = "arule-sev";
        const sevSync = () => { c.sev.dataset.sev = c.sev.value; };
        c.sev.addEventListener("change", sevSync); sevSync();
        let when, thr, forc;
        if (r.kind === "updown") {
          c.mode = sel([["in_a_row", "Checks in a row"], ["minutes", "Minutes down"], ["m_of_n", "Checks of last"]], r.mode);
          c.mode.setAttribute("aria-label", "Alert when: " + r.title);
          c.after = num(r.after); c.of = num(r.of, 100);
          c.after.setAttribute("aria-label", "Threshold: " + r.title); c.of.setAttribute("aria-label", "Of the last checks: " + r.title);
          const ofBox = h("span", { class: "arule-c" }, unitSpan("of"), c.of);
          const unit = unitSpan("");
          const sync = () => { ofBox.hidden = c.mode.value !== "m_of_n"; unit.textContent = c.mode.value === "minutes" ? "min" : "checks"; };
          c.mode.addEventListener("change", sync); sync();
          when = cell(c.mode); thr = cell(c.after, ofBox, unit); forc = dash();
        } else {
          c.thr = num(r.threshold_now); c.forMin = num(r.for_minutes_now, 10080);
          c.thr.setAttribute("aria-label", "Threshold: " + r.title); c.forMin.setAttribute("aria-label", "For minutes: " + r.title);
          when = h("td", {}, h("span", { class: "arule-dir" }, r.below ? "Value below" : "Value above")); thr = cell(c.thr, unitSpan(r.unit)); forc = cell(c.forMin, unitSpan("min"));
        }
        const tr = h("tr", { "data-rule": r.id }, h("td", { class: "arule-on" }, c.en),
          h("td", {}, h("div", { class: "arule-t" }, r.title), h("div", { class: "muted small" }, r.subject ? "One alert per " + r.subject : "This node")),
          h("td", {}, c.sev), when, thr, forc, cell(c.clear, c.clearMode));
        const offSync = () => tr.classList.toggle("off", !c.en.checked);
        c.en.addEventListener("change", offSync); offSync();
        tr.addEventListener("change", () => dirty.add(r.id));
        rows[r.id] = { r, c };
        tbody.append(tr);
      }
    }
    const cols = ["2.4rem", "", "8.6rem", "10.5rem", "12.5rem", "6rem", "11rem"];
    clear(rulesBox).append(h("div", { class: "scroll" }, h("table", { class: "arules" },
      h("colgroup", {}, cols.map((w) => h("col", w ? { class: "w-" + w.replace(".", "_") } : {}))),
      h("thead", {}, h("tr", {}, ["On", "Rule", "Severity", "Alert when", "Threshold", "For", "Clear after"].map((x) => h("th", {}, x)))), tbody)));
    if (state.alertRule && rows[state.alertRule]) {
      const tr = rulesBox.querySelector('tr[data-rule="' + state.alertRule + '"]');
      if (tr) { tr.classList.add("flash"); tr.scrollIntoView({ block: "center" }); }
    }
    state.alertRule = null;
  }
  fill();
  const ruleOf = (id) => {
    const { r, c } = rows[id];
    const o = { enabled: c.en.checked, severity: c.sev.value, clear_mode: c.clearMode.value, clear: Number(c.clear.value) };
    if (r.kind === "updown") { o.mode = c.mode.value; o.after = Number(c.after.value); if (o.mode === "m_of_n") o.of = Number(c.of.value); }
    else { o.threshold = Number(c.thr.value); o.for_minutes = Number(c.forMin.value); }
    return o;
  };
  return {
    el: h("div", {},
      h("div", { class: "grid" }, h("label", { class: "f wide" }, "Webhook address", webhook), h("label", { class: "f" }, "Repeat every (hours)", repeat)),
      h("div", { class: "toolbar" }, test, testOut), rulesBox),
    get() {
      const rules = {};
      for (const [id, old] of Object.entries(saved)) if (!dirty.has(id)) rules[id] = old;
      for (const id of dirty) if (rows[id]) rules[id] = ruleOf(id);
      const a = {};
      if (webhook.value.trim()) a.webhook = webhook.value.trim();
      if (Number(repeat.value) > 0) a.repeat_hours = Number(repeat.value);
      if (Object.keys(rules).length) a.rules = rules;
      return Object.keys(a).length ? a : undefined;
    },
  };
};

// Configure ▸ Backup: three cards.  The servers are the shared settings (the dns.backup block); when backups run is a
// Scheduler task (action "backup"), shown and created from the first card.  There is no archive password (since v592):
// an old one in the settings is kept as it is, to open the archives it made.  The status and the restore
// are those of the node picked in the top bar.  Every explanation is in the help.
// the task the "Schedule daily backups" button adds (02:30 UTC; each node at its own time within five minutes)
const BACKUP_TASK = { id: "backup", name: "Back up every node", action: "backup", freq: "daily", at: "02:30", until: "02:35" };
// the columns of the table of backup servers (the server entries are part of the same shared block)
const BACKUP_COLS = [
  ["name", "Name", "text", "Backup 1"], ["host", "Server", "text", "backup.example.com"], ["port", "Port", "int", "22"],
  ["user", "User", "text", "dnsdir"], ["dir", "Directory", "text", "backups/dns"], ["keep", "Keep", "int", "14"],
];
// setSchedule(list) tells the config page the Scheduler's task list changed, so its next save carries the new one
const backupForm = (bcfg, setSchedule) => {
  bcfg = bcfg || {};
  const notSetting = (el) => { el.addEventListener("change", (e) => e.stopPropagation()); return el; };
  const at = (u) => (u ? new Date(u * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "never");
  const bytes = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " kB");
  let last = null;   // the last /api/backup answer

  // ── Schedule: when this node last backed up and will next; the buttons under it ──
  const lastEl = h("dd", {}, "");
  const nextEl = h("dd", {}, "");
  const runBtn = h("button", { type: "button", class: "btn" }, "Back up now");
  const runErr = h("span", { class: "bad-text small" });
  runBtn.addEventListener("click", async () => {
    runBtn.disabled = true; runErr.textContent = "";
    try { await api("POST", "/api/backup/run", {}); start(); show(); } catch (e) { runBtn.disabled = false; runErr.textContent = e.message; }
  });
  const toSched = h("button", { type: "button", class: "btn" }, "Open Scheduler");
  toSched.addEventListener("click", () => selectTab("scheduler"));
  const addTask = h("button", { type: "button", class: "btn", hidden: true }, "Schedule daily backups");
  addTask.addEventListener("click", async () => {
    addTask.disabled = true; addTask.textContent = "Scheduling…"; runErr.textContent = "";
    try {
      await api("POST", "/api/schedule/task", { task: BACKUP_TASK });
      try { const c = await api("GET", "/api/config"); if (setSchedule) setSchedule(c.config.dns.schedule); } catch (_) { /* the next load reads it */ }
      show();
    } catch (e) { runErr.textContent = e.message; }
    finally { addTask.disabled = false; addTask.textContent = "Schedule daily backups"; }
  });
  async function showWhen() {
    let tasks;
    try { tasks = ((await api("GET", "/api/schedule")).data.tasks || []).filter((t) => t.action === "backup"); } catch (_) { return; }
    const on = tasks.filter((t) => !t.disabled && t.applies);
    const next = on.map((t) => t.next_run).filter(Boolean).sort((a, b) => a - b)[0];
    clear(nextEl).append(on.length ? at(next) + " · " + on.map((t) => t.describe).join("; ")
      : h("span", { class: "bad-text" }, tasks.length ? "Not scheduled (the task is off)" : "Not scheduled"));
    addTask.hidden = tasks.length > 0;
  }
  const schedule = section("Schedule",
    h("dl", { class: "kv" }, h("dt", {}, "Last backup"), lastEl, h("dt", {}, "Next backup"), nextEl),
    h("div", { class: "toolbar nomargin" }, runBtn, addTask, toSched, runErr));
  // ── Servers: one row per server with its status under it; click a row to pick it, the toolbar acts on that one ──
  const initial = (bcfg.targets || []).slice();
  if (bcfg.host || bcfg.user || bcfg.dir) initial.unshift({ host: bcfg.host, port: bcfg.port, user: bcfg.user, dir: bcfg.dir, keep: bcfg.keep });   // the single server of older versions
  const tbody = h("tbody", {});
  const rows = () => [...tbody.children].filter((tr) => tr._get);
  let sel = null;   // the picked row
  const addBtn = h("button", { type: "button", class: "btn" }, "Add a server");
  const testBtn = h("button", { type: "button", class: "btn" }, "Test");
  const keyBtn = h("button", { type: "button", class: "btn", "aria-expanded": "false" }, "Install key…");
  const delBtn = h("button", { type: "button", class: "btn" }, "Remove");
  // Install key: the account's password, used once and kept nowhere
  const pw = h("input", { type: "password", autocomplete: "new-password", "aria-label": "Password of the account on the server" });
  const installBtn = h("button", { type: "button", class: "btn" }, "Install");
  const keyOut = h("span", { class: "small" });
  const keyForm = h("div", { class: "toolbar tight bk-keyform", hidden: true }, pw, installBtn, keyOut);
  const closeKey = () => { keyForm.hidden = true; keyBtn.setAttribute("aria-expanded", "false"); pw.value = ""; keyOut.textContent = ""; };
  const pickRow = (tr) => {
    if (sel !== tr) {
      if (sel) { sel.classList.remove("sel"); sel._statRow.classList.remove("sel"); }
      sel = tr && tr.isConnected ? tr : null;
      if (sel) { sel.classList.add("sel"); sel._statRow.classList.add("sel"); }
      closeKey();
    }
    testBtn.disabled = keyBtn.disabled = delBtn.disabled = !sel;
    addBtn.disabled = rows().length >= 8;
  };
  const addRow = (t) => {
    t = t || {};
    const ins = {};
    const tr = h("tr", {});
    for (const [k, l, ty, ph] of BACKUP_COLS) {
      ins[k] = h("input", { type: ty === "int" ? "number" : "text", min: ty === "int" ? "0" : undefined, max: k === "port" ? "65535" : k === "keep" ? "365" : undefined,
        placeholder: ph, spellcheck: "false", autocomplete: "off", "aria-label": l, class: "bk-" + k });
      ins[k].value = t[k] == null || t[k] === 0 ? "" : t[k];
      tr.append(h("td", {}, ins[k]));
    }
    const stat = h("span", {});
    const msg = h("span", {});
    const statRow = h("tr", { class: "bk-statrow" }, h("td", { colspan: String(BACKUP_COLS.length), class: "small" }, stat, msg));
    tr._statRow = statRow;
    tr._ins = ins;
    tr._index = () => rows().indexOf(tr);
    tr._say = (bad, x) => { msg.textContent = x; msg.className = bad ? "bad-text" : ""; };
    for (const r of [tr, statRow]) {
      r.addEventListener("focusin", () => pickRow(tr));
      r.addEventListener("mousedown", () => pickRow(tr));
    }
    tr._get = () => {
      const o = {};
      for (const [k, , ty] of BACKUP_COLS) {
        const v = ins[k].value.trim();
        if (v === "" || (ty === "int" && Number(v) === 0)) continue;
        o[k] = ty === "int" ? Number(v) : v;
      }
      return o;
    };
    // the status of the saved server at this place in the list (nothing while the row is not saved yet)
    tr._status = (ts) => {
      const t = ts[tr._index()];
      clear(stat);
      if (!t || t.host !== ins.host.value.trim() || t.user !== ins.user.value.trim()) return;
      const s = t.status || {};
      if (s.last_ok) stat.append(h("span", { class: "muted", title: (s.last_file || "") + (s.last_size ? ", " + bytes(s.last_size) : "") }, "Last: " + at(s.last_ok)));
      else stat.append(h("span", { class: "muted" }, "No backup yet"));
      const n = (s.remote || []).length;
      if (n) stat.append(h("span", { class: "muted", title: s.remote.slice().reverse().join("\n") }, " · " + n + " on the server"));
      if (s.last_error && !(msg.className === "bad-text" && msg.textContent)) stat.append(h("span", { class: "bad-text" }, " · Failed: " + s.last_error));
    };
    tbody.append(tr, statRow);
    if (last) tr._status(last.targets || []);
    return tr;
  };
  initial.forEach(addRow);
  if (!initial.length) addRow();
  addBtn.addEventListener("click", () => { if (rows().length < 8) { const tr = addRow(); pickRow(tr); tr._ins.name.focus(); } });
  testBtn.addEventListener("click", async () => {
    const tr = sel; if (!tr) return;
    testBtn.disabled = true; testBtn.textContent = "Testing…"; tr._say(false, "");
    try { await api("POST", "/api/backup/test", { index: tr._index() }); tr._say(false, " · Connected"); show(); }
    catch (e) { tr._say(true, " · Failed: " + e.message); show(); }
    finally { testBtn.textContent = "Test"; testBtn.disabled = !sel; }
  });
  keyBtn.addEventListener("click", () => {
    if (!sel) return;
    if (!keyForm.hidden) { closeKey(); return; }
    keyForm.hidden = false; keyBtn.setAttribute("aria-expanded", "true");
    pw.placeholder = "Password of " + (sel._ins.user.value.trim() || "the user") + "@" + (sel._ins.host.value.trim() || "the server");
    pw.focus();
  });
  installBtn.addEventListener("click", async () => {
    const tr = sel; if (!tr) return;
    installBtn.disabled = true; installBtn.textContent = "Installing…"; keyOut.textContent = ""; keyOut.className = "small";
    try {
      const r = (await api("POST", "/api/backup/install", { index: tr._index(), password: pw.value })).data;
      pw.value = "";
      keyOut.textContent = (r.added ? "Installed for " + r.added + " of " + r.nodes + " node(s)." : "Already installed.") + (r.connected ? "" : " Login still fails: " + r.test_error) + ((r.missing || []).length ? " No key from " + r.missing.join(", ") + "." : "");
      if (!r.connected || (r.missing || []).length) keyOut.className = "small bad-text";
      show();
    } catch (e) { keyOut.textContent = e.message; keyOut.className = "small bad-text"; }
    finally { installBtn.disabled = false; installBtn.textContent = "Install"; }
  });
  pw.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); installBtn.click(); } else if (e.key === "Escape") { closeKey(); keyBtn.focus(); } });
  delBtn.addEventListener("click", () => {
    const tr = sel; if (!tr) return;
    pickRow(null);
    tr._statRow.remove(); tr.remove();
    tbody.dispatchEvent(new Event("change", { bubbles: true }));
    pickRow(null);   // the Add button again
  });
  // Use the cluster nodes: every node makes the account, the directory and the keys itself and becomes a server of the list
  const clusterBtn = h("button", { type: "button", class: "btn", title: "Every node keeps the backups of the others. The account, keys and directory are made on each." }, "Use the cluster nodes");
  const clusterOut = h("span", { class: "small bad-text" });
  clusterBtn.addEventListener("click", async () => {
    clusterBtn.disabled = true; clusterBtn.textContent = "Setting up…"; clusterOut.textContent = "";
    try {
      const r = (await api("POST", "/api/backup/cluster", {})).data;
      // the server saved the new list: show it, and make it what this page holds, without another save
      pickRow(null);
      clear(tbody);
      (r.targets || []).forEach(addRow);
      if (!rows().length) addRow();
      pickRow(null);
      if (state.cfg && state.cfg.dns) state.cfg.dns.backup = { ...(state.cfg.dns.backup || {}), targets: r.targets || [] };
      const bad = (r.nodes || []).filter((n) => n.error).map((n) => n.node + ": " + n.error);
      if (r.full) bad.push(r.full + " node(s) not added: at most 8 servers");
      clusterOut.textContent = bad.join(" · ");
      show();
    } catch (e) { clusterOut.textContent = e.message; }
    finally { clusterBtn.disabled = false; clusterBtn.textContent = "Use the cluster nodes"; }
  });
  pickRow(null);
  const bar = notSetting(h("div", { class: "toolbar tight" }, addBtn, testBtn, keyBtn, delBtn, ...(state.clustered ? [clusterBtn, clusterOut] : [])));
  notSetting(keyForm);
  const table = h("div", { class: "scroll" }, h("table", { class: "tight bk-table" },
    h("thead", {}, h("tr", {}, BACKUP_COLS.map((c) => h("th", {}, c[1])))), tbody));
  const servers = section("Servers", bar, keyForm, table);
  { const tag = sharedTag({ shared: true }); if (tag) servers.querySelector("h2").append(" ", tag); }   // the list is the cluster's

  // ── this node's status, in the two cards above ──
  let timer = null;
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  function start() { if (!timer) timer = setInterval(() => show(true), 3000); }
  async function show(fromTimer) {
    if (fromTimer === true && !schedule.isConnected) { stop(); return; }
    let v;
    try { v = (await api("GET", "/api/backup")).data; } catch (e) { runErr.textContent = e.message; stop(); return; }
    last = v;
    const st = v.status || {};
    runBtn.disabled = !!v.running; runBtn.textContent = v.running ? "Backing up…" : "Back up now";
    lastEl.textContent = at(st.last_ok) + (v.retry ? " · a failed server is tried again " + at(v.retry) : "");
    showWhen();
    rows().forEach((tr) => tr._status(v.targets || []));
    restoreFrom(v);
    if (v.running) start(); else stop();
  }
  // a saved edit can change the servers: read their status again once the save is through
  let again = null;
  const later = () => { clearTimeout(again); again = setTimeout(show, 1500); };

  // ── Restore: pick where the backup is and which one, then Restore (one confirmation, then the node restarts) ──
  const rbody = h("div", {});
  const restore = notSetting(section("Restore", rbody));
  // the configured servers are the first choices and are read from the status, so a server added on this page shows up
  // here at once; picking one lists its backups straight away (only Another server… needs List backups)
  let restoreFrom = () => {};
  function restoreUI() {
    // why the backups could not be listed, or the restore failed: a line of its own under the controls
    const rerr = h("span", {});
    const lerr = h("span", {});
    const errLine = h("div", { class: "bad-text small bk-err" }, lerr, rerr);
    const otherOpt = h("option", { value: "other" }, "Another server…");
    const src = h("select", { "aria-label": "Where the backup is" }, otherOpt, h("option", { value: "upload" }, "A file from this computer"));
    let chosen = false;   // the person picked a source: do not move it
    const o = { host: h("input", { type: "text", placeholder: "Server", spellcheck: "false", "aria-label": "Server" }), port: h("input", { type: "number", placeholder: "22", class: "arule-n", "aria-label": "SSH port" }),
      user: h("input", { type: "text", placeholder: "User", spellcheck: "false", "aria-label": "User" }), dir: h("input", { type: "text", placeholder: "Directory", spellcheck: "false", "aria-label": "Directory" }),
      pw: h("input", { type: "password", autocomplete: "new-password", placeholder: "Account password", "aria-label": "Password of the account on that server" }) };
    const otherBox = h("div", { class: "toolbar tight", hidden: true }, o.host, o.port, o.user, o.dir, o.pw);
    const fileIn = h("input", { type: "file", accept: ".dnsbak", hidden: true, "aria-label": "Backup file" });
    const list = h("select", { "aria-label": "Backup to restore", hidden: true });
    const listBtn = h("button", { type: "button", class: "btn" }, "List backups");
    // the list shows this node's backups; "All nodes" adds the other nodes' (to rebuild a lost node on this one)
    const allIn = h("input", { type: "checkbox" });
    const allBox = h("label", { class: "check", hidden: true }, allIn, " All nodes");
    let files = [], myNode = "";
    const showFiles = () => {
      const mine = files.filter((f) => allIn.checked || f.node === myNode);
      clear(list).append(...mine.map((f) => h("option", { value: f.name }, (allIn.checked ? f.node + " — " : "") + new Date(f.time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }))));
      list.hidden = !mine.length;
      allBox.hidden = !files.length;   // only once there is a list to widen
      lerr.textContent = mine.length ? "" : files.length ? "No backups of this node there: tick All nodes to see the others." : "No backups there.";
      canGo();
    };
    allIn.addEventListener("change", showFiles);
    const go = h("button", { type: "button", class: "btn danger", disabled: true }, "Restore");
    // Restore is for a picked backup: a listed one, or a chosen file
    const canGo = () => { go.disabled = src.value === "upload" ? !fileIn.files.length : (list.hidden || list.disabled || !list.value); };
    fileIn.addEventListener("change", canGo);
    list.addEventListener("change", canGo);
    let seq = 0;
    async function listFiles() {
      const n = ++seq;
      rerr.textContent = ""; lerr.textContent = "";
      listBtn.disabled = true; listBtn.textContent = "Listing…";
      clear(list).append(h("option", { value: "" }, "Listing…")); list.disabled = true; list.hidden = false; canGo();
      try {
        const r = (await api("POST", "/api/backup/files", serverArg())).data.files || [];
        if (n !== seq) return;
        files = r;
        list.disabled = false;
        showFiles();
      } catch (e) { if (n === seq) { files = []; list.hidden = true; allBox.hidden = true; lerr.textContent = "Cannot list the backups: " + e.message; } }
      finally { if (n === seq) { list.disabled = false; listBtn.disabled = false; listBtn.textContent = "List backups"; canGo(); } }
    }
    listBtn.addEventListener("click", listFiles);
    go.addEventListener("click", async () => {
      go.disabled = true; go.textContent = "Opening…"; rerr.textContent = "";
      let prepared = false;
      try {
        let body;
        if (src.value === "upload") {
          if (!fileIn.files[0]) throw new Error("Choose the backup file first.");
          await apiUpload("/api/backup/upload", fileIn.files[0]);
          body = { source: "upload" };
        } else {
          if (list.hidden || list.disabled || !list.value) throw new Error(src.value === "other" ? "List the backups and pick one." : "Pick a backup.");
          body = { source: "server", file: list.value, ...serverArg() };
        }
        const r = (await api("POST", "/api/backup/restore/prepare", body)).data;
        prepared = true;
        o.pw.value = "";
        // one question; for another node's backup it is the "are you sure" one
        const newer = r.newer ? "\n\nIt was made by a newer version (" + r.version + ") than this node runs." : "";
        const ok = confirm(r.same_node
          ? "Restore the backup of " + r.node + " made " + r.created + "?\n\nThis node's settings and keys are replaced and it restarts. The old ones are kept next to its state directory." + newer
          : "Are you sure? This is a backup of " + r.node + " (made " + r.created + "), not of this node (" + (myNode || "this node") + ").\n\nThis node becomes " + r.node + ": its identity, keys and certificates, and it restarts. Do this only to replace " + r.node + " when it is gone, never while it is still running." + newer);
        if (!ok) throw new Error("");   // declined: drop what was opened
        await api("POST", "/api/backup/restore/apply", {});
        go.textContent = "Restarting…";
        const wait = async () => { try { const r2 = await fetch("/api/session", { credentials: "same-origin" }); if (r2.status < 500) { location.reload(); return; } } catch (_) { /* still down */ } setTimeout(wait, 3000); };
        setTimeout(wait, 6000);
        return;   // the button stays as it is until the page reloads
      } catch (e) {
        rerr.textContent = e.message;
        if (prepared) api("POST", "/api/backup/restore/cancel", {}).catch(() => {});
      }
      go.textContent = "Restore"; canGo();
    });
    function serverArg() {
      if (src.value.startsWith("s")) return { index: Number(src.value.slice(1)) };
      return { host: o.host.value.trim(), port: Number(o.port.value) || 0, user: o.user.value.trim(), dir: o.dir.value.trim(), server_password: o.pw.value };
    }
    const sync = () => {
      const other = src.value === "other";
      seq++;
      otherBox.hidden = !other; fileIn.hidden = src.value !== "upload"; listBtn.hidden = !other; list.hidden = true; list.disabled = false; rerr.textContent = ""; lerr.textContent = "";
      allBox.hidden = true; files = [];
      canGo();
      if (src.value.startsWith("s")) listFiles();
    };
    src.addEventListener("change", () => { chosen = true; sync(); });
    let known = null;
    restoreFrom = (v) => {
      myNode = v.node || "";
      const tl = v.targets || [];
      const sig = JSON.stringify(tl.map((t) => [t.label, t.host, t.user]));
      if (sig === known) return;
      known = sig;
      const was = src.value;
      [...src.options].filter((op) => op.value.startsWith("s")).forEach((op) => op.remove());
      tl.forEach((t, i) => src.insertBefore(h("option", { value: "s" + i }, t.label), otherOpt));
      if (chosen && [...src.options].some((op) => op.value === was)) src.value = was;
      else { chosen = chosen && !was.startsWith("s"); src.value = !chosen && tl.length ? "s0" : (was.startsWith("s") ? "other" : was); }
      sync();
    };
    sync();
    rbody.replaceChildren(h("div", { class: "bk-restore" }, h("div", { class: "toolbar nomargin" }, src, listBtn, list, fileIn, allBox, go), otherBox, errLine));
  }
  restoreUI();
  show();

  const el = h("div", {}, schedule, servers, restore);
  el.addEventListener("change", later);
  return {
    el,
    get() {
      const b = bcfg.password ? { password: bcfg.password } : {};   // the old archive password, kept to open old archives
      const ts = rows().map((tr) => tr._get()).filter((t) => Object.keys(t).length);
      if (ts.length) b.targets = ts;
      return Object.keys(b).length ? b : undefined;
    },
  };
};

const makeConfigView = (only) => {
  let holder, status, collect = null, refreshSNMP = () => {}, refreshSyslog = () => {}, refreshDNSReg = () => {}, refreshLLDP = () => {}, refreshMCPWhere = () => {};
  const tab = only;

  // Action results ("Saved", "Restored" …) are not announced; only errors, warnings and hints are.
  const say = (kind, ...msg) => kind !== "bad" ? clear(status) : clear(status).append(h("div", { class: "notice " + kind, role: kind === "bad" ? "alert" : "status" }, ...msg));

  function renderForm(cfg) {
    const general = fieldset(GENERAL_FIELDS, cfg);
    const logs = fieldset(LOG_FIELDS, cfg);
    const syslog = fieldset(SYSLOG_FIELDS, cfg.syslog || {});
    const dnsreg = fieldset(DNSREG_FIELDS, Object.assign({}, cfg.dns_register || {}, { skip_interfaces: ((cfg.dns_register || {}).skip_interfaces || []).join(", ") }));
    const web = fieldset(WEB_FIELDS, cfg.web);
    const sso = ssoTabs(cfg.web);
    const ldap = ldapTab(cfg.web);
    const dns = fieldset(DNS_FIELDS, cfg.dns, true);
    const snmp = fieldset(SNMP_FIELDS, { snmp_communities: cfg.dns.snmp_communities, snmp_acl: cfg.dns.snmp_acl, snmp_contact: cfg.dns.snmp_contact, location: (cfg.snmp || {}).location });
    const prom = fieldset(PROM_FIELDS, { metrics_acl: cfg.dns.metrics_acl });
    const mcp = fieldset(MCP_FIELDS, { mcp_port: cfg.dns.mcp_port, mcp_acl: cfg.dns.mcp_acl, mcp_keys: cfg.dns.mcp_keys });
    // where /mcp answers on this node: the gateway addresses (and, in red, any it cannot listen on), then the GUI port
    const mcpWhere = h("div");
    refreshMCPWhere = async () => {
      const gui = h("p", { class: "muted small mono" }, location.origin + "/mcp");
      try {
        const st = (await api("GET", "/api/mcp/listeners")).data;
        const url = (a) => "https://" + (a.includes(":") ? "[" + a + "]" : a) + (st.port === 443 ? "" : ":" + st.port) + "/mcp";
        const bad = Object.entries(st.failed || {}).map(([a, why]) => h("p", { class: "notice bad" }, (a === "all" ? "Not listening on the gateway addresses: " : url(a) + ": ") + why));
        clear(mcpWhere).append(...st.listening.map((a) => h("p", { class: "muted small mono" }, url(a) + (st.shared_doh ? " (with DoH)" : ""))), ...bad, gui);
      } catch (_) { clear(mcpWhere).append(gui); }
    };
    refreshMCPWhere();
    const lldp = fieldset(LLDP_FIELDS, { lldp: !!cfg.dns.lldp });
    const lldpShared = () => ({ lldp: lldp.get().lldp });
    // what lldpd is doing on this node, beside the box (refreshed after every save); a few words, never a banner
    const lldpState = h("span", { class: "muted small" });
    refreshLLDP = async () => {
      try {
        const st = (await api("GET", "/api/lldp")).data;
        const words = lldpWords(st);
        clear(lldpState).append(...(st.running ? [pill("ACTIVE", "ok tiny")] : []), words === "Running" ? "" : " " + words);
      } catch (_) { clear(lldpState); }
    };
    refreshLLDP();
    // lldpd starts or stops a moment after a save, and can be changed behind the page's back: ask again every few seconds
    // while the card is on screen (the tab shown, the window visible); the timer ends once the page is drawn again or left
    const lldpTimer = setInterval(() => {
      if (!lldpState.isConnected) { clearInterval(lldpTimer); return; }
      if (lldpState.offsetParent !== null && !document.hidden) refreshLLDP();
    }, 3000);
    const alerts = alertsForm(cfg.dns.alerts);
    const alertsShared = () => { const a = alerts.get(); return a ? { alerts: a } : {}; };
    const backup = backupForm(cfg.dns.backup, (sch) => { cfg.dns.schedule = sch; if (state.cfg && state.cfg.dns) state.cfg.dns.schedule = sch; });
    const backupShared = () => { const b = backup.get(); return b ? { backup: b } : {}; };
    // what snmpd is doing, under the form (refreshed after every save)
    const snmpShared = () => { const v = snmp.get(), m = prom.get(); return { snmp_communities: v.snmp_communities, snmp_acl: v.snmp_acl, snmp_contact: v.snmp_contact, metrics_acl: m.metrics_acl, mcp_acl: mcp.get().mcp_acl, mcp_keys: mcp.get().mcp_keys, ...(mcp.get().mcp_port && mcp.get().mcp_port !== 443 ? { mcp_port: mcp.get().mcp_port } : {}) }; };
    const snmpLocal = () => { const v = snmp.get(); return { location: v.location }; };
    const snmpPill = h("span");   // ACTIVE beside the heading while snmpd is running
    refreshSNMP = async () => {
      try {
        const st = (await api("GET", "/api/snmp")).data;
        clear(snmpPill);
        if (st.enabled && st.installed && st.running) snmpPill.append(pill("ACTIVE", "ok tiny"));
      } catch (_) { clear(snmpPill); }  // no tag when the node cannot be asked
    };
    refreshSNMP();
    const cluster = fieldset(CLUSTER_FIELDS, cfg.cluster || {});
    // the DNS proxy page is six tabs; every card stays in the page (a hidden one is still read when saving)
    const dnsTabs = () => {
      const TABS = [
        ["Servers", ["Upstream servers"]],
        ["Health & balancing", ["Load Balancing", "Timing"]],
        ["Listeners", ["Listeners"]],
        ["Resolution", ["Policy-Based Resolution", "Sort List", "Conditional Forwarding", "Block Lists", "Fast Lane"]],
        ["Cache & ECS", ["Cache", "Query hardening", "Client network (ECS)"]],
        ["Clients", ["Client Rate Limiting", "Amplification Protection"]],
      ];
      const titleOf = (c) => ((c.querySelector("header h2") || {}).textContent || "");
      const panes = TABS.map(() => h("div", { role: "tabpanel" }));
      for (const c of [...dns.el.children]) {
        const i = TABS.findIndex(([, names]) => names.some((n) => n.toLowerCase() === titleOf(c).toLowerCase()));   // the headings are in title case ("Upstream Servers"), the lists here are not
        panes[i < 0 ? TABS.length - 1 : i].append(c);
      }
      panes[2].append(h("div", { class: "card" }, h("header", {}, h("h2", {}, tc("Certificate for DNS over TLS and HTTPS"))), h("div", { class: "body" }, dnsCertBox)));
      panes[2].append(h("div", { class: "card" }, h("header", {}, h("h2", {}, tc("Get the certificate automatically"))), h("div", { class: "body" }, acmeBox)));
      // Resolution holds five functions: each gets a tab of its own under the main ones (every card stays in the page)
      const resI = TABS.findIndex(([n]) => n === "Resolution");
      const subCards = TABS[resI][1].map((n) => [...panes[resI].children].find((c) => titleOf(c).toLowerCase() === n.toLowerCase())).filter(Boolean);
      const subBtns = subCards.map((c, j) => h("button", { type: "button", role: "tab", class: "dtab sub", onclick: () => showSub(j) }, titleOf(c)));
      function showSub(j, focus) {
        state.resTab = j;
        refreshHelp();
        subCards.forEach((c, k) => { c.hidden = k !== j; });
        subBtns.forEach((b, k) => { b.setAttribute("aria-selected", k === j ? "true" : "false"); b.tabIndex = k === j ? 0 : -1; b.classList.toggle("on", k === j); });
        if (focus) subBtns[j].focus();
      }
      const subStrip = h("div", { class: "dtabs sub", role: "tablist", "aria-label": "Resolution functions" }, subBtns);
      subStrip.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        showSub((state.resTab + d + subCards.length) % subCards.length, true);
      });
      panes[resI].prepend(subStrip);
      showSub(state.resTab >= 0 && state.resTab < subCards.length ? state.resTab : 0);
      const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
      function show(i, focus) {
        state.dnsTab = i;
        panes.forEach((p, j) => { p.hidden = j !== i; });
        buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
        if (focus) buttons[i].focus();
        if (document.getElementById("help-panel") && document.getElementById("help-panel").classList.contains("open")) fillHelp();
      }
      const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "DNS settings" }, buttons);
      strip.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        show((state.dnsTab + d + TABS.length) % TABS.length, true);
      });
      show(state.dnsTab >= 0 && state.dnsTab < TABS.length ? state.dnsTab : 0);
      return h("div", {}, strip, ...panes);
    };
    const groupsEl = h("div", {});
    const groups = []; // {el, get}
    const addGroup = (g) => {
      const fs = fieldset(GROUP_FIELDS, g);
      const entry = { fs, orig: g };
      const title = h("h3", {}, "Group");
      const card = h("div", { class: "card" },
        h("header", {}, title),
        h("div", { class: "body" },
          g.dns ? h("p", { class: "hint" }, "This gateway has its own DNS servers and domains — edit them on the Topology page.") : null,
          fs.el));
      entry.card = card;
      const gid = fs.el.querySelector("input[type=number]");
      const retitle = () => { title.textContent = "Group " + gid.value; };
      gid.addEventListener("input", retitle); retitle();
      groups.push(entry);
      groupsEl.append(card);
    };
    cfg.groups.forEach(addGroup);
    const section = (title, ...kids) => h("div", { class: "card" }, h("header", {}, h("h2", {}, tc(title))), h("div", { class: "body" }, ...kids));
    collect = () => ({
      ...logs.get(),
      ...general.get(),
      // keep what this form has no fields for (a gateway's own DNS pool, per-server domains)
      groups: groups.map((g) => ({ ...(g.orig.dns ? { dns: g.orig.dns } : {}), ...(g.orig.paused ? { paused: true } : {}), ...(g.orig.paused_all ? { paused_all: true } : {}), ...(g.orig.excluded_nodes ? { excluded_nodes: g.orig.excluded_nodes } : {}), ...(g.orig.node_order ? { node_order: g.orig.node_order } : {}), ...(g.orig.paused_vips ? { paused_vips: g.orig.paused_vips } : {}), ...(g.orig.paused_vips_here ? { paused_vips_here: g.orig.paused_vips_here } : {}), ...(g.orig.extra_vips ? { extra_vips: g.orig.extra_vips } : {}), ...g.fs.get() })),
      dns: { ...(cfg.dns.schedule ? { schedule: cfg.dns.schedule } : {}), ...(cfg.dns.server_queries ? { server_queries: cfg.dns.server_queries } : {}), ...(cfg.dns.server_names ? { server_names: cfg.dns.server_names } : {}), ...(cfg.dns.server_forward ? { server_forward: cfg.dns.server_forward } : {}), ...(cfg.dns.paused_servers ? { paused_servers: cfg.dns.paused_servers } : {}), ...(cfg.dns.paused_queries ? { paused_queries: cfg.dns.paused_queries } : {}), ...(() => { const v = dns.get(), m = fbMerge(v.fallback_servers || [], cfg.dns); return { ...v, fallback_servers: m.list, ...(m.tls ? { server_tls: m.tls } : {}) }; })(), ...snmpShared(), ...lldpShared(), ...alertsShared(), ...backupShared() },
      // the certificate is managed under Web GUI; keep any file paths already in the config
      web: { cert_file: cfg.web.cert_file || "", key_file: cfg.web.key_file || "", ...web.get(), ...sso.get(), ...ldap.get() },
      cluster: cluster.get(),
      snmp: snmpLocal(),
      ...(() => { const v = syslog.get(); return v.enabled || v.server ? { syslog: v } : {}; })(), // empty settings leave no key
      ...(() => {
        const v = dnsreg.get();
        const o = { enabled: v.enabled, key: v.key, domain: v.domain, server: v.server, interval_sec: v.interval_sec === 300 ? 0 : v.interval_sec, ttl: v.ttl === 900 ? 0 : v.ttl,
          skip_interfaces: String(v.skip_interfaces || "").split(",").map((x) => x.trim()).filter(Boolean) };   // the defaults are not written
        return o.enabled || o.key || o.domain || o.server || o.interval_sec || o.ttl || o.skip_interfaces.length ? { dns_register: o } : {};
      })(),
      ...(cfg.bgp ? { bgp: cfg.bgp } : {}), // edited on the Anycast page
      ...(cfg.ospf ? { ospf: cfg.ospf } : {}), // likewise
      ...(cfg.node_paused ? { node_paused: true } : {}), // set on the Node page
      ...(cfg.paused_servers_here ? { paused_servers_here: cfg.paused_servers_here } : {}), // set on the Topology page
      ...(cfg.paused_queries_here ? { paused_queries_here: cfg.paused_queries_here } : {}),
    });
    // every committed edit (leaving a field, picking an option, ticking a box) is saved and applied
    // Automatic updates are not part of the config file: switching them is its own call, made at once
    const updatesCard = () => {
      if (state.autoUpdate == null) return null;
      const cb = h("input", { type: "checkbox", checked: state.autoUpdate });
      cb.addEventListener("change", async (ev) => {
        ev.stopPropagation(); // not a config edit
        const on = cb.checked;
        if (on && !confirm("Turn automatic updates on?\n\nEvery node will build and install any newer staged release, one node at a time.")) { cb.checked = false; return; }
        try { await api("POST", "/api/update/auto", { enabled: on }); state.autoUpdate = on; say("ok"); }
        catch (e) { cb.checked = !on; say("bad", "Not changed: " + (e.message || e)); }
      });
      // the repository "Fetch from online" downloads from: shared, saved when the field is left; empty goes back to the default
      const DEFAULT_REPO = "https://github.com/micush/dnsdir";
      // a read-only account is sent "(hidden)" for the repository and sees its host name only
      const repoHidden = state.updateRepo === "(hidden)";
      const repoIn = h("input", { type: "text", value: repoHidden ? "https://github.com" : state.updateRepo ? "https://github.com/" + state.updateRepo : DEFAULT_REPO, readonly: repoHidden, spellcheck: "false", autocomplete: "off", "aria-label": "Online repository" });
      const repoErr = h("span", { class: "notice bad", role: "alert" });
      repoIn.addEventListener("change", async (ev) => {
        ev.stopPropagation(); // not a config edit
        clear(repoErr);
        try {
          await api("POST", "/api/update/repo", { repo: repoIn.value.trim() });
          state.updateRepo = ((await api("GET", "/api/update")).data.intent.repo) || "";
          repoIn.value = state.updateRepo ? "https://github.com/" + state.updateRepo : DEFAULT_REPO;
        } catch (e) { repoErr.textContent = e.message || String(e); }
      });
      return section("Upgrades", h("label", { class: "f check" }, cb, "Update every node automatically when a newer release is staged (one node at a time)"),
        h("label", { class: "f repo" }, h("span", {}, "Online repository"), repoIn, repoErr),
        h("p", { class: "hint" }, "Upload a release on the Upgrade page; with this on, each node then builds and installs it in turn and rolls back by itself if the new version does not stay up."));
    };
    // the GUI certificate lives under Web GUI; its own controls save through their own calls, never through the settings form
    const certBox = h("div", {});
    certBox.addEventListener("change", (e) => e.stopPropagation());
    VIEWS.certificate.mount(certBox);
    // the certificate DNS over TLS / HTTPS present: a card under the Listeners; its controls save through their own calls too
    const dnsCertBox = h("div", {});
    dnsCertBox.addEventListener("change", (e) => e.stopPropagation());
    VIEWS.dnscertificate.mount(dnsCertBox);
    const acmeBox = h("div", {});
    acmeBox.addEventListener("change", (e) => e.stopPropagation());
    VIEWS.acme.mount(acmeBox);
    // the Web GUI page is two tabs: General and Certificates (every card stays in the page, so a save reads all of them)
    const webTabs = () => {
      const TABS = [
        ["General", section("Web GUI", web.el)],
        ["Certificates", certBox],
      ];
      const panes = TABS.map(([, el]) => h("div", { role: "tabpanel" }, el));
      const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
      function show(i, focus) {
        state.webTab = i;
        refreshHelp();
        panes.forEach((p, j) => { p.hidden = j !== i; });
        buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
        if (focus) buttons[i].focus();
      }
      const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Web GUI settings" }, buttons);
      strip.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        show((state.webTab + d + TABS.length) % TABS.length, true);
      });
      show(state.webTab >= 0 && state.webTab < TABS.length ? state.webTab : 0);
      return h("div", {}, strip, ...panes);
    };
    // the Monitoring page is three tabs: SNMP, Metrics and MCP (every card stays in the page, so a save reads both)
    const monitoringTabs = () => {
      const TABS = [
        ["SNMP", (() => { const c = section("SNMP", snmp.el); c.querySelector("h2").append(snmpPill); return c; })()],
        ["Metrics", section("Metrics", prom.el, h("p", { class: "muted small" },
          h("a", { href: "/api/metrics/dashboard.json", download: "dnsdir-grafana-dashboard.json" }, "Grafana dashboard example"), "\u00a0\u00a0-\u00a0\u00a0",
          h("a", { href: "/api/metrics/alerts.yml", download: "dnsdir-prometheus-alerts.yml" }, "Prometheus alert rules example")))],
        ["MCP", section("MCP", mcp.el, mcpWhere)],
      ];
      const panes = TABS.map(([, el]) => h("div", { role: "tabpanel" }, el));
      const buttons = TABS.map(([name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
      function show(i, focus) {
        state.monTab = i;
        refreshHelp();
        panes.forEach((p, j) => { p.hidden = j !== i; });
        buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
        if (focus) buttons[i].focus();
      }
      const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Monitoring settings" }, buttons);
      strip.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        show((state.monTab + d + TABS.length) % TABS.length, true);
      });
      show(state.monTab >= 0 && state.monTab < TABS.length ? state.monTab : 0);
      return h("div", {}, strip, ...panes);
    };
    // Syslog: the state of the connection is shown under the settings, with a button that sends a test message
    const syslogState = h("div", { class: "hint" });
    const syslogMsg = h("span", { class: "hint" });
    refreshSyslog = async () => {
      try {
        const st = (await api("GET", "/api/syslog")).data.status;
        clear(syslogState);
        if (!st.enabled) { syslogState.append("Forwarding is off."); return; }
        syslogState.append(pill(st.connected ? "connected" : "not connected", st.connected ? "ok tiny" : "bad tiny"),
          " " + st.protocol + " to " + st.address + " · " + st.sent + " sent, " + st.dropped + " dropped" + (st.last_error ? " · " + st.last_error : ""));
      } catch (_) { clear(syslogState); }
    };
    refreshSyslog();
    const syslogTest = h("button", { class: "btn", type: "button" }, "Send test message");
    syslogTest.addEventListener("click", async (ev) => {
      ev.stopPropagation(); // not a config edit
      clear(syslogMsg); syslogTest.disabled = true;
      try { await api("POST", "/api/syslog/test", {}); syslogMsg.textContent = "Delivered."; }
      catch (e) { if (e.message === "unauthenticated") throw e; syslogMsg.textContent = "Not delivered: " + (e.message || e); }
      syslogTest.disabled = false;
      refreshSyslog();
    });
    // DNS registration: what the last run did is shown under the settings, with buttons that run it now or take the records out
    const dnsState = h("div", { class: "hint" });
    const dnsMsg = h("span", { class: "hint" });
    refreshDNSReg = async () => {
      try {
        const st = (await api("GET", "/api/dnsreg")).data.status;
        clear(dnsState);
        if (!st.last_run) { dnsState.append(st.enabled ? "Registering shortly." : "Registration is off."); return; }
        const when = new Date(st.last_run).toLocaleString();
        dnsState.append(pill(st.failed ? "failed" : "ok", st.failed ? "bad tiny" : "ok tiny"),
          " " + (st.action === "remove" ? "Removal" : "Last check") + " " + when + " · " + st.existing + " right, " + st.updated + " updated" + (st.removed ? ", " + st.removed + " removed" : "") + ", " + st.failed + " failed" + (st.server ? " · server " + st.server : ""));
        const bad = (st.records || []).filter((x) => x.result === "failed").slice(0, 5);
        if (st.last_error && !bad.length) dnsState.append(h("div", {}, st.last_error));   // a run that failed before any record: the one error
        for (const r of bad) dnsState.append(h("div", {}, r.type + " " + r.name + ": " + (r.error || "failed")));
      } catch (_) { clear(dnsState); }
    };
    refreshDNSReg();
    const dnsBtn = (label, path, done) => {
      const b = h("button", { class: "btn", type: "button" }, label);
      b.addEventListener("click", async (ev) => {
        ev.stopPropagation(); // not a config edit
        if (path.endsWith("/remove") && b.dataset.sure !== "1") {   // a second click confirms
          b.dataset.sure = "1"; b.textContent = "Click again to remove";
          setTimeout(() => { b.dataset.sure = ""; b.textContent = label; }, 4000);
          return;
        }
        b.dataset.sure = ""; b.textContent = label;
        clear(dnsMsg); b.disabled = true; dnsMsg.textContent = "Working…";
        try { await api("POST", path, {}); dnsMsg.textContent = done; }
        catch (e) { if (e.message === "unauthenticated") throw e; dnsMsg.textContent = "Not done: " + (e.message || e); }
        b.disabled = false;
        refreshDNSReg();
      });
      return b;
    };
    // the Settings page is tabs (every card stays in the page, so a save reads all of them)
    const settingsTabs = () => {
      const TABS = [
        ["general", "General", h("div", {}, section("General", general.el), section("Neighbor discovery", lldp.el, h("p", { class: "f" }, lldpState)))],
        ["logs", "Logs", h("div", {}, section("Log level", logs.el),
          section("Syslog", syslog.el, h("div", { class: "toolbar" }, syslogTest, syslogMsg, syslogState),
            h("p", { class: "hint" }, "Every line the log shows is also sent to the server, from this node only: the setting is not copied to the other nodes. A server that is down never holds anything up; the newest messages wait in a queue and the oldest are dropped if it fills.")))],
        ["dns", "DNS", h("div", {}, section("DNS registration", dnsreg.el, h("div", { class: "toolbar" }, dnsBtn("Register now", "/api/dnsreg/now", "Checked."), dnsBtn("Remove records", "/api/dnsreg/remove", "Removed."), dnsMsg, dnsState),
          h("p", { class: "hint" }, "This node puts its own addresses into DNS: its first address of each family as its host name, every interface as host-interface, and a PTR record for each address. The names given to the gateways are registered too: a gateway's VIP FQDN holds its shared addresses and its Anycast FQDN its anycast addresses, each address with a PTR record back to its name (set them under Topology ▸ Edit gateway); the shared addresses are never registered under this node's own name. Register now and Remove records use the saved settings. Turning this off leaves the records where they are; Remove records takes them out (turn this off first, or the next check puts them back). The setting is not copied to the other nodes.")))],
        ["upgrades", "Upgrades", updatesCard() || section("Upgrades", h("p", { class: "hint" }, "The upgrade settings cannot be read right now."))],
        ["cluster", "Cluster", section("Cluster", cluster.el)],
      ];
      const panes = TABS.map(([, , el]) => h("div", { role: "tabpanel" }, el));
      const buttons = TABS.map(([, name], i) => h("button", { type: "button", role: "tab", class: "dtab", onclick: () => show(i) }, name));
      function show(i, focus) {
        state.settingsTab = TABS[i][0];
        refreshHelp();
        panes.forEach((p, j) => { p.hidden = j !== i; });
        buttons.forEach((b, j) => { b.setAttribute("aria-selected", j === i ? "true" : "false"); b.tabIndex = j === i ? 0 : -1; b.classList.toggle("on", j === i); });
        if (focus) buttons[i].focus();
      }
      const strip = h("div", { class: "dtabs", role: "tablist", "aria-label": "Settings" }, buttons);
      strip.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const cur = Math.max(0, TABS.findIndex((t) => t[0] === state.settingsTab));
        show((cur + d + TABS.length) % TABS.length, true);
      });
      show(Math.max(0, TABS.findIndex((t) => t[0] === state.settingsTab)));
      return h("div", {}, strip, ...panes);
    };
    // one card per tab; every tab stays in the page (the hidden ones are just not shown) so a save reads all of them
    const panels = [
      ["general", "Settings", settingsTabs()],
      ["groups", "Gateway groups", h("div", {}, groupsEl)],
      ["dns", "DNS", dnsTabs()],
      ["web", "Web GUI", webTabs()],
      ["sso", "SSO", section("Single sign-on",
        sso.el)],
      ["ldap", "LDAP", section("LDAP sign-in", ldap.el)],
      ["monitoring", "Monitoring", monitoringTabs()],
      ["alerts", "Alerts", section("Alerts", alerts.el)],
      ["backup", "Backup", backup.el],
    ];
    for (const [pid, , el] of panels) el.hidden = pid !== tab;
    const form = h("div", {}, ...panels.map((p) => p[2]));
    form.addEventListener("change", () => autosave());
    return form;
  }

  function draw() {
    clear(holder).append(renderForm(state.cfg));
  }

  async function load() {
    try {
      const c = await api("GET", "/api/cluster");
      state.clustered = !!(c.data.enabled && c.data.peers.length > 1);
    } catch (e) { if (e.message === "unauthenticated") throw e; }
    try { const u = (await api("GET", "/api/update")).data.intent; state.autoUpdate = !!u.auto_all; state.updateRepo = u.repo || ""; } catch (e) { if (e.message === "unauthenticated") throw e; state.autoUpdate = null; }
    const r = await api("GET", "/api/config");
    state.cfg = r.config;
    state.cfgInfo = r;
    clear(status);
    if (!r.exists) say("info", "No config file at " + r.path + " yet — the first change creates it.");
    draw();
  }

  // Saving is automatic: there is no Save or Apply button.  One save runs at a
  // time; an edit made while one is running triggers another straight after.
  let busy = false, again = false;
  async function autosave() {
    if (busy) { again = true; return; }
    busy = true;
    try { do { again = false; await save(); } while (again); } finally { busy = false; }
  }

  async function save() {
    let cfg;
    try { cfg = collect(); } catch (e) { say("bad", e.message); return; }
    const was = state.cfg && state.cfg.web ? state.cfg.web : {};
    if (cfg.web.listen !== was.listen &&
      !confirm("Change the GUI listen address to " + cfg.web.listen + "?\n\nThe GUI restarts and every session ends. If the address is wrong you will lose access to this page.")) {
      draw(); // put the old value back
      return;
    }
    try {
      const r = await api("PUT", "/api/config", { config: cfg });
      state.cfg = r.config;
      clear(status);
      state.cfgInfo.exists = true;
      setTimeout(() => refreshSNMP(), 1500);   // snmpd was (re)started by the save
      setTimeout(() => refreshDNSReg(), 6000); // and the DNS registration loop checks a few seconds after it starts
      setTimeout(() => refreshSyslog(), 800);  // so was the connection to the syslog server
      setTimeout(() => refreshLLDP(), 1500);   // and lldpd started or stopped
      setTimeout(() => refreshMCPWhere(), 4000); // /mcp on the gateway addresses follows the configuration every few seconds
    } catch (e) { if (e.message !== "unauthenticated") say("bad", "Not saved: " + e.message); }
  }

  return {
    mount(main) {
      status = h("div", { "aria-live": "polite" });
      holder = h("div", {});
      main.append(status, holder);
      load().catch((e) => { if (e.message !== "unauthenticated") say("bad", e.message); });
    },
  };
};
for (const id of ["general", "groups", "dns", "web", "sso", "ldap", "monitoring", "alerts", "backup"]) VIEWS["cfg_" + id] = makeConfigView(id);

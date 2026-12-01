// OSIRIS console: a client of the OSIRIS IDE API v1 (osiris-cli/docs/api/osiris-ide-api-v1.json).
// All data from the API is inserted with textContent; nothing is parsed as HTML.
"use strict";

const API_MAJOR = 1;
const ENDPOINTS = {
  meta: "GET /api/v1/meta",
  workspace: "GET /api/v1/workspace",
  examples: "GET /api/v1/examples",
  compile: "POST /api/v1/dnalang/compile",
  slice: "POST /api/v1/slice/run",
  organism: "POST /api/v1/organism/run",
  receipts: "GET /api/v1/governance/receipts",
  propose: "POST /api/v1/governance/github/propose",
  claims: "GET /api/v1/research/claims",
  experiments: "GET /api/v1/research/experiments",
};
const GATEWAY_OPS = ["repo.view", "branches.list", "commits.list", "pulls.list", "issues.list", "workflow_runs.list",
  "pr.create", "issue.create", "issue.comment", "identity"];

const $ = (id) => document.getElementById(id);

// Session token. The service never writes it into this page: static files are served without
// authentication and, on Android, every app shares the loopback interface. The operator pastes it
// from the service's token file; it is kept in sessionStorage (this tab and origin only) or, where
// storage is unavailable, in memory.
const TOKEN_KEY = "osiris-session-token";
let token = "";
try { token = sessionStorage.getItem(TOKEN_KEY) || ""; } catch { /* storage unavailable: memory only */ }
function setToken(value) {
  token = value;
  try { if (value) sessionStorage.setItem(TOKEN_KEY, value); else sessionStorage.removeItem(TOKEN_KEY); }
  catch { /* storage unavailable: memory only */ }
}
function askForToken() {
  $("token-gate").hidden = false;
  $("token-input").focus();
}

function el(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
    else if (k === "style") Object.assign(n.style, v);  // CSSOM, permitted by the CSP (inline style attrs are not)
    else n.setAttribute(k, v);
  }
  for (const c of children) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
function kv(dl, pairs) {
  clear(dl);
  for (const [k, v, cls] of pairs) dl.append(el("dt", { text: k }), el("dd", { text: v ?? "—", class: cls || "" }));
}
function short(h, n = 16) { return typeof h === "string" ? h.replace(/^sha256:/, "").slice(0, n) : "—"; }
function fmt(x, d = 4) { return typeof x === "number" ? (Math.abs(x) < 1e-4 && x !== 0 ? x.toExponential(2) : x.toFixed(d)) : (x ?? "—"); }

async function api(name, body) {
  if (!token) { askForToken(); throw new Error("TOKEN_REQUIRED: paste the session token to connect"); }
  const [method, path] = ENDPOINTS[name].split(" ");
  const init = { method, headers: { "X-OSIRIS-Token": token } };
  if (method === "POST") { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body || {}); }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({ error: { kind: "BAD_RESPONSE", message: `HTTP ${res.status}` } }));
  // A wrong or stale token (the service makes a new one each time it starts): forget it and ask again.
  if (res.status === 401 && data.error?.kind === "TOKEN_REQUIRED") { setToken(""); askForToken(); }
  if (!res.ok || data.error) throw new Error(`${data.error?.kind || res.status}: ${data.error?.message || ""}`);
  return data;
}

async function busy(button, fn) {
  button.disabled = true;
  try { await fn(); } catch (e) { flash(e.message); } finally { button.disabled = false; }
}
function flash(msg) { const c = $("conn"); c.textContent = msg; c.className = "conn bad"; }

// ── tabs ──
const loaders = {};
for (const b of document.querySelectorAll(".tabs button")) {
  b.addEventListener("click", () => {
    for (const o of document.querySelectorAll(".tabs button")) o.setAttribute("aria-selected", String(o === b));
    for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== `tab-${b.dataset.tab}`;
    loaders[b.dataset.tab]?.().catch((e) => flash(e.message));
  });
}

// ── workspace ──
let ecosystem = [];
loaders.workspace = async () => {
  const w = await api("workspace");
  const g = w.github;
  kv($("gh-identity"), [
    ["Authenticated", g.authenticated ? "yes" : `no (${g.error || "unknown"})`, g.authenticated ? "" : "bad"],
    ["Login (from API)", g.login], ["Policy expects", g.expected_login],
    ["Identity matches", g.identity_matches ? "yes" : "NO", g.identity_matches ? "" : "bad"],
    ["Writes enabled", g.writes_enabled ? "yes" : "no (policy)"], ["Policy", g.policy_version],
  ]);
  const gates = clear($("gh-gates"));
  for (const [k, v] of Object.entries(g.security_gates || {})) {
    gates.append(el("li", {}, el("span", { class: `badge ${v === "PASSED" ? "ok" : "bad"}`, text: v }), " ", k));
  }
  const lb = clear($("local-repos").tBodies[0]);
  for (const r of w.local) {
    lb.append(el("tr", {}, el("td", { text: r.name }), el("td", { text: r.present ? r.branch : "absent" }),
      el("td", { class: "mono", text: r.head || "" }), el("td", { text: r.commits_ahead_of_main ?? "" }),
      el("td", { text: r.present ? (r.push_enabled ? "enabled" : "disabled") : "" }), el("td", { text: r.last_commit || "" })));
  }
  ecosystem = w.repositories;
  const rb = clear($("remote-repos").tBodies[0]);
  for (const r of w.repositories) {
    rb.append(el("tr", {}, el("td", { class: "mono", text: r.repository }), el("td", { text: r.viewer_permission || "" }),
      el("td", { text: r.default_branch || "" }), el("td", { text: (r.pushed_at || "").slice(0, 16) }),
      el("td", { text: r.ok ? "ok" : `${r.error}: ${r.reason || ""}` })));
  }
  fillRepoSelect();
};

// ── editor ──
let examples = [];
loaders.editor = async () => {
  if (examples.length) return;
  examples = (await api("examples")).examples;
  const sel = clear($("example"));
  examples.forEach((x, i) => sel.append(el("option", { value: String(i), text: x.name })));
  if (examples.length) $("source").value = examples[0].source;
};
$("example").addEventListener("change", () => { $("source").value = examples[+$("example").value]?.source || ""; });

function showCompile(c) {
  const d = clear($("diagnostics"));
  for (const e of c.diagnostics.errors) d.append(el("li", { class: "error", text: `${e.line ? `${e.line}:${e.column} ` : ""}[${e.stage}] ${e.message}` }));
  for (const w of c.diagnostics.warnings) d.append(el("li", { class: "warning", text: `[${w.stage}] ${w.message}` }));
  if (c.ok && !c.diagnostics.errors.length) d.prepend(el("li", { class: "ok", text: `compiled ${c.organism?.name}: no errors` }));
  const ci = c.circuit;
  kv($("circuit"), ci ? [["Organism", c.organism?.name], ["Qubits / cbits", `${ci.n_qubits} / ${ci.n_cbits}`],
    ["Ops / depth / 2q", `${ci.ops} / ${ci.depth} / ${ci.two_qubit}`], ["Circuit sha256", short(ci.sha256, 24)],
    ["Source sha256", short(c.source_sha256, 24)]] : [["Circuit", "not produced"]]);
  $("qasm").textContent = ci?.qasm3 || "";
}

$("btn-compile").addEventListener("click", (ev) => busy(ev.target, async () => {
  showCompile(await api("compile", { source: $("source").value }));
}));

$("btn-run").addEventListener("click", (ev) => busy(ev.target, async () => {
  const r = await api("slice", { source: $("source").value, shots: +$("shots").value, seed: +$("seed").value });
  showCompile(r.compile);
  const st = clear($("stages"));
  for (const s of r.stages) st.append(el("li", { class: s.status, text: `${s.name} ${s.status}${s.ms != null ? ` · ${s.ms} ms` : ""}`, title: s.error || "" }));
  st.append(el("li", { text: `status ${r.status}` }));
  const claim = $("claim");
  claim.hidden = !r.claim;
  if (r.claim) {
    claim.className = `claim ${r.claim.category}`;
    clear(claim).append(el("strong", { text: r.claim.category }), el("div", { text: r.claim.statement }),
      el("div", { class: "muted small", text: r.claim.not_claimed }));
  }
  const bars = clear($("bars"));
  const counts = r.simulation?.counts || {};
  const exact = r.evaluation?.exact_distribution || {};
  const total = r.simulation?.shots || 1;
  const keys = [...new Set([...Object.keys(counts), ...Object.keys(exact)])].sort();
  for (const k of keys.slice(0, 64)) {
    const p = (counts[k] || 0) / total;
    const bar = el("div", { class: "bar" }, el("div", { class: "emp", style: { width: `${(p * 100).toFixed(2)}%` } }));
    if (exact[k] != null) bar.append(el("div", { class: "exact", style: { left: `calc(${(exact[k] * 100).toFixed(2)}% - 1px)` }, title: `exact ${fmt(exact[k])}` }));
    bars.append(el("span", { class: "mono", text: k }), bar, el("span", { class: "mono", text: `${counts[k] || 0}` }));
  }
  const ev2 = r.evaluation || {};
  kv($("evaluation"), r.evaluation ? [["Backend", r.simulation.backend], ["Shots / seed", `${r.simulation.shots} / ${r.simulation.seed}`],
    ["Exact distribution", ev2.exact_available ? "available (statevector)" : "not available"],
    ["TVD to exact", fmt(ev2.tvd)], ["Bound (p99, multinomial)", fmt(ev2.tvd_bound_p99)],
    ["Consistent with exact", ev2.consistent_with_exact == null ? "—" : (ev2.consistent_with_exact ? "yes" : "NO")],
    ["Classical fidelity", fmt(ev2.classical_fidelity, 6)],
    ["95% bootstrap CI", ev2.classical_fidelity_ci95 ? ev2.classical_fidelity_ci95.map((x) => fmt(x, 6)).join(" – ") : "—"]]
    : [["Evaluation", "not run"]]);
  const g = r.governance;
  kv($("gov-summary"), g ? [["Authority", g.authority], ["All metrics matched", g.all_matched ? "yes" : "NO", g.all_matched ? "" : "bad"],
    ["Epistemic status", g.epistemic_status], ["Evidence class", g.evidence_class], ["Raw payload sha256", short(g.raw_payload_sha256, 24)],
    ["Admission", r.admission ? `${r.admission.mode} (${r.admission.authority})` : "—"]] : [["Governance", "not reached"]]);
  const vb = clear($("verification").tBodies[0]);
  for (const v of g?.verification || []) {
    vb.append(el("tr", {}, el("td", { class: "mono", text: v.metric }), el("td", { class: "mono", text: fmt(v.claimed, 6) }),
      el("td", { class: "mono", text: fmt(v.recomputed, 6) }), el("td", {}, el("span", { class: `badge ${v.matched ? "ok" : "bad"}`, text: v.matched ? "match" : "MISMATCH" }))));
  }
  kv($("receipt"), r.receipt ? [["Kind", r.receipt.kind], ["Hash", short(r.receipt.hash, 32)], ["Previous", short(r.receipt.prev, 32)],
    ["Chain valid", r.receipt.chain_valid ? "yes" : "NO", r.receipt.chain_valid ? "" : "bad"], ["Run", r.run_id]]
    : [["Receipt", r.status === "REJECTED" ? "none (nothing executed)" : "—"]]);
}));

// ── organism ──
loaders.organism = async () => {};
$("btn-organism").addEventListener("click", (ev) => busy(ev.target, async () => {
  const r = await api("organism", { ticks: +$("org-ticks").value, seed: +$("org-seed").value, burst_prob: +$("org-burst").value });
  const s = r.summary;
  kv($("org-summary"), [["Engine", r.engine], ["Status", s.status], ["Ticks", s.ticks], ["Repairs", s.repairs],
    ["Mutations", s.mutations], ["Phase resets", s.phase_resets], ["Mean entropy (bits)", fmt(s.mean_entropy)],
    ["Mean noise", fmt(s.mean_noise)], ["Coherence σ", fmt(s.coherence_std)],
    ["Audit chain valid", s.audit_chain_valid ? "yes" : "NO", s.audit_chain_valid ? "" : "bad"],
    ["Audit head", short(s.audit_head, 24)], ["Genome fingerprint", short(s.genome_fingerprint, 24)]]);
  drawSeries($("org-chart"), r.series);
}));

function drawSeries(host, series) {
  const NS = "http://www.w3.org/2000/svg";
  const W = 600, H = 220, pad = 24;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "coherence and noise rate per tick");
  const line = (key, color) => {
    const vals = series.map((p) => p[key]).filter((v) => typeof v === "number");
    if (!vals.length) return;
    const xs = (i) => pad + (i * (W - 2 * pad)) / Math.max(1, series.length - 1);
    const ys = (v) => H - pad - v * (H - 2 * pad);
    const pts = series.map((p, i) => `${xs(i).toFixed(1)},${ys(Math.max(0, Math.min(1, p[key] ?? 0))).toFixed(1)}`).join(" ");
    const pl = document.createElementNS(NS, "polyline");
    pl.setAttribute("points", pts); pl.setAttribute("fill", "none"); pl.setAttribute("stroke", color); pl.setAttribute("stroke-width", "1.5");
    svg.append(pl);
  };
  const css = getComputedStyle(document.documentElement);
  for (const y of [0, 0.5, 1]) {
    const g = document.createElementNS(NS, "line");
    const yy = H - pad - y * (H - 2 * pad);
    g.setAttribute("x1", pad); g.setAttribute("x2", W - pad); g.setAttribute("y1", yy); g.setAttribute("y2", yy);
    g.setAttribute("stroke", css.getPropertyValue("--line")); svg.append(g);
    const t = document.createElementNS(NS, "text"); t.setAttribute("x", 2); t.setAttribute("y", yy + 4);
    t.setAttribute("font-size", "10"); t.setAttribute("fill", css.getPropertyValue("--muted")); t.textContent = String(y); svg.append(t);
  }
  line("coherence", css.getPropertyValue("--bar1"));
  line("noise_rate", css.getPropertyValue("--warn"));
  clear(host).append(svg);
}

// ── governance ──
function fillRepoSelect() {
  const sel = clear($("gov-repo"));
  for (const r of ecosystem) sel.append(el("option", { value: r.repository, text: r.repository }));
}
(() => { const s = $("gov-op"); for (const o of GATEWAY_OPS) s.append(el("option", { value: o, text: o })); })();
$("gov-op").addEventListener("change", () => {
  const tpl = { "pr.create": { title: "", head: "", base: "main", body: "", draft: true }, "issue.create": { title: "", body: "" },
    "issue.comment": { number: 1, body: "" }, "commits.list": { limit: 10 } }[$("gov-op").value] || {};
  $("gov-args").value = JSON.stringify(tpl, null, 2);
});

loaders.governance = async () => {
  if (!ecosystem.length) await loaders.workspace();
  const r = await api("receipts");
  kv($("chains"), [["Slice chain", `${r.slice.count} rows · ${r.slice.chain_valid ? "valid" : "BROKEN"}`, r.slice.chain_valid ? "" : "bad"],
    ["GitHub chain", `${r.github.count} rows · ${r.github.chain_valid === false ? "BROKEN" : "valid"}`, r.github.chain_valid === false ? "bad" : ""]]);
  const tb = clear($("receipts").tBodies[0]);
  const rows = [...r.slice.rows.map((x) => ["slice", x]), ...r.github.rows.map((x) => ["github", x])]
    .sort((a, b) => (a[1].ts < b[1].ts ? 1 : -1));
  for (const [chain, x] of rows.slice(0, 80)) {
    const subj = x.payload?.run_id || x.payload?.plan?.endpoint || x.payload?.repository || x.payload?.decision?.repository || "";
    tb.append(el("tr", {}, el("td", { text: chain }), el("td", { text: x.ts }), el("td", { class: "mono", text: x.kind }),
      el("td", { class: "mono", text: subj }), el("td", { class: "mono", text: short(x.hash) })));
  }
};

$("btn-propose").addEventListener("click", (ev) => busy(ev.target, async () => {
  let args;
  try { args = JSON.parse($("gov-args").value || "{}"); } catch { throw new Error("INVALID_INPUT: arguments are not valid JSON"); }
  const op = $("gov-op").value;
  const r = await api("propose", { op, repo: op === "identity" ? null : $("gov-repo").value, args });
  const d = r.decision;
  const box = $("gov-decision");
  box.className = `decision ${d.decision}`;
  box.textContent = `${d.decision}${r.is_write ? " · write" : " · read"}${d.requires_grant ? " · SYS-021 grant required" : ""}`;
  kv($("gov-decision-kv"), [["Capability", d.capability], ["Repository", d.repository || "(account)"], ["Proposal sha256", short(d.proposal_sha256, 32)],
    ["Decision sha256", short(d.decision_sha256, 32)], ["Policy", `${d.policy_version} · ${short(d.policy_sha256)}`],
    ["Dry run", r.dry_run ? r.dry_run.status : "n/a (read)"], ["Execution", r.execution || (r.is_write ? "" : "reads run through the gateway")]]);
  const ul = clear($("gov-reasons"));
  for (const reason of d.reasons) ul.append(el("li", { class: "error", text: reason }));
  if (!d.reasons.length) ul.append(el("li", { class: "ok", text: "no policy objections" }));
  await loaders.governance();
}));

// ── research ──
let claims = [];
loaders.research = async () => {
  const ex = await api("experiments");
  const tb = clear($("experiments").tBodies[0]);
  for (const x of [...ex.runs].reverse()) {
    tb.append(el("tr", {}, el("td", { text: x.ts }), el("td", { class: "mono", text: x.run_id }),
      el("td", {}, el("span", { class: "badge sim", text: x.evidence_class || "?" })), el("td", { class: "mono", text: short(x.circuit_sha256) }),
      el("td", { text: x.shots ?? "" }), el("td", { class: "mono", text: fmt(x.tvd) }),
      el("td", { text: x.claim_category || (x.failed_stage ? `FAILED at ${x.failed_stage}` : "") })));
  }
  if (!claims.length) {
    const c = await api("claims");
    claims = c.claims;
    const f = $("claim-filter");
    for (const s of [...new Set(claims.map((x) => x.standing))].sort()) f.append(el("option", { value: s, text: s }));
  }
  renderClaims();
};
function renderClaims() {
  const want = $("claim-filter").value;
  const tb = clear($("claims").tBodies[0]);
  const shown = claims.filter((c) => !want || c.standing === want);
  for (const c of shown) {
    const cls = c.standing === "legit" ? "ok" : c.standing === "undetermined" ? "warn" : "bad";
    tb.append(el("tr", {}, el("td", { class: "mono", text: c.id }), el("td", {}, el("span", { class: `badge ${cls}`, text: c.standing })),
      el("td", { text: c.statement }), el("td", { class: "small", text: c.finding })));
  }
  $("claim-count").textContent = `${shown.length} of ${claims.length}`;
}
$("claim-filter").addEventListener("change", renderClaims);

// ── boot ──
let deepLinkDone = false;
async function boot() {
  if (!token) {
    $("conn").textContent = "session token required";
    $("conn").className = "conn bad";
    askForToken();
    return;
  }
  try {
    const m = await api("meta");
    if (+m.api_version.split(".")[0] !== API_MAJOR) throw new Error(`API ${m.api_version} is not compatible with console v${API_MAJOR}`);
    $("token-gate").hidden = true;
    $("conn").textContent = `API ${m.api_version} · local`;
    $("conn").className = "conn ok";
    await loaders.workspace();
    if (deepLinkDone) return;  // after re-entering a token, do not press a run button a second time
    deepLinkDone = true;
    // Deep links: #editor, #research, ... select a panel; "#editor:run" / "#organism:run" also press its run button.
    const [tab, action] = location.hash.slice(1).split(":");
    const btn = document.querySelector(`.tabs button[data-tab="${CSS.escape(tab || "")}"]`);
    if (btn) {
      btn.click();
      await loaders[tab]?.();
      if (action === "run") ({ editor: $("btn-run"), organism: $("btn-organism") })[tab]?.click();
    }
  } catch (e) { flash(e.message); }
}

$("token-form").addEventListener("submit", (ev) => {
  ev.preventDefault();  // never navigate: the CSP has form-action 'none', and the input has no name to submit
  const value = $("token-input").value.trim();
  $("token-input").value = "";
  if (!value) return;
  setToken(value);
  $("token-gate").hidden = true;
  boot();
});

boot();

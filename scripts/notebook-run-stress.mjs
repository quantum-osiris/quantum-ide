// Run-path stress for the OSIRIS Notebook (B9 investigation). Same browser and stack as notebook-browser-acceptance.mjs.
//
//   node scripts/notebook-run-stress.mjs --base http://127.0.0.1:3102 --outbox <stack>/outbox.log --chrome <launcher> --out <dir> [--reps 4]
//
// Contract checked for every activation: one accepted activation leads to exactly one visible terminal outcome on
// the cell (result, explicit refusal, or actionable error / "outcome unknown"), tied to that activation by the page's
// trace id; a refused activation (a run already in progress) is shown as refused and starts nothing; the number of new
// receipts for the cell is exactly what the scenario implies. There are no retries and no sleeps standing in for a
// condition: every wait is for an observable state, with a deadline, and a missed deadline is a failure.
// INJECTED conditions (labelled in the output): response delays and a dropped response, applied at the RESPONSE stage
// so the request really reached the server; a save delay. Sign-in codes are typed, never printed or captured.
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d }
const ONLY = arg("only", "") ? new Set(arg("only").split(",")) : null
const BASE = arg("base", "http://127.0.0.1:3102"), OUTBOX = arg("outbox"), CHROME = arg("chrome"), OUT = arg("out"), REPS = Number(arg("reps", "4"))
if (!OUTBOX || !CHROME || !OUT) { console.error("need --outbox, --chrome and --out"); process.exit(2) }
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "osiris-nb-stress-"))
const chrome = spawn(CHROME, ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--disable-gpu", "--no-first-run", "--window-size=1366,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
const wsUrl = await new Promise((res, rej) => {
  let buf = ""; const t = setTimeout(() => rej(new Error("browser did not start")), 30000)
  chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]) } })
  chrome.on("exit", (c, sig) => rej(new Error(`browser exited ${c ?? sig}: ${buf.slice(-400)}`)))
})
const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener("open", r, { once: true }))
let seq = 0; const pending = new Map(); const listeners = []
ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result) } else for (const l of [...listeners]) l(m) })
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++seq; const t = setTimeout(() => { if (pending.delete(id)) rej(new Error(`CDP ${method} did not answer in 30 s`)) }, 30000)
  pending.set(id, { res: (v) => { clearTimeout(t); res(v) }, rej: (e) => { clearTimeout(t); rej(e) } }); ws.send(JSON.stringify({ id, method, params, sessionId }))
})
const version = await send("Browser.getVersion")
const { targetId } = await send("Target.createTarget", { url: "about:blank" })
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
const s = (m, p) => send(m, p, sessionId)
await s("Page.enable"); await s("Runtime.enable")
// harness-side instrumentation: which element received each mouse press (so a missed click is classified, not guessed)
await s("Page.addScriptToEvaluateOnNewDocument", { source: `window.__harnessPresses = []; addEventListener("mousedown", (e) => { const t = e.target; window.__harnessPresses.push({ t: Math.round(performance.now()), tag: t.tagName, title: t.closest?.("button")?.getAttribute("title") ?? null, text: (t.closest?.("button")?.textContent ?? "").trim().slice(0, 20), disabled: !!t.closest?.("button")?.disabled }) }, true)` })
listeners.push((m) => { if (m.sessionId === sessionId && m.method === "Page.javascriptDialogOpening") s("Page.handleJavaScriptDialog", { accept: true }).catch(() => null) })
const ev = async (expr) => { const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`); return r.result.value }
const waitFor = async (expr, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await ev(expr); if (v) return v } catch { /* navigating */ } await sleep(50) } throw new Error(`timed out (${ms} ms) waiting for ${what}`) }
// a real click; reports what was under the pointer and whether it was disabled (a disabled control swallows the click)
async function click(finder, what) {
  const box = await ev(`new Promise((done) => { const e = ${finder}; if (!e) return done(null); e.scrollIntoView({ block: "center", behavior: "instant" })
    requestAnimationFrame(() => requestAnimationFrame(() => { const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y)
      done({ x, y, w: r.width, covered: hit && !e.contains(hit) && !hit.contains(e), disabled: !!e.disabled }) })) })`)
  if (!box || !box.w) throw new Error(`no visible element: ${what}`)
  if (box.covered) throw new Error(`${what} is covered`)
  const before = await ev(`(window.__harnessPresses ?? []).length`)
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await s("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 })
  box.press = await ev(`(window.__harnessPresses ?? [])[${before}] ?? null`)
  return box
}
const typeInto = async (finder, text) => { await click(finder, "field"); await ev(`(() => { const e = ${finder}; e.focus(); e.select?.() })()`); await s("Input.insertText", { text }) }
const key = async (k, mods, code, vk) => { await s("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, modifiers: mods, windowsVirtualKeyCode: vk }); if (k === "Enter") await s("Input.dispatchKeyEvent", { type: "char", key: k, text: "\r", modifiers: mods }); await s("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers: mods, windowsVirtualKeyCode: vk }) }
const api = (action, payload = {}) => ev(`fetch("/api/osiris/editor", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(${JSON.stringify({ action, ...payload })}) }).then((r) => r.json())`)
const byText = (t) => `[...document.querySelectorAll("button")].find((e) => e.textContent.trim() === ${JSON.stringify(t)} && e.offsetParent !== null)`
const cells = `[...document.querySelectorAll("section[aria-label^='Cell ']")]`
const cellBy = (marker) => `${cells}.find((c) => (c.querySelector("textarea")?.value ?? "").includes(${JSON.stringify(marker)}))`
const saveBadge = `[...document.querySelectorAll("div.sticky span, div.sticky div")].map((e) => e.textContent).find((t) => /· r\\d+/.test(t)) ?? ""`
const trace = () => ev(`window.__osirisNotebookTrace ?? []`)

// ── injected conditions (Fetch domain) ──
let inject = null   // { action, stage: "Request"|"Response", delay, drop }
await s("Fetch.enable", { patterns: [{ urlPattern: "*/api/osiris/editor*", requestStage: "Request" }, { urlPattern: "*/api/osiris/editor*", requestStage: "Response" }] })
listeners.push(async (m) => {
  if (m.sessionId !== sessionId || m.method !== "Fetch.requestPaused") return
  const p = m.params, response = p.responseStatusCode !== undefined
  let action = null; try { action = JSON.parse(p.request.postData ?? "{}").action } catch { /* GET */ }
  try {
    const inj = inject   // the scenario may clear inject while this request is held
    if (inj && action === inj.action && (inj.stage === "Response") === response) {
      if (inj.delay) await sleep(inj.delay)
      if (inj.drop) return void (await s("Fetch.failRequest", { requestId: p.requestId, errorReason: "ConnectionReset" }))
    }
    await s(response ? "Fetch.continueResponse" : "Fetch.continueRequest", { requestId: p.requestId })
  } catch { /* request gone (navigation) */ }
})

// ── sign in, project, notebook ──
const stamp = Date.now().toString(36), email = `stress-${stamp}@osiris.local`
await s("Page.navigate", { url: `${BASE}/dna-notebook` })
await waitFor(`document.body.innerText.includes("OSIRIS connected")`, 30000, "connected")
await typeInto(`document.querySelector('[aria-label="Email"]')`, email); await click(byText("Email me a code"), "request code")
await waitFor(`!!document.querySelector('[aria-label="Sign-in code"]')`, 15000, "code field")
let code = null; for (let i = 0; i < 40 && !code; i++) { code = readFileSync(OUTBOX, "utf8").trim().split("\n").filter((l) => l.includes(`to=${email} `)).at(-1)?.split("code=")[1]?.trim() ?? null; if (!code) await sleep(250) }
await typeInto(`document.querySelector('[aria-label="Sign-in code"]')`, code); code = null
await click(byText("Sign in"), "sign in"); await waitFor(`!!document.querySelector('[aria-label="Project"]')`, 15000, "signed in")
await typeInto(`document.querySelector('[aria-label="New project name"]')`, `stress ${stamp}`); await click(`document.querySelector('[title="Create project"]')`, "create project")
await waitFor(`document.body.innerText.includes("No notebooks in this project.")`, 15000, "project")
await typeInto(`document.querySelector('[aria-label="New notebook name"]')`, "stress"); await click(`document.querySelector('[title="Create notebook"]')`, "create notebook")
await waitFor(`${cells}.length === 2`, 15000, "notebook")
let projectId = await ev(`document.querySelector('[aria-label="Project"]').value`)
const fileId = (await api("files.list", { project_id: projectId })).files[0].id
const receiptsFor = async (cellId) => ((await api("runs.list", { file_id: fileId })).runs ?? []).filter((r) => r.source_binding?.cell_id === cellId).length
const cellIdOf = (finder) => ev(`(() => { const c = ${finder}; const k = ${cells}.indexOf(c); return k })()`)

// a fresh DNA-Lang cell with a unique marker comment, so every scenario has its own cell and its own receipts
const GOOD = (m) => `// ${m}\n` + readFileSync(new URL("../lib/osiris/editor-model.ts", import.meta.url), "utf8").match(/BELL_TEMPLATE = `([\s\S]*?)`/)[1]
const BROKEN = (m) => `// ${m}\norganism Broken { genome { nothing_here() @ [0]; } }`
async function newCell(src, marker) {
  const n0 = await ev(`${cells}.length`)
  await click(`[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "+ DNA-Lang").at(-1)`, "+ DNA-Lang")
  await waitFor(`${cells}.length === ${n0 + 1}`, 5000, "new cell")
  await typeInto(`${cells}[${n0}].querySelector("textarea")`, src)
  await waitFor(`!!${cellBy(marker)}`, 3000, "typed")
}
const storeCellId = async (marker) => {
  const nb = JSON.parse((await api("files.open", { file_id: fileId })).file.content)
  return nb.cells.find((c) => c.source.includes(marker))?.id ?? null
}
const runBtn = (marker) => `${cellBy(marker)}?.querySelector('[title="Run (Shift+Enter)"]')`
const outcome = (marker) => `(() => { const c = ${cellBy(marker)}; const b = c?.querySelector("[data-run-act]"); if (!b) return null
  const t = b.textContent.trim(); const terminal = !/^(Saving before run|Submitted)$/.test(t)
  return { act: b.getAttribute("data-run-act"), badge: t, terminal, msg: [...c.querySelectorAll('[role="status"]')].map((e) => e.textContent).join(" | ").slice(0, 220) } })()`

// after a reload the page does not restore the selected project; select it (scripted change event on the <select>), then open the notebook with a real click
async function reopen() {
  await waitFor(`!!document.querySelector('[aria-label="Project"] option[value="${projectId}"]')`, 20000, "project list")
  await ev(`(() => { const sel = document.querySelector('select[aria-label="Project"]'); sel.value = ${JSON.stringify(projectId)}; sel.dispatchEvent(new Event("change", { bubbles: true })) })()`)
  await waitFor(`[...document.querySelectorAll("aside li button")].some((b) => b.textContent.includes("stress"))`, 15000, "notebook list")
  await click(`[...document.querySelectorAll("aside li button")].find((b) => b.textContent.includes("stress"))`, "open")
  await waitFor(`/^Saved/.test(${saveBadge})`, 15000, "reopened")
}
const results = []
async function scenario(id, name, reps, injected, body) {
  if (ONLY && !ONLY.has(id)) return
  for (let r = 1; r <= reps; r++) {
    const marker = `${id}-r${r}-${stamp}`
    const t0 = (await trace()).length
    let ok = false, observed = "", extra = {}
    try { const o = await Promise.race([body(marker), sleep(150000).then(() => { throw new Error("scenario did not finish in 150 s") })]); ok = true; observed = o.observed; extra = o.extra ?? {} }
    catch (e) { observed = String(e.message ?? e).slice(0, 400); await s("Page.captureScreenshot", { format: "png" }).then(({ data }) => writeFileSync(join(OUT, `fail-${id}-r${r}.png`), Buffer.from(data, "base64"))).catch(() => null) }
    inject = null
    const tr = (await trace().catch(() => [])).slice(t0)
    results.push({ id, rep: r, name, injected, ok, observed, ...extra, trace: tr })
    console.log(`${ok ? "PASS" : "FAIL"} ${id} r${r} ${name}${injected ? ` [INJECTED: ${injected}]` : ""} — ${observed}`)
    // recover a sane page for the next repetition
    if (!ok || /reload|conflict/.test(id)) {
      await s("Page.navigate", { url: `${BASE}/dna-notebook` }).catch(() => null)
      await reopen().catch(() => null)
      const draft = await ev(`!!${byText("Discard")}`).catch(() => false); if (draft) await click(byText("Discard"), "discard draft").catch(() => null)
    }
  }
}
// wait for a terminal outcome for THIS activation (the act id comes from the trace, not from the DOM)
async function terminal(marker, actSince, ms = 90000) {
  const act = await waitFor(`(() => { const tr = (window.__osirisNotebookTrace ?? []).slice(${actSince}); const refused = new Set(tr.filter((e) => e.ev === "run.refused").map((e) => e.act)); return tr.filter((e) => e.ev === "run.activate" && !refused.has(e.act)).map((e) => e.act).at(-1) ?? null })()`, 5000, "accepted activation in trace")
    .catch(async () => { throw new Error(`no run activation reached the page; last presses: ${JSON.stringify(await ev("(window.__harnessPresses ?? []).slice(-3)"))}`) })
  const o = await waitFor(`(() => { const o = ${outcome(marker)}; return o && o.act === ${JSON.stringify(act)} && o.terminal ? o : null })()`, ms, `terminal outcome for ${act}`)
  return { act, ...o }
}

// S1: B9 replica — add a cell, type a broken source, click Run at once
await scenario("S1", "new cell, broken source, Run immediately after typing", REPS, null, async (m) => {
  await newCell(BROKEN(m), m); const t0 = (await trace()).length
  const b = await click(runBtn(m), "Run"); const o = await terminal(m, t0)
  if (!/Rejected before execution/.test(o.msg)) throw new Error(`unexpected outcome ${JSON.stringify(o)}`)
  const cid = await storeCellId(m); const n = await receiptsFor(cid)
  if (n !== 0) throw new Error(`receipts ${n}`)
  return { observed: `${o.act}: ${o.badge}; receipts 0; press landed on ${b.press?.tag}${b.press?.title ? `[${b.press.title}]` : ""}${b.press?.disabled ? " (disabled)" : ""}` }
})
// S2: edit a good cell and Run immediately
await scenario("S2", "good cell, Run immediately after typing", REPS, null, async (m) => {
  await newCell(GOOD(m), m); const t0 = (await trace()).length
  await click(runBtn(m), "Run"); const o = await terminal(m, t0)
  const n = await receiptsFor(await storeCellId(m)); if (o.badge !== "Succeeded" || n !== 1) throw new Error(`${JSON.stringify(o)} receipts ${n}`)
  return { observed: `${o.act}: ${o.badge}; receipts 1` }
})
// S3: Run while the autosave is in flight (save response held 1.5 s)
await scenario("S3", "Run while the autosave is in flight", REPS, "files.save response delayed 1500 ms", async (m) => {
  await newCell(GOOD(m), m); inject = { action: "files.save", stage: "Response", delay: 1500 }
  const t0 = (await trace()).length
  await waitFor(`(window.__osirisNotebookTrace ?? []).slice(${t0}).some((e) => e.ev === "save.request")`, 6000, "autosave started")
  await click(runBtn(m), "Run"); const o = await terminal(m, t0)
  const tr = (await trace()).slice(t0); const conflicts = tr.filter((e) => e.ev === "save.response" && e.status === "CONFLICT").length
  const n = await receiptsFor(await storeCellId(m)); if (o.badge !== "Succeeded" || n !== 1 || conflicts) throw new Error(`${JSON.stringify(o)} receipts ${n} self-conflicts ${conflicts}`)
  return { observed: `${o.act}: ${o.badge}; receipts 1; self-conflicts 0; saves ${tr.filter((e) => e.ev === "save.request").length}` }
})
// S4: explicit save, then Run
await scenario("S4", "explicit Save, then Run", REPS, null, async (m) => {
  await newCell(GOOD(m), m); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  const t0 = (await trace()).length; await click(runBtn(m), "Run"); const o = await terminal(m, t0)
  const n = await receiptsFor(await storeCellId(m)); if (o.badge !== "Succeeded" || n !== 1) throw new Error(`${JSON.stringify(o)} receipts ${n}`)
  return { observed: `${o.act}: ${o.badge}; receipts 1` }
})
// S5: Shift+Enter right after typing (focus stays in the cell)
await scenario("S5", "Shift+Enter right after typing", REPS, null, async (m) => {
  await newCell(GOOD(m), m); const t0 = (await trace()).length
  await key("Enter", 8, "Enter", 13); const o = await terminal(m, t0)
  const n = await receiptsFor(await storeCellId(m)); if (o.badge !== "Succeeded" || n !== 1) throw new Error(`${JSON.stringify(o)} receipts ${n}`)
  return { observed: `${o.act}: ${o.badge}; receipts 1` }
})
// S6: slow save — "Saving before run" must be visible meanwhile
await scenario("S6", "slow save: pending state visible", REPS, "files.save response delayed 4000 ms", async (m) => {
  await newCell(GOOD(m), m); inject = { action: "files.save", stage: "Response", delay: 4000 }
  const t0 = (await trace()).length; await click(runBtn(m), "Run")
  const seen = await waitFor(`(() => { const o = ${outcome(m)}; return o && o.badge === "Saving before run" ? o.badge : null })()`, 3000, "Saving before run")
  const o = await terminal(m, t0); const n = await receiptsFor(await storeCellId(m))
  if (o.badge !== "Succeeded" || n !== 1) throw new Error(`${JSON.stringify(o)} receipts ${n}`)
  return { observed: `saw "${seen}", then ${o.act}: ${o.badge}; receipts 1` }
})
// S7: slow run — "Submitted" visible meanwhile
await scenario("S7", "slow run response: submitted state visible", REPS, "notebook.run response delayed 4000 ms", async (m) => {
  await newCell(GOOD(m), m); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  inject = { action: "notebook.run", stage: "Response", delay: 4000 }
  const t0 = (await trace()).length; await click(runBtn(m), "Run")
  const seen = await waitFor(`(() => { const o = ${outcome(m)}; return o && o.badge === "Submitted" ? o.badge : null })()`, 5000, "Submitted")
  const o = await terminal(m, t0); const n = await receiptsFor(await storeCellId(m))
  if (o.badge !== "Succeeded" || n !== 1) throw new Error(`${JSON.stringify(o)} receipts ${n}`)
  return { observed: `saw "${seen}", then ${o.act}: ${o.badge}; receipts 1` }
})
// S8: double click — exactly one run; the second activation is refused visibly or swallowed by the disabled button
await scenario("S8", "double click on Run", REPS, "notebook.run response delayed 1500 ms (keeps the run open)", async (m) => {
  await newCell(GOOD(m), m); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  inject = { action: "notebook.run", stage: "Response", delay: 1500 }
  const t0 = (await trace()).length; const b1 = await click(runBtn(m), "Run 1"); const b2 = await click(runBtn(m), "Run 2")
  const o = await terminal(m, t0); await sleep(0)
  const tr = (await trace()).slice(t0); const acts = tr.filter((e) => e.ev === "run.activate").length, refused = tr.filter((e) => e.ev === "run.refused").length, requests = tr.filter((e) => e.ev === "run.request").length
  const n = await receiptsFor(await storeCellId(m))
  const second = b2.disabled ? "second click hit a disabled Run (no activation)" : `second activation refused (${refused})`
  if (o.badge !== "Succeeded" || n !== 1 || requests !== 1 || (!b2.disabled && refused !== 1)) throw new Error(`${JSON.stringify(o)} receipts ${n} acts ${acts} refused ${refused} requests ${requests} b2.disabled ${b2.disabled}`)
  return { observed: `${o.act}: ${o.badge}; run requests 1; receipts 1; ${second}` }
})
// S9: Shift+Enter three times fast
await scenario("S9", "Shift+Enter three times fast", REPS, "notebook.run response delayed 1500 ms", async (m) => {
  await newCell(GOOD(m), m); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  await ev(`${cellBy(m)}.querySelector("textarea").focus()`); inject = { action: "notebook.run", stage: "Response", delay: 1500 }
  const t0 = (await trace()).length; for (let k = 0; k < 3; k++) await key("Enter", 8, "Enter", 13)
  const o = await terminal(m, t0)
  const tr = (await trace()).slice(t0); const refused = tr.filter((e) => e.ev === "run.refused").length, requests = tr.filter((e) => e.ev === "run.request").length
  const notice = await ev(`[...document.querySelectorAll('[role="status"]')].map((e) => e.textContent).find((t) => t.includes("already in progress")) ?? null`)
  const n = await receiptsFor(await storeCellId(m))
  if (requests !== 1 || refused !== 2 || n !== 1 || !notice) throw new Error(`requests ${requests} refused ${refused} receipts ${n} notice ${notice}`)
  return { observed: `run requests 1; refused 2 with notice "${notice.replace(/Dismiss$/, "")}"; receipts 1` }
})
// S10: conflict — someone else saved; Run must not run and must say why
await scenario("S10-conflict", "Run when the store moved on (conflict)", REPS, null, async (m) => {
  await newCell(GOOD(m), m); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  const cur = (await api("files.open", { file_id: fileId })).file
  await api("files.save", { file_id: fileId, base_revision: cur.revision, content: cur.content + "\n" })
  await typeInto(`${cellBy(m)}.querySelector("textarea")`, GOOD(m) + "\n")
  const t0 = (await trace()).length; await click(runBtn(m), "Run"); const o = await terminal(m, t0)
  const n = await receiptsFor(await storeCellId(m))
  if (!/could not be saved first/.test(o.msg) || n !== 0) throw new Error(`${JSON.stringify(o)} receipts ${n}`)
  await click(byText("Reload stored version (discard mine)"), "reload stored")
  return { observed: `${o.act}: ${o.badge} — "${o.msg.slice(0, 90)}"; receipts 0` }
})
// S11: the response is lost after the run happened — must say "outcome unknown", and the run must be in history
await scenario("S11", "response dropped after the server ran it", REPS, "notebook.run response dropped (ConnectionReset)", async (m) => {
  await newCell(GOOD(m), m); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  const cid = await storeCellId(m); inject = { action: "notebook.run", stage: "Response", drop: true }
  const t0 = (await trace()).length; await click(runBtn(m), "Run"); const o = await terminal(m, t0)
  inject = null
  const n = await receiptsFor(cid)
  if (o.badge !== "Outcome unknown" || n !== 1) throw new Error(`${JSON.stringify(o)} receipts ${n}`)
  await click(byText("Try again"), "Try again"); await waitFor(`document.body.innerText.includes("OSIRIS connected")`, 15000, "reconnected")
  return { observed: `${o.act}: "${o.badge}"; the server did run it (receipts 1); reconnected` }
})
// S12: reload while the run response is held — after reopening, the run is recovered from receipts
await scenario("S12-reload", "reload while a run's response is in flight", REPS, "notebook.run response delayed 3000 ms, page reloaded meanwhile", async (m) => {
  await newCell(GOOD(m), m); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  const cid = await storeCellId(m); inject = { action: "notebook.run", stage: "Response", delay: 3000 }
  const t0 = (await trace()).length; await click(runBtn(m), "Run")
  await waitFor(`(window.__osirisNotebookTrace ?? []).slice(${t0}).some((e) => e.ev === "run.request")`, 10000, "run sent")
  await s("Page.reload"); inject = null
  // the new document: its trace has no run request yet (the trace lives in the window, so a reload empties it)
  await waitFor(`document.readyState === "complete" && !(window.__osirisNotebookTrace ?? []).some((e) => e.ev === "run.request")`, 20000, "fresh document after reload")
  await reopen()
  let n = 0; const end = Date.now() + 20000; while (Date.now() < end && (n = await receiptsFor(cid)) < 1) await sleep(250)
  const line = await waitFor(`(() => { const c = ${cellBy(m)}; return c && /Recovered from the receipt chain/.test(c.innerText) ? "recovered" : null })()`, 20000, "recovered result")
  if (n !== 1) throw new Error(`receipts ${n}`)
  return { observed: `after reload: ${line}; receipts 1 (no duplicate)` }
})

// S13: the B9 mechanism, deterministically. Cell A's run is held open; a new broken cell B is added and its Run clicked.
// Uses only press capture, the DOM and receipts, so it runs on builds with or without the page trace.
await scenario("S13-b9", "Run on a new cell while another cell's run is open (B9 mechanism)", REPS, "notebook.run response delayed 4000 ms for cell A", async (m) => {
  const a = `A-${m}`, b = `B-${m}`
  await newCell(GOOD(a), a); await click(`document.querySelector('[title="Save (Ctrl+S)"]')`, "Save"); await waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
  inject = { action: "notebook.run", stage: "Response", delay: 4000 }
  await click(runBtn(a), "Run A")
  await waitFor(`(() => { const o = ${outcome(a)}; return !!o && !o.terminal })() || ${runBtn(a)}?.disabled === true`, 5000, "A's run open")
  await newCell(BROKEN(b), b)
  const pressB = await click(runBtn(b), "Run B while A runs")
  // A finishes: Run is enabled again; at that moment B's state is final for the first press (nothing is pending for it)
  await waitFor(`(() => { const o = ${outcome(a)}; return !!o && o.terminal })()`, 30000, "A finished")
  inject = null
  const bText = await ev(`${cellBy(b)}.innerText`)
  const bOutcome = /Rejected before execution|did not run|could not be saved|Saving before run|Submitted|Running on|Not started: another run is in progress/.test(bText)
  const bReceipts = await receiptsFor(await storeCellId(b))
  // a disabled button receives no mouse events at all, so the press record is null and box.disabled tells
  const disabled = pressB.disabled || !!pressB.press?.disabled
  const first = `B's first press: Run was ${disabled ? "DISABLED" : "enabled"}${pressB.press ? "" : " (no mousedown reached the page)"}; B visible outcome: ${bOutcome ? JSON.stringify(bText.match(/Not started[^\n]*|Rejected[^\n]*/)?.[0] ?? "yes") : "NONE"}; B receipts ${bReceipts}`
  // the user's retry, once Run is enabled, gives the outcome
  await click(runBtn(b), "Run B again")
  await waitFor(`/Rejected before execution/.test(${cellBy(b)}.innerText)`, 30000, "B rejected")
  // contract: the press yields a visible outcome on B (an explicit refusal), and nothing ran for it
  if (!bOutcome || bReceipts !== 0) throw new Error(`silent inaction (the B9 symptom): ${first}`)
  return { observed: `${first}; second press -> Rejected`, extra: { pressB: { disabled, press: pressB.press } } }
})

const summary = { browser: version.product, base: BASE, at: new Date().toISOString(), reps: REPS, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
writeFileSync(join(OUT, "run-stress.json"), JSON.stringify(summary, null, 1) + "\n")
console.log(`\n${summary.passed} passed, ${summary.failed} failed (${REPS} repetitions per scenario) — ${version.product}`)
try { ws.close() } catch { /* ignore */ }
chrome.kill("SIGTERM"); await sleep(800); rmSync(profile, { recursive: true, force: true })
// exit explicitly: a lingering browser socket must not keep a finished run alive
process.exit(summary.failed ? 1 : 0)

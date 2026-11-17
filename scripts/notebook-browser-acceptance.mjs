// Browser acceptance for the OSIRIS Notebook (directive §4.5), driven through the Chrome DevTools Protocol.
//
//   node scripts/notebook-browser-acceptance.mjs --base http://127.0.0.1:3102 --outbox <stack>/outbox.log \
//        --chrome <launcher> --out <evidence dir> [--assist]
//
// Clicks and typing are real input events (Input.dispatchMouseEvent / insertText / dispatchKeyEvent) on the
// built page served by the isolated stack; the backend is the real OSIRIS service, compiler and Aer simulator.
// Four states cannot be produced on demand against a healthy local stack and are SIMULATED in the browser by
// request interception (Fetch domain), and are reported as such: network disconnect, simulator busy, AURA
// unavailable. B21b uses an offline AURA responder (real browser context, selection and diff). Nothing else is mocked.
// 32 scenarios: the 29 of the earlier 29-step harness plus B6b, B7b and B21b from 328e9fc's script; B22 needs --assist.
// Sign-in codes are read from the outbox and typed into the page; they are never printed, logged or captured
// (no screenshot is taken while a code is on screen). The browser runs with its sandbox ON and a fresh
// temporary profile that is deleted afterwards.
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync, existsSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d }
const BASE = arg("base", "http://127.0.0.1:3102"), OUTBOX = arg("outbox"), CHROME = arg("chrome"), OUT = arg("out")
const WITH_ASSIST = process.argv.includes("--assist")
if (!OUTBOX || !CHROME || !OUT) { console.error("need --outbox, --chrome and --out"); process.exit(2) }
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function record(id, name, ok, observed, kind = "real") {
  results.push({ id, name, ok, observed, kind })
  console.log(`${ok ? "PASS" : "FAIL"} ${id.padEnd(4)} ${name}${kind !== "real" ? ` [${kind}]` : ""}  — ${observed}`)
}

// ── browser ──
const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "osiris-nb-profile-"))
const downloads = join(profile, "downloads"); mkdirSync(downloads)
const chrome = spawn(CHROME, ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--disable-gpu",
  "--no-first-run", "--no-default-browser-check", "--window-size=1366,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
const wsUrl = await new Promise((res, rej) => {
  let buf = ""; const t = setTimeout(() => rej(new Error("browser did not start")), 30000)
  chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]) } })
  chrome.on("exit", (c, sig) => rej(new Error(`browser exited ${c ?? sig}: ${buf.slice(-800)}`)))
})
const ws = new WebSocket(wsUrl)
await new Promise((r) => ws.addEventListener("open", r, { once: true }))
let seq = 0; const pending = new Map(); const listeners = []
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result) }
  else for (const l of listeners) l(m)
})
// every protocol command has a deadline, so a hang is reported with the command that hung
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++seq
  const t = setTimeout(() => { if (pending.delete(id)) rej(new Error(`CDP ${method} did not answer in 30 s`)) }, 30000)
  pending.set(id, { res: (v) => { clearTimeout(t); res(v) }, rej: (e) => { clearTimeout(t); rej(e) } })
  ws.send(JSON.stringify({ id, method, params, sessionId }))
})
const version = await send("Browser.getVersion")

let frontTab = null
async function newPage(browserContextId) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank", ...(browserContextId ? { browserContextId } : {}) })
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
  const s = (m, p) => send(m, p, sessionId)
  await s("Page.enable"); await s("Runtime.enable"); await s("Accessibility.enable")
  // which element received each mouse press; written into failure diagnostics
  await s("Page.addScriptToEvaluateOnNewDocument", { source: `window.__harnessPresses = []; addEventListener("mousedown", (e) => { const t = e.target; window.__harnessPresses.push({ t: Math.round(performance.now()), tag: t.tagName, title: t.closest?.("button")?.getAttribute("title") ?? null, text: (t.closest?.("button")?.textContent ?? "").trim().slice(0, 20), disabled: !!t.closest?.("button")?.disabled }) }, true)` })
  const page = {
    sessionId, targetId, s, dialogs: [],
    async eval(expr) {
      const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
      return r.result.value
    },
    async waitFor(expr, ms = 20000, what = expr) {
      const end = Date.now() + ms
      while (Date.now() < end) { try { const v = await page.eval(expr); if (v) return v } catch { /* page navigating */ } await sleep(150) }
      throw new Error(`timed out waiting for ${what}`)
    },
    async goto(url) { await s("Page.navigate", { url }); await page.waitFor("document.readyState === 'complete'", 30000) },
    // real mouse click at the centre of the element matched by a page-side finder expression
    // headless Chromium does not run animation frames in a background tab, so act only on the front tab
    async front() { if (frontTab !== page) { await s("Page.bringToFront"); frontTab = page; await sleep(100) } },
    async click(finder, what = finder) {
      await page.front()
      // a press on a disabled control starts nothing (this is how B9 failed: Run was still disabled by the previous
      // step's run). Wait for the control to be enabled, with a deadline, and record that we waited.
      const t0 = Date.now()
      await page.waitFor(`(() => { const e = ${finder}; return !!e && !e.disabled })()`, 60000, `${what} enabled`)
      if (Date.now() - t0 > 250) console.log(`  · waited ${Date.now() - t0} ms for ${what} to be enabled`)
      // scroll instantly (the site sets smooth scrolling, which would move the target after we measured it),
      // then confirm the target itself is under the pointer: a covered control is a defect, not a click
      const box = await page.eval(`new Promise((done) => { const e = ${finder}; if (!e) return done(null); e.scrollIntoView({ block: "center", behavior: "instant" })
        requestAnimationFrame(() => requestAnimationFrame(() => { const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2
          const hit = document.elementFromPoint(x, y); done({ x, y, w: r.width, covered: hit && !e.contains(hit) && !hit.contains(e) ? (hit.tagName.toLowerCase() + "." + String(hit.className).split(" ").slice(0, 3).join(".")) : null }) })) })`)
      if (!box || !box.w) throw new Error(`no visible element: ${what}`)
      if (box.covered) throw new Error(`${what} is covered by ${box.covered} at its centre`)
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await s("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 })
    },
    // focus a field, select its contents, and type over it with real text input
    async type(finder, text) {
      await page.click(finder)
      await page.eval(`(() => { const e = ${finder}; e.focus(); e.select ? e.select() : null })()`)
      await s("Input.insertText", { text })
    },
    async key(key, mods = 0, code = key) {
      await page.front()
      const vk = { Tab: 9, Enter: 13, Escape: 27, s: 83 }[key] ?? 0
      await s("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, modifiers: mods, windowsVirtualKeyCode: vk })
      if (key === "Enter") await s("Input.dispatchKeyEvent", { type: "char", key, text: "\r", modifiers: mods })
      await s("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers: mods, windowsVirtualKeyCode: vk })
    },
    async shot(name) { const { data } = await s("Page.captureScreenshot", { format: "png" }); writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64")) },
    // same-origin call to the page's own server route, with the page's cookies (used to read back the store)
    api(action, payload = {}) { return page.eval(`fetch("/api/osiris/editor", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(${JSON.stringify({ action, ...payload })}) }).then((r) => r.json())`) },
  }
  // every dialog (confirm, beforeunload) is recorded and accepted, so a navigation never hangs on one
  listeners.push((m) => {
    if (m.sessionId !== sessionId || m.method !== "Page.javascriptDialogOpening") return
    page.dialogs.push({ type: m.params.type, message: m.params.message })
    s("Page.handleJavaScriptDialog", { accept: true }).catch(() => null)
  })
  return page
}

// page-side finders
const byLabel = (l) => `document.querySelector(${JSON.stringify(`[aria-label="${l}"]`)})`
const byTitle = (t) => `document.querySelector(${JSON.stringify(`[title="${t}"]`)})`
const byText = (t, scope = "document") => `[...${scope}.querySelectorAll("button, summary, a")].find((e) => e.textContent.trim() === ${JSON.stringify(t)} && e.offsetParent !== null)`
const cells = `[...document.querySelectorAll("section[aria-label^='Cell ']")]`
const cell = (i) => `${cells}[${i}]`
const inCell = (i, sel) => `${cell(i)}?.querySelector(${JSON.stringify(sel)})`
const bodyText = `document.body.innerText`
const saveBadge = `[...document.querySelectorAll("div.sticky span, div.sticky div")].map((e) => e.textContent).find((t) => /· r\\d+/.test(t)) ?? ""`

function latestCode(email) {
  const line = readFileSync(OUTBOX, "utf8").trim().split("\n").filter((l) => l.includes(`to=${email} `)).at(-1)
  return line ? line.split("code=")[1].trim() : null
}
async function signIn(page, email) {
  await page.goto(`${BASE}/dna-notebook`)
  await page.waitFor(`${bodyText}.includes("OSIRIS connected")`, 30000, "OSIRIS connected badge")
  await page.type(byLabel("Email"), email)
  await page.click(byText("Email me a code"))
  await page.waitFor(`!!${byLabel("Sign-in code")}`, 15000, "code field")
  let code = null
  for (let i = 0; i < 40 && !code; i++) { code = latestCode(email); if (!code) await sleep(250) }
  if (!code) throw new Error("no code in the outbox")
  await page.type(byLabel("Sign-in code"), code)
  await page.click(byText("Sign in"))
  await page.waitFor(`${bodyText}.includes(${JSON.stringify(email)}) && !!${byLabel("Project")}`, 15000, "signed-in sidebar")
}
const fileRows = `[...document.querySelectorAll("aside li button")].map((b) => b.textContent.trim())`

const stamp = Date.now().toString(36)
const emailA = `browser-a-${stamp}@osiris.local`, emailB = `browser-b-${stamp}@osiris.local`
const BROKEN = "organism Broken { genome { nothing_here() @ [0]; } }"
let A, A2, Bp
async function step(id, name, fn, kind = "real") {
  try {
    const obs = await Promise.race([fn(), sleep(240000).then(() => { throw new Error("step did not finish in 240 s") })])
    record(id, name, true, obs, kind)
  } catch (e) {
    record(id, name, false, String(e.message ?? e).slice(0, 400), kind)
    if (A && id !== "B1") {                                                    // never while a sign-in code is on screen
      await A.shot(`fail-${id}`).catch(() => null)
      const diag = await A.eval(`({ log: [...document.querySelectorAll("details ol li")].slice(-10).map((l) => l.textContent),
        badge: ${saveBadge}, disabledRun: [...document.querySelectorAll('[title="Run (Shift+Enter)"]')].map((b) => b.disabled),
        aura: [...document.querySelectorAll("section[aria-label^='Cell '] button")].filter((b) => b.textContent.trim() === "AURA").length,
        panels: document.querySelectorAll('[aria-label="AURA action"]').length,
        presses: (window.__harnessPresses ?? []).slice(-5), trace: (window.__osirisNotebookTrace ?? []).slice(-25) })`).catch((x) => ({ error: String(x) }))
      writeFileSync(join(OUT, `fail-${id}.json`), JSON.stringify(diag, null, 1))
    }
  }
}
const fileButton = (match, not) => `[...document.querySelectorAll("aside li button")].find((b) => b.textContent.includes(${JSON.stringify(match)})${not ? ` && !b.textContent.includes(${JSON.stringify(not)})` : ""})`
async function openNb(page, match, not) {
  if (await page.eval(`!!document.querySelector("aside") && getComputedStyle(document.querySelector("aside")).display === "none"`)) await page.click(byText("Projects and notebooks"))
  await page.waitFor(`!!${fileButton(match, not)}`, 15000, `sidebar entry ${match}`)
  await page.click(fileButton(match, not))
  await page.waitFor(`[...document.querySelectorAll("div.sticky button")].some((b) => b.textContent.includes(${JSON.stringify(match)})) && /^Saved/.test(${saveBadge})`, 15000, `${match} open`)
}
// a text cell renders as Markdown until double-clicked; make sure it is in edit mode, then type over it
async function editText(page, i, text) {
  if (!(await page.eval(`!!${cell(i)}.querySelector('textarea')`))) {
    await page.eval(`${cell(i)}.querySelector('div.px-3')?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`)
    await page.waitFor(`!!${cell(i)}.querySelector('textarea')`, 3000, "text cell in edit mode")
  }
  await page.type(`${cell(i)}.querySelector('textarea')`, text)
}
const renameInput = `document.querySelector("div.sticky form input")`

try {
  A = await newPage()
  await A.s("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads }).catch(() => send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads }))

  await step("B1", "sign in with the outbox code (code typed, never shown in evidence)", async () => {
    await signIn(A, emailA); return "signed in; e-mail shown in header; project selector present"
  })
  await step("B2", "empty states before any project or notebook", async () => {
    const t = await A.eval(bodyText)
    if (!t.includes("No projects yet")) throw new Error("no empty-project hint")
    return "‘No projects yet’ shown"
  })
  await step("B3", "create a project and a notebook from the sidebar", async () => {
    await A.type(byLabel("New project name"), `browser ${stamp}`); await A.click(byTitle("Create project"))
    await A.waitFor(`${bodyText}.includes("No notebooks in this project.")`, 15000, "notebook list")
    await A.type(byLabel("New notebook name"), "bell-browser"); await A.click(byTitle("Create notebook"))
    await A.waitFor(`${cells}.length === 2`, 15000, "two cells")
    return `opened with ${await A.eval(`${cells}.length`)} cells; badge "${await A.eval(saveBadge)}"`
  })
  await A.shot("desktop-notebook-opened")

  await step("B4", "add a text cell, type into it, autosave", async () => {
    await A.click(byText("+ Text"))
    await A.waitFor(`${cells}.length === 3`, 5000, "third cell")
    await A.type(`${cell(0)}.querySelector('textarea')`, "Browser note one")
    await A.waitFor(`/Unsaved changes/.test(${saveBadge})`, 3000, "unsaved badge")
    await A.waitFor(`/^Saved · r[2-9]/.test(${saveBadge})`, 12000, "autosave badge")
    return `badge went "Unsaved changes" → "${await A.eval(saveBadge)}" without pressing Save`
  })
  await step("B5", "undo and redo", async () => {
    await A.click(byTitle("Undo")); const afterUndo = await A.eval(`${cell(0)}.querySelector('textarea')?.value ?? ${cell(0)}.innerText`)
    await A.click(byTitle("Redo")); const afterRedo = await A.eval(`${cell(0)}.querySelector('textarea')?.value ?? ${cell(0)}.innerText`)
    if (afterRedo === afterUndo || !afterRedo.includes("Browser note one")) throw new Error(`undo "${afterUndo}" redo "${afterRedo}"`)
    return `undo → ${JSON.stringify(afterUndo.slice(0, 30))}; redo → ${JSON.stringify(afterRedo.slice(0, 30))}`
  })
  await step("B6", "reorder cells (move down, move up)", async () => {
    const order = () => A.eval(`${cells}.map((c) => (c.querySelector("textarea")?.value ?? c.innerText).trim().slice(0, 14))`)
    const before = await order()
    await A.click(`${cell(0)}.querySelector('[title="Move down"]')`); const mid = await order()
    await A.click(`${cell(1)}.querySelector('[title="Move up"]')`); const after = await order()
    if (JSON.stringify(mid) === JSON.stringify(before) || JSON.stringify(after) !== JSON.stringify(before)) throw new Error(`${JSON.stringify(before)} → ${JSON.stringify(mid)} → ${JSON.stringify(after)}`)
    return `${JSON.stringify(before)} → ${JSON.stringify(mid)} → back`
  })
  await step("B6b", "duplicate cell, undo/redo duplicate, and delete copy", async () => {
    const nBefore = await A.eval(`${cells}.length`)
    await A.click(`${cell(0)}.querySelector('[title="Duplicate cell"]')`)
    await A.waitFor(`${cells}.length === ${nBefore + 1}`, 5000, "duplicated cell")
    const copyText = await A.eval(`${cell(1)}.querySelector('textarea')?.value ?? ${cell(1)}.innerText`)
    if (!copyText.includes("Browser note one")) throw new Error(`duplicate content mismatch: ${copyText}`)
    await A.click(byTitle("Undo")); await A.waitFor(`${cells}.length === ${nBefore}`, 5000, "undo duplicate")
    await A.click(byTitle("Redo")); await A.waitFor(`${cells}.length === ${nBefore + 1}`, 5000, "redo duplicate")
    await A.click(`${cell(1)}.querySelector('[title="Delete cell"]')`)
    await A.waitFor(`${cells}.length === ${nBefore}`, 5000, "delete duplicated cell")
    return `cells ${nBefore} → ${nBefore + 1} → undo ${nBefore} → redo ${nBefore + 1} → deleted`
  })
  const dna = `${cells}.findIndex((c) => c.getAttribute("aria-label").includes("DNA-Lang"))`
  await step("B7", "text cells offer no Run control and show Markdown (not executable)", async () => {
    const n = await A.eval(`${cells}.filter((c) => c.getAttribute("aria-label").includes("text")).map((c) => [...c.querySelectorAll("button")].some((b) => b.textContent.trim() === "Run")).filter(Boolean).length`)
    const badged = await A.eval(`${cells}.filter((c) => c.getAttribute("aria-label").includes("text")).every((c) => c.innerText.includes("Markdown (not executable)"))`)
    if (n || !badged) throw new Error(`Run buttons=${n}, Markdown badged=${badged}`)
    return "no Run button on any text cell; Markdown (not executable) badge shown"
  })
  await step("B7b", "non-organism DNA-Lang template cells show Template (not executable) and gate Run/Shift+Enter", async () => {
    const n0 = await A.eval(`${cells}.length`)
    await A.click(`[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "+ DNA-Lang").at(-1)`, "last + DNA-Lang")
    await A.waitFor(`${cells}.length === ${n0 + 1}`, 5000, "new template cell")
    await A.type(`${cell(n0)}.querySelector('textarea')`, "SEQUENCE: ATGCGATCGATC")
    const hasTemplateBadge = await A.waitFor(`${cell(n0)}.innerText.includes("Template (not executable)")`, 5000, "Template badge")
    const hasRunBtn = await A.eval(`[...${cell(n0)}.querySelectorAll("button")].some((b) => b.textContent.trim() === "Run")`)
    await A.key("Enter", 8)
    await A.waitFor(`${bodyText}.includes("no compile or run request was made for it")`, 5000, "template refusal notice")
    if (await A.eval(`!!${byText("Dismiss notice")}`)) await A.click(byText("Dismiss notice"), "Dismiss notice")
    await A.click(`${cell(n0)}.querySelector('[title="Delete cell"]')`)
    if (!hasTemplateBadge || hasRunBtn) throw new Error(`badge=${hasTemplateBadge} hasRunBtn=${hasRunBtn}`)
    return "Template (not executable) badge shown; Run hidden; Shift+Enter refused before backend"
  })
  await step("B8", "run a DNA-Lang cell: running state, counts, provenance, receipt hash, correctness not claimed", async () => {
    const i = await A.eval(dna)
    await A.type(byLabel("Seed"), "7")
    await A.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    let sawRunning = false
    const end = Date.now() + 60000
    while (Date.now() < end) {
      const t = await A.eval(`${cell(i)}.innerText`)
      if (/Running on the OSIRIS simulator|Saving the notebook first|Submitted to OSIRIS/.test(t)) sawRunning = true
      // the provenance block shows placeholder rows ("Compiled —", "Not assessed") while the run is still pending,
      // so the run is over only when no pending phase is shown (B9 used to click into B8's still-open run)
      if (/Measurement counts|Compiled/.test(t) && /Not assessed/.test(t) && /sha256:[0-9a-f]{64}/.test(t) && !/Running on the OSIRIS simulator|Saving the notebook first|Submitted to OSIRIS/.test(t)) break
      await sleep(60)
    }
    const t = await A.eval(`${cell(i)}.innerText`)
    if (!/Not assessed/.test(t) || !/sha256:[0-9a-f]{64}/.test(t)) throw new Error("missing provenance or receipt hash")
    if (/\bverified\b|high[- ]fidelity|\bcorrect\b(?!\?)/i.test(t.replace(/Correct\?/g, "").replace(/not verified/gi, ""))) throw new Error("result text claims correctness")
    const prov = t.split("\n").filter((l) => /^(Compiled|Executed|Correct\?|Run|Receipt)$/.test(l.trim()) || /yes|Not assessed|shots|sha256:/.test(l)).slice(0, 8).join(" | ")
    return `${sawRunning ? "running message seen" : "running message NOT seen (run finished between polls)"}; ${prov}`
  })
  await A.shot("desktop-run-result")
  await step("B9", "a broken cell is rejected before execution and displays compiler diagnostics", async () => {
    const n0 = await A.eval(`${cells}.length`)
    await A.click(`[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === "+ DNA-Lang").at(-1)`, "last + DNA-Lang")
    await A.waitFor(`${cells}.length === ${n0 + 1}`, 5000, "new DNA cell")
    const i = n0
    await A.type(`${cell(i)}.querySelector('textarea')`, BROKEN)
    await A.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    await A.waitFor(`/Rejected before execution/.test(${cell(i)}.innerText)`, 60000, "rejection message")
      .catch(async (e) => { throw new Error(`${e.message}; cell shows: ${JSON.stringify((await A.eval(`${cell(i)}.innerText`)).slice(0, 300))}`) })
    const msg = (await A.eval(`${cell(i)}.innerText`)).split("\n").find((l) => /Rejected before execution/.test(l))
    // diagnostics are listed inline under the rejection, and in full under the cell's "diagnostics" tab
    const inline = await A.eval(`[...${cell(i)}.querySelectorAll("ul.text-destructive li")].map((l) => l.textContent)`)
    await A.click(byText("diagnostics", cell(i)), "diagnostics tab")
    const diag = await A.waitFor(`(${cell(i)}.innerText.match(/Diagnostics \\(([1-9]\\d*)\\)/i) ?? [])[1] ?? null`, 10000, "at least one compiler diagnostic in the diagnostics tab")  // the section title is CSS-uppercased; innerText follows it
    if (!inline.length) throw new Error(`no inline diagnostic under the rejection (tab lists ${diag})`)
    await A.click(`${cell(i)}.querySelector('[title="Delete cell"]')`)
    return `${msg}; inline: ${JSON.stringify(inline[0]).slice(0, 120)}; diagnostics tab lists ${diag}`
  })
  await step("B10", "second run, per-cell history and comparison", async () => {
    const i = await A.eval(dna)
    await A.type(byLabel("Seed"), "8")
    await A.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    await A.waitFor(`!/Running on the OSIRIS simulator|Saving the notebook first|Submitted to OSIRIS/.test(${cell(i)}.innerText) && /Not assessed/.test(${cell(i)}.innerText)`, 60000, "second result")
    await A.waitFor(`/history \\(2\\)/.test(${cell(i)}.innerText)`, 15000, "history (2)")
    await A.click(`[...${cell(i)}.querySelectorAll("button")].find((b) => b.textContent.startsWith("history"))`)
    const boxes = await A.eval(`${cell(i)}.querySelectorAll('input[aria-label^="compare "]').length`)
    await A.click(`${cell(i)}.querySelectorAll('input[aria-label^="compare "]')[0]`); await A.click(`${cell(i)}.querySelectorAll('input[aria-label^="compare "]')[1]`)
    const tvd = await A.waitFor(`(${cell(i)}.innerText.match(/Total variation distance[^\\n]*/) ?? [null])[0]`, 5000, "TVD line")
    return `${boxes} runs in history; ${tvd}`
  })
  await step("B11", "rename keeps the run history", async () => {
    await A.click(byTitle("Rename notebook"))
    await A.waitFor(`!!${renameInput}`, 5000, "rename field")
    const label = await A.eval(`${renameInput}.getAttribute("aria-label")`)
    await A.type(renameInput, "bell-renamed")
    await A.click(`[...document.querySelectorAll("div.sticky form button")].find((b) => b.textContent.trim() === "Rename")`, "Rename submit")
    await A.waitFor(`${bodyText}.includes("notebooks/bell-renamed.dnanb")`, 15000, "renamed path")
    const i = await A.eval(dna)
    const h = await A.eval(`(${cell(i)}.innerText.match(/history \\((\\d+)\\)/) ?? [])[1]`)
    if (h !== "2") throw new Error(`history after rename: ${h}`)
    return `path now notebooks/bell-renamed.dnanb; history (2) kept; rename field is labelled "${label}"`
  })
  await step("B12", "reload with unsaved work: warned, then offered back; session kept; results recovered from receipts", async () => {
    const ti = await A.eval(`${cells}.findIndex((c) => c.getAttribute("aria-label").includes("text"))`)
    await editText(A, ti, "typed just before reload")
    await A.waitFor(`/Unsaved/.test(${saveBadge})`, 3000, "unsaved")
    await sleep(700)                                        // the browser-side draft is written 0.5 s after the edit
    const d0 = A.dialogs.length
    await A.s("Page.reload"); await A.waitFor(`${bodyText}.includes(${JSON.stringify(emailA)})`, 30000, "still signed in")
    const prompt = A.dialogs.slice(d0).find((d) => d.type === "beforeunload")
    await openNb(A, "bell-renamed")
    await A.waitFor(`!!${byText("Restore them")}`, 10000, "draft offer")
    await A.click(byText("Restore them"))
    await A.waitFor(`${cells}.some((c) => (c.querySelector("textarea")?.value ?? c.innerText).includes("typed just before reload"))`, 5000, "restored text")
    await A.click(byTitle("Save (Ctrl+S)")); await A.waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "saved")
    await A.waitFor(`/Recovered from the receipt chain/.test(${bodyText})`, 20000, "recovered line")
    const line = (await A.eval(bodyText)).split("\n").find((l) => l.includes("Recovered from the receipt chain"))
    if (!prompt) throw new Error("no beforeunload warning")
    return `beforeunload warning shown; after reload the draft was offered and restored, then saved; ${line.replace(/run \S+/, "run <id>").replace(/ at \S+/, "")}`
  })
  await step("B13", "export downloads the stored notebook", async () => {
    if (!(await A.eval(`!!${byTitle("Export")}`))) await openNb(A, "bell-renamed")
    await A.click(byTitle("Export"))
    let f = null; for (let k = 0; k < 40 && !f; k++) { f = readdirSync(downloads).find((x) => x.endsWith(".dnanb")); if (!f) await sleep(150) }
    if (!f) throw new Error("no download")
    const text = readFileSync(join(downloads, f), "utf8"); const nb = JSON.parse(text)
    writeFileSync(join(OUT, "exported.dnanb"), text)
    return `${f}: format ${nb.format}/${nb.version}, ${nb.cells.length} cells`
  })
  const listNow = async () => (await A.api("files.list", { project_id: await A.eval(`${byLabel("Project")}.value`) })).files ?? []
  await step("B14", "import a malformed file: refused with a reason, nothing created", async () => {
    const before = (await listNow()).length
    const bad = join(profile, "broken.dnanb"); writeFileSync(bad, "{oops")
    const { root } = await A.s("DOM.getDocument", { depth: -1 })
    const { nodeId } = await A.s("DOM.querySelector", { nodeId: root.nodeId, selector: 'input[type="file"]' })
    await A.s("DOM.setFileInputFiles", { nodeId, files: [bad] })
    await sleep(1500)
    const after = (await listNow()).length
    const noticeShown = await A.eval(`${bodyText}.includes("Import refused")`)
    if (await A.eval(`!!${byText("Dismiss notice")}`)) await A.click(byText("Dismiss notice"), "Dismiss notice")
    await A.click(`document.querySelector("details > summary")`)
    const logLine = (await A.eval(`document.querySelector("details ol").innerText`)).split("\n").filter((l) => /Not imported/.test(l)).at(-1)
    if (after !== before || !logLine || !noticeShown) throw new Error(`files ${before}→${after}; notice=${noticeShown}; log ${logLine}`)
    return `files ${before}→${after}; inline refusal banner shown; ${logLine.replace(/^\S+ /, "")}`
  })
  await step("B15", "import the exported file: new notebook, original untouched", async () => {
    const files = await listNow(); const orig = files.find((x) => x.path.endsWith("bell-renamed.dnanb"))
    const imp = join(profile, `imported-${stamp}.dnanb`); writeFileSync(imp, readFileSync(join(OUT, "exported.dnanb")))
    const { root } = await A.s("DOM.getDocument", { depth: -1 })
    const { nodeId } = await A.s("DOM.querySelector", { nodeId: root.nodeId, selector: 'input[type="file"]' })
    await A.s("DOM.setFileInputFiles", { nodeId, files: [imp] })
    await A.waitFor(`${bodyText}.includes("imported-${stamp}")`, 15000, "imported notebook")
    const after = await listNow(); const o2 = after.find((x) => x.id === orig.id)
    if (o2.revision !== orig.revision || o2.content_sha256 !== orig.content_sha256) throw new Error("original changed")
    return `${after.length - files.length} new file; original r${o2.revision} unchanged (same digest)`
  })
  await step("B16", "duplicate: new notebook, original untouched", async () => {
    await openNb(A, "bell-renamed", "copy")
    const files = await listNow(); const orig = files.find((x) => x.path.endsWith("bell-renamed.dnanb"))
    await A.click(byTitle("Duplicate"))
    await A.waitFor(`${bodyText}.includes("bell-renamed-copy-")`, 15000, "copy")
    const after = await listNow(); const o2 = after.find((x) => x.id === orig.id)
    if (o2.revision !== orig.revision || o2.content_sha256 !== orig.content_sha256) throw new Error("original changed")
    return `copy ${after.find((x) => x.path.includes("-copy-")).path}; original r${o2.revision} unchanged`
  })
  await step("B17", "two tabs: the second save is a conflict, resolved explicitly, nothing lost silently", async () => {
    await openNb(A, "bell-renamed", "copy")
    A2 = await newPage()
    await A2.goto(`${BASE}/dna-notebook`)
    await A2.waitFor(`${fileRows}.length > 0`, 20000, "tab 2 list")
    await openNb(A2, "bell-renamed", "copy")
    const ti = await A2.eval(`${cells}.findIndex((c) => c.getAttribute("aria-label").includes("text"))`)
    await editText(A2, ti, "edited in tab two")
    await A2.click(byTitle("Save (Ctrl+S)")); await A2.waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "tab 2 saved")
    const t1i = await A.eval(`${cells}.findIndex((c) => c.getAttribute("aria-label").includes("text"))`)
    await editText(A, t1i, "edited in tab one")
    await A.click(byTitle("Save (Ctrl+S)"))
    await A.waitFor(`/Conflict/.test(${saveBadge})`, 10000, "conflict badge")
    const banner = await A.eval(`!!${byText("Overwrite with mine")} && !!${byText("Reload stored version (discard mine)")}`)
    const screenStill = await A.eval(`${cell(t1i)}.querySelector('textarea')?.value`)
    await A.shot("desktop-conflict")
    await A.click(byText("Overwrite with mine")); await A.waitFor(`/^Saved · r/.test(${saveBadge})`, 10000, "overwrite saved")
    const fid = (await listNow()).find((x) => x.path.endsWith("bell-renamed.dnanb")).id
    const stored = (await A.api("files.open", { file_id: fid })).file.content
    if (!banner || screenStill !== "edited in tab one" || !stored.includes("edited in tab one")) throw new Error(`banner ${banner} screen ${screenStill}`)
    return `tab 1 got "Conflict: saved elsewhere" with both choices; its text stayed on screen; explicit overwrite stored tab one's text`
  })
  await step("B18", "stale tab: a run is refused because the save is refused first", async () => {
    const i = await A2.eval(dna)
    await A2.eval(`${cell(i)}.querySelector('textarea').focus()`)
    await A2.s("Input.insertText", { text: " " })
    await A2.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    await A2.waitFor(`/Conflict/.test(${saveBadge})`, 10000, "conflict in tab 2")
    await A2.click(`document.querySelector("details > summary")`)
    const l = (await A2.eval(`document.querySelector("details ol").innerText`)).split("\n").filter((x) => /Nothing was run/.test(x)).at(-1)
    if (!l) throw new Error("no 'Nothing was run' line")
    await A2.click(byText("Reload stored version (discard mine)")); await A2.waitFor(`/^Saved/.test(${saveBadge})`, 10000, "tab 2 reloaded")
    return `${l.replace(/^\S+ /, "")}; then 'Reload stored version' brought tab 2 to the stored revision`
  })
  if (A2) await send("Target.closeTarget", { targetId: A2.targetId }).catch(() => null)
  if (!(await A.eval(`!!${byTitle("Export")}`))) await openNb(A, "bell-renamed", "copy").catch(() => null)

  // ── simulated states (request interception) ──
  const intercept = async (page, action, respond) => {
    await page.s("Fetch.enable", { patterns: [{ urlPattern: "*/api/osiris/editor*", requestStage: "Request" }] })
    const h = async (m) => {
      if (m.sessionId !== page.sessionId || m.method !== "Fetch.requestPaused") return
      const body = m.params.request.postData ? JSON.parse(m.params.request.postData) : {}
      try {
        if (body.action === action) await respond(m.params.requestId, body)
        else await page.s("Fetch.continueRequest", { requestId: m.params.requestId })
      } catch { /* interception already switched off */ }
    }
    listeners.push(h)
    return async () => { listeners.splice(listeners.indexOf(h), 1); await page.s("Fetch.disable") }
  }
  await step("B19", "disconnected: the cell says the outcome is unknown, the banner names the unreachable hop, recovery works", async () => {
    const off = await intercept(A, "notebook.run", (id) => A.s("Fetch.failRequest", { requestId: id, errorReason: "ConnectionRefused" }))
    const i = await A.eval(dna)
    await A.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    await A.waitFor(`/could not reach/.test(${cell(i)}.innerText)`, 15000, "cell error")
    const badge = await A.eval(`${cell(i)}.querySelector("[data-run-act]")?.textContent ?? null`)
    if (badge !== null && badge !== "Outcome unknown") throw new Error(`badge "${badge}", expected "Outcome unknown"`)
    const banner = await A.waitFor(`document.querySelector('[role="alert"]')?.innerText.split("\\n")[0]`, 5000, "alert")
    if (badge !== null && !/cannot reach the notebook's web server/.test(banner)) throw new Error(`banner "${banner}" does not name the web-server hop`)
    await A.shot("desktop-disconnected")
    await off()
    await A.click(byText("Try again"))
    await A.waitFor(`${bodyText}.includes("OSIRIS connected")`, 15000, "reconnected")
    await A.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    await A.waitFor(`/Not assessed/.test(${cell(i)}.innerText) && !/could not reach|Running on|Saving the notebook first|Submitted to OSIRIS/.test(${cell(i)}.innerText)`, 60000, "run after recovery")
    return `cell badge: "${badge ?? "(build without run phases)"}"; banner: "${banner}"; after Try again the run completed`
  }, "simulated: request failed in the browser")
  await step("B20", "simulator busy: refused with a clear message, nothing ran", async () => {
    const off = await intercept(A, "notebook.run", (id) => A.s("Fetch.fulfillRequest", { requestId: id, responseCode: 503, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(JSON.stringify({ ok: false, kind: "SIMULATOR_BUSY", error: "The simulator already has the maximum number of runs waiting. Try again in a moment." })).toString("base64") }))
    const i = await A.eval(dna)
    await A.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    await A.waitFor(`/maximum number of runs waiting/.test(${cell(i)}.innerText)`, 15000, "busy message")
    const t = (await A.eval(`${cell(i)}.innerText`)).split("\n").find((l) => /maximum number/.test(l))
    const stillConnected = await A.eval(`${bodyText}.includes("OSIRIS connected")`)
    await off()
    return `${t}; header still "OSIRIS connected": ${stillConnected}`
  }, "simulated: 503 SIMULATOR_BUSY injected")
  await step("B21", "AURA unavailable: says so, notebook keeps working", async () => {
    const off = await intercept(A, "assist", (id) => A.s("Fetch.fulfillRequest", { requestId: id, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(JSON.stringify({ ok: true, result: { status: "NO_MODEL", route: null } })).toString("base64") }))
    const i = await A.eval(dna)
    await A.click(`[...${cell(i)}.querySelectorAll("button")].find((b) => b.textContent.trim() === "AURA")`)
    await A.click(byText("Ask AURA"))
    const st = await A.waitFor(`${cell(i)}.querySelector('[role="status"]')?.innerText`, 15000, "AURA status")
    await off()
    await A.click(`${cell(i)}.querySelector('[title="Run (Shift+Enter)"]')`)
    await A.waitFor(`/Not assessed/.test(${cell(i)}.innerText) && !/Running on|Saving the notebook first|Submitted to OSIRIS/.test(${cell(i)}.innerText)`, 60000, "run without AURA")
    await A.click(`[...${cell(i)}.querySelectorAll("button")].find((b) => b.textContent.trim() === "AURA")`)
    return `"${st}"; a run then completed`
  }, "simulated: no-model answer injected")
  await step("B21b", "AURA sends notebook + Ctx-pinned cells + highlighted selection, shows proposal diff, Dismiss/Accept obey non-execution", async () => {
    const i = await A.eval(dna)
    const ti = await A.eval(`${cells}.findIndex((c) => c.getAttribute("aria-label").includes("text"))`)
    const before = await A.eval(`${cell(i)}.querySelector('textarea').value`)
    // what the AURA panel shows on entry (diagnoses the 32-step harness's failure on this build)
    const entry = await A.eval(`(() => { const b = [...${cell(i)}.querySelectorAll("button")].find((x) => /Ask AURA|Waiting for the model/.test(x.textContent)); return b ? b.textContent.trim() + (b.disabled ? " (disabled)" : "") : "no panel" })()`)
    const ask = async (what) => { const t0 = Date.now(); await A.waitFor(`!!${byText("Ask AURA", cell(i))}`, 60000, `Ask AURA available (${what})`); const w = Date.now() - t0; if (w > 250) waits.push(`${what} ${w} ms`); await A.click(byText("Ask AURA", cell(i)), `Ask AURA (${what})`) }
    const waits = []
    let noProposal = false
    // Pin text cell into AURA context
    await A.click(`${cell(ti)}.querySelector('[title="Include cell in AURA context"]')`)
    // Highlight a specific substring in the DNA-Lang textarea
    await A.eval(`(() => { const ta = ${cell(i)}.querySelector('textarea'); const pos = ta.value.indexOf("organism "); ta.focus(); ta.setSelectionRange(pos, pos + 18); ta.dispatchEvent(new Event("select", { bubbles: true })) })()`)
    const captured = []
    const off = await intercept(A, "assist", (id, body) => {
      captured.push(body)
      const isExplain = body.assist_action === "explain_selection"
      if (noProposal && !isExplain) return A.s("Fetch.fulfillRequest", { requestId: id, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify({ ok: true, result: { status: "ANSWERED", action: "propose_change", text: "No change proposed.", proposed_source: null, proposal_compiles: null, route: { runtime: "offline-test", resolved_model: "offline-test" } } })).toString("base64") })
      const resp = isExplain
        ? { ok: true, result: { status: "ANSWERED", action: "explain_selection", text: "Declares the Bell organism header.", proposed_source: null, proposal_compiles: null, route: { runtime: "offline-test", resolved_model: "offline-stub", left_device: false } } }
        : { ok: true, result: { status: "ANSWERED", action: "propose_change", text: "Added top circuit header comment.", proposed_source: "// Governed Bell circuit\n" + before, proposal_compiles: true, route: { runtime: "offline-test", resolved_model: "offline-stub", left_device: false } } }
      return A.s("Fetch.fulfillRequest", { requestId: id, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify(resp)).toString("base64") })
    })
    try {
      if (!(await A.eval(`!!${cell(i)}.querySelector('[aria-label="AURA action"]')`))) {
        await A.click(`[...${cell(i)}.querySelectorAll("button")].find((b) => b.textContent.trim() === "AURA")`)
      }
      await A.waitFor(`!!${cell(i)}.querySelector('[aria-label="AURA action"]')`, 5000, "AURA panel")
      // 1. explain_selection sends highlighted snippet + composite notebook source
      await A.eval(`(() => { const s = ${cell(i)}.querySelector('[aria-label="AURA action"]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, "explain_selection"); s.dispatchEvent(new Event("change", { bubbles: true })) })()`)
      await ask("explain")
      await A.waitFor(`${cell(i)}.innerText.includes("Declares the Bell organism header.")`, 5000, "explain output")
      if (!captured[0]?.selection?.startsWith("organism ") || !captured[0]?.source?.includes("Notebook context")) {
        throw new Error(`explain payload missing selection/context: ${JSON.stringify(captured[0]).slice(0, 200)}`)
      }
      // 2. propose_change sends notebook + Ctx cell context in instruction, renders diff, Dismiss/Accept work
      await A.eval(`(() => { const s = ${cell(i)}.querySelector('[aria-label="AURA action"]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, "propose_change"); s.dispatchEvent(new Event("change", { bubbles: true })) })()`)
      await A.type(`${cell(i)}.querySelector('[aria-label="Instruction for AURA"]')`, "Add a top comment.")
      await ask("proposal")
      await A.waitFor(`!!${byText("Accept into editor", cell(i))}`, 5000, "proposal diff")
      if (!captured[1]?.instruction?.includes("[Notebook context]") || !captured[1]?.instruction?.includes("SELECTED markdown")) {
        throw new Error(`propose payload missing notebook/Ctx context: ${JSON.stringify(captured[1]?.instruction)}`)
      }
      await A.click(byText("Dismiss", cell(i)))
      const afterDismiss = await A.eval(`${cell(i)}.querySelector('textarea').value`)
      await ask("second proposal")
      await A.waitFor(`!!${byText("Accept into editor", cell(i))}`, 5000, "second proposal diff")
      const runsBefore = await A.eval(`(${cell(i)}.innerText.match(/history \\((\\d+)\\)/) ?? [])[1]`)
      await A.click(byText("Accept into editor", cell(i)))
      const afterAccept = await A.eval(`${cell(i)}.querySelector('textarea').value`)
      const runsAfter = await A.eval(`(${cell(i)}.innerText.match(/history \\((\\d+)\\)/) ?? [])[1]`)
      if (afterDismiss !== before || !afterAccept.startsWith("// Governed Bell circuit") || runsAfter !== runsBefore) {
        throw new Error(`dismiss=${afterDismiss === before} accept=${afterAccept.slice(0, 30)} runs=${runsBefore}→${runsAfter}`)
      }
      await A.click(byTitle("Undo"))
      // a legitimate no-proposal answer: text shown as unverified model output, nothing offered to accept, cell untouched
      const beforeNo = await A.eval(`${cell(i)}.querySelector('textarea').value`)
      noProposal = true
      await ask("no-proposal answer")
      await A.waitFor(`${cell(i)}.innerText.includes("No change proposed.")`, 5000, "no-proposal text")
      const noAccept = await A.eval(`!${byText("Accept into editor", cell(i))} && [...${cell(i)}.querySelectorAll("h3, h4, div, span")].some((e) => e.textContent.trim() === "Model output (not verified)")`)
      const unchanged = (await A.eval(`${cell(i)}.querySelector('textarea').value`)) === beforeNo
      if (!noAccept || !unchanged) throw new Error(`no-proposal answer: labelled and nothing to accept=${noAccept}, cell unchanged=${unchanged}`)
      return `entry state "${entry}"${waits.length ? "; waited for Ask AURA: " + waits.join(", ") : ""}; no-proposal answer shown as unverified model output with nothing to accept; selection (${captured[0].selection.length} chars) & Ctx cell forwarded; diff dismissed then accepted without running (history ${runsAfter})`
    } finally {
      await off()
      await A.eval(`(() => { const ta = ${cell(i)}.querySelector('textarea'); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); ta.dispatchEvent(new Event("select", { bubbles: true })) } })()`).catch(() => null)
      if (await A.eval(`${cell(ti)}.querySelector('[title="Include cell in AURA context"]')?.getAttribute("aria-pressed") === "true"`).catch(() => false)) {
        await A.click(`${cell(ti)}.querySelector('[title="Include cell in AURA context"]')`).catch(() => null)
      }
      if (await A.eval(`!!${cell(i)}.querySelector('[aria-label="AURA action"]')`).catch(() => false)) {
        await A.click(`[...${cell(i)}.querySelectorAll("button")].find((b) => b.textContent.trim() === "AURA")`).catch(() => null)
      }
    }
  }, "simulated: offline assist responder, real browser context & diff")
  if (WITH_ASSIST) {
    await step("B22", "AURA proposal: shown as a diff, dismiss leaves the cell alone, accept changes it without running", async () => {
      const i = await A.eval(dna)
      const before = await A.eval(`${cell(i)}.querySelector('textarea').value`)
      const ask = async () => {
        if (!(await A.eval(`!!${cell(i)}.querySelector('[aria-label="AURA action"]')`))) await A.click(`[...${cell(i)}.querySelectorAll("button")].find((b) => b.textContent.trim() === "AURA")`, "AURA button")
        await A.waitFor(`!!${cell(i)}.querySelector('[aria-label="AURA action"]')`, 5000, "AURA panel")
        await A.eval(`(() => { const s = ${cell(i)}.querySelector('[aria-label="AURA action"]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, "propose_change"); s.dispatchEvent(new Event("change", { bubbles: true })) })()`)
        await A.type(`${cell(i)}.querySelector('[aria-label="Instruction for AURA"]')`, "Add a comment line at the top naming the circuit. Change nothing else.")
        await A.click(byText("Ask AURA", cell(i)))
        // outcomes: a proposal, a status line from the AURA panel, or model text without a proposal (reported, not waited out)
        return A.waitFor(`${byText("Accept into editor", cell(i))} ? "proposal" : ([...${cell(i)}.querySelectorAll("h3, h4, div, span")].some((e) => e.textContent.trim() === "Model output (not verified)") ? "model answered without a proposal" : ([...${cell(i)}.querySelectorAll('[role="status"]')].map((e) => e.innerText).find((t) => /model|AURA/i.test(t)) || null))`, 180000, "AURA answer")
      }
      let r = await ask()
      if (r !== "proposal") throw new Error(`no proposal: ${r}`)
      await A.shot("desktop-aura-diff")
      await A.click(byText("Dismiss", cell(i)))
      const afterDismiss = await A.eval(`${cell(i)}.querySelector('textarea').value`)
      r = await ask(); if (r !== "proposal") throw new Error(`no second proposal: ${r}`)
      const runsBefore = (await A.eval(`(${cell(i)}.innerText.match(/history \\((\\d+)\\)/) ?? [])[1]`))
      await A.click(byText("Accept into editor", cell(i)))
      const afterAccept = await A.eval(`${cell(i)}.querySelector('textarea').value`)
      const badge = await A.eval(saveBadge)
      const runsAfter = (await A.eval(`(${cell(i)}.innerText.match(/history \\((\\d+)\\)/) ?? [])[1]`))
      if (afterDismiss !== before || afterAccept === before || runsAfter !== runsBefore) throw new Error(`dismiss changed=${afterDismiss !== before} accept changed=${afterAccept !== before} runs ${runsBefore}→${runsAfter}`)
      await A.click(byTitle("Undo"))
      return `dismiss: cell unchanged; accept: cell changed, badge "${badge}", history still (${runsAfter}) — nothing ran; undone afterwards`
    }, "real: local model")
  }
  await step("B23", "keyboard: Ctrl+S saves, Shift+Enter runs the selected DNA-Lang cell", async () => {
    const i = await A.eval(dna)
    const hist = async () => Number((await A.eval(`(${cell(i)}.innerText.match(/history \\((\\d+)\\)/) ?? [0, 0])[1]`)))
    const h0 = await hist()
    await A.eval(`(() => { const ta = ${cell(i)}.querySelector('textarea'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length) })()`)
    await A.s("Input.insertText", { text: "\n" })
    await A.waitFor(`/Unsaved/.test(${saveBadge})`, 3000, "unsaved")
    await A.key("s", 2, "KeyS")
    await A.waitFor(`/^Saved · r/.test(${saveBadge})`, 5000, "saved by Ctrl+S")
    await A.key("Enter", 8)
    await A.waitFor(`/history \\(${h0 + 1}\\)/.test(${cell(i)}.innerText)`, 60000, "run by Shift+Enter")
    return `Ctrl+S → "${await A.eval(saveBadge)}"; Shift+Enter → history ${h0} → ${h0 + 1}`
  })
  await step("B24", "keyboard-only traversal: every stop has a name and a visible focus indicator", async () => {
    await A.eval(`document.activeElement?.blur(); window.scrollTo(0, 0)`)
    const stops = []
    for (let k = 0; k < 90; k++) {
      await A.key("Tab", 0, "Tab")
      stops.push(await A.eval(`(() => { const e = document.activeElement; if (!e || e === document.body) return null
        const cs = getComputedStyle(e); const name = (e.getAttribute("aria-label") || e.getAttribute("title") || e.labels?.[0]?.innerText || e.innerText || e.value || e.placeholder || "").trim().slice(0, 40)
        const ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== "none")
        const r = e.getBoundingClientRect()
        const nbRoot = document.querySelector("aside")?.parentElement
        return { tag: e.tagName.toLowerCase(), name, ring, visible: r.width > 0 && r.height > 0, inNotebook: !!nbRoot?.contains(e), inCell: !!e.closest("section[aria-label^='Cell ']") } })()`))
    }
    const all = stops.filter(Boolean)
    writeFileSync(join(OUT, "keyboard-stops.json"), JSON.stringify(all, null, 1))
    const real = all.filter((s) => s.inNotebook), shell = all.filter((s) => !s.inNotebook)
    const unnamed = real.filter((s) => !s.name), noRing = real.filter((s) => !s.ring), hidden = real.filter((s) => !s.visible)
    const reachedCells = real.filter((s) => s.inCell).length
    const msg = `notebook: ${real.length} stops (${reachedCells} inside cells); unnamed ${unnamed.length}; no visible focus style ${noRing.length}${noRing.length ? " (" + [...new Set(noRing.map((s) => s.tag + ":" + s.name.slice(0, 18)))].slice(0, 6).join(", ") + ")" : ""}; invisible ${hidden.length}. Site shell (out of scope): ${shell.length} stops, unnamed ${shell.filter((s) => !s.name).length}`
    if (unnamed.length || hidden.length || noRing.length || !reachedCells) throw new Error(msg)
    return msg
  })
  await step("B25", "accessibility tree: interactive controls have names (automated)", async () => {
    const { nodes } = await A.s("Accessibility.getFullAXTree")
    const roles = new Set(["button", "textbox", "combobox", "checkbox", "link", "spinbutton", "searchbox", "menuitem"])
    const bad = nodes.filter((n) => !n.ignored && roles.has(n.role?.value) && !(n.name?.value ?? "").trim())
    const total = nodes.filter((n) => !n.ignored && roles.has(n.role?.value)).length
    writeFileSync(join(OUT, "ax-unnamed.json"), JSON.stringify(bad.map((n) => ({ role: n.role?.value, backendDOMNodeId: n.backendDOMNodeId })), null, 1))
    if (bad.length) throw new Error(`${bad.length} of ${total} controls have no accessible name: ${[...new Set(bad.map((n) => n.role.value))].join(", ")}`)
    return `${total} controls, all named`
  }, "automated")
  await step("B26", "narrow viewport (390×844): no horizontal scroll, sidebar collapses behind a toggle", async () => {
    if (!(await A.eval(`!!${byTitle("Export")}`))) await openNb(A, "bell-renamed", "copy")
    await A.s("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await sleep(500)
    const m = await A.eval(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      toggle: !!${byText("Projects and notebooks")}, asideHidden: getComputedStyle(document.querySelector("aside")).display === "none",
      wide: [...document.querySelectorAll("main *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 5).map((e) => e.tagName.toLowerCase() + "." + String(e.className).split(" ")[0]) })`)
    await A.shot("mobile-390-notebook")
    await A.click(byText("Projects and notebooks"))
    const shown = await A.eval(`getComputedStyle(document.querySelector("aside")).display !== "none"`)
    await A.shot("mobile-390-sidebar")
    await A.click(byText("Hide projects and notebooks"))
    // the same width with the save-conflict banner showing: someone else saves, then this tab saves
    const path = await A.eval(`[...document.querySelectorAll("div.sticky button")].map((b) => b.textContent).find((t) => t.includes("notebooks/")).split(" ").find((w) => w.startsWith("notebooks/"))`)
    const fid = (await listNow()).find((x) => x.path === path).id
    const cur = (await A.api("files.open", { file_id: fid })).file
    await A.api("files.save", { file_id: fid, base_revision: cur.revision, content: cur.content.replace(/\n$/, "\n\n") })
    const ti = await A.eval(`${cells}.findIndex((c) => c.getAttribute("aria-label").includes("text"))`)
    await editText(A, ti, "narrow-screen conflict")
    await A.click(byTitle("Save (Ctrl+S)"))
    await A.waitFor(`/Conflict/.test(${saveBadge})`, 10000, "conflict at 390 px")
    const c = await A.eval(`({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })`)
    await A.shot("mobile-390-conflict")
    await A.click(byText("Reload stored version (discard mine)")); await A.waitFor(`/^Saved/.test(${saveBadge})`, 10000, "reloaded")
    await A.s("Emulation.clearDeviceMetricsOverride")
    const msg = `scrollWidth ${m.sw} / clientWidth ${m.cw}; with the conflict banner ${c.sw} / ${c.cw}; toggle ${m.toggle}; sidebar hidden ${m.asideHidden}, shown after toggle ${shown}${m.wide.length ? "; overflowing: " + m.wide.join(", ") : ""}`
    if (m.sw > m.cw || c.sw > c.cw || !m.toggle || !m.asideHidden || !shown) throw new Error(msg)
    return msg
  })
  await step("B27", "account isolation: another account sees nothing and cannot open the first account's file", async () => {
    const { browserContextId } = await send("Target.createBrowserContext")
    Bp = await newPage(browserContextId)
    await signIn(Bp, emailB)
    const t = await Bp.eval(bodyText)
    const aFile = (await listNow())[0]
    const probe = await Bp.api("files.open", { file_id: aFile.id })
    await send("Target.disposeBrowserContext", { browserContextId })
    if (!t.includes("No projects yet") || probe.ok !== false) throw new Error(`B sees projects=${!t.includes("No projects yet")} open ok=${probe.ok}`)
    return `second account: "No projects yet"; opening the first account's file id → ${probe.kind ?? "refused"}`
  })
  await step("B28", "delete asks for confirmation and removes the notebook", async () => {
    await openNb(A, "-copy-")
    const before = (await listNow()).length
    const d0 = A.dialogs.length
    await A.click(byTitle("Delete notebook"))
    await A.waitFor(`${bodyText}.includes("Create or open a notebook")`, 10000, "closed after delete")
    const after = (await listNow()).length
    const confirm = A.dialogs.slice(d0).find((d) => d.type === "confirm")
    if (after !== before - 1 || !confirm) throw new Error(`files ${before}→${after}, dialogs ${JSON.stringify(A.dialogs.slice(d0))}`)
    return `confirm dialog: "${confirm.message.slice(0, 70)}…"; files ${before}→${after}`
  })
  await step("B29", "sign out", async () => {
    await A.click(byText("Sign out"))
    await A.waitFor(`!!${byLabel("Email")}`, 10000, "sign-in form")
    return "back to the sign-in form"
  })
} finally {
  const summary = { browser: version.product, userAgent: version.userAgent, base: BASE, at: new Date().toISOString(),
    passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
  writeFileSync(join(OUT, "browser-acceptance.json"), JSON.stringify(summary, null, 2) + "\n")
  console.log(`\n${summary.passed} passed, ${summary.failed} failed — ${version.product}`)
  try { ws.close() } catch { /* ignore */ }
  chrome.kill("SIGTERM"); await sleep(800); rmSync(profile, { recursive: true, force: true })
  process.exitCode = summary.failed ? 1 : 0
}

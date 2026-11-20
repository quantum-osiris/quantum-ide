// Browser acceptance for the Projects & Tasks gate, the QPU evidence figure and the ibm_fez table.
//
//   node scripts/workspace-gate-browser-acceptance.mjs --base http://127.0.0.1:3113 --chrome <chromium.sh> --out <dir>
//
// Real headless Chromium (its sandbox on), real mouse clicks over CDP, fresh profile (no saved board).
import { spawn } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d }
const BASE = arg("base", "http://127.0.0.1:3113"), CHROME = arg("chrome"), OUT = arg("out")
if (!CHROME || !OUT) { console.error("need --chrome and --out"); process.exit(2) }
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (id, name, ok, observed) => { results.push({ id, name, ok, observed }); console.log(`${ok ? "PASS" : "FAIL"} ${id} ${name} — ${observed}`) }

const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "osiris-board-"))
const chrome = spawn(CHROME, ["--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--disable-gpu",
  "--no-first-run", "--no-default-browser-check", "--window-size=1366,1000", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
const wsUrl = await new Promise((res, rej) => {
  let buf = ""; const t = setTimeout(() => rej(new Error("browser did not start")), 30000)
  chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) { clearTimeout(t); res(m[1]) } })
  chrome.on("exit", (c, sig) => rej(new Error(`browser exited ${c ?? sig}: ${buf.slice(-600)}`)))
})
const ws = new WebSocket(wsUrl)
await new Promise((r) => ws.addEventListener("open", r, { once: true }))
let seq = 0; const pending = new Map()
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result) }
})
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId }))
})
const version = (await send("Browser.getVersion")).product
const { targetId } = await send("Target.createTarget", { url: "about:blank" })
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true })
const s = (m, p) => send(m, p, sessionId)
await s("Page.enable"); await s("Runtime.enable")
const evaluate = async (expr) => {
  const r = await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { try { const v = await evaluate(expr); if (v) return v } catch { /* navigating */ } await sleep(150) }
  throw new Error(`timed out: ${expr}`)
}
const click = async (finder) => {
  const box = await evaluate(`(() => { const e = ${finder}; if (!e) return null; e.scrollIntoView({ block: "center", behavior: "instant" }); const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const hit = document.elementFromPoint(x, y); return hit && (hit === e || e.contains(hit)) ? { x, y } : null })()`)
  if (!box) throw new Error(`not clickable: ${finder}`)
  for (const type of ["mousePressed", "mouseReleased"]) await s("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 })
}
const shot = async (name) => { const { data } = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); writeFileSync(join(OUT, name), Buffer.from(data, "base64")) }
const goto = async (url) => { await s("Page.navigate", { url }); await sleep(300); await waitFor("document.readyState === 'complete'", 30000) }
const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)}))`
const STEANE = "Verify Steane [[7,1,3]]"
const card = `[...document.querySelectorAll("div")].filter((d) => d.className.includes("rounded-lg border") && d.textContent.includes(${JSON.stringify(STEANE)}) && d.querySelector("button")).sort((a, b) => a.textContent.length - b.textContent.length)[0]`

try {
  await goto(`${BASE}/?view=projects`)
  await waitFor(`!!(${card})`, 20000)
  const kpi = await evaluate(`[...document.querySelectorAll("div")].map((d) => d.textContent.trim()).filter((t) => /QPU Shots · \\d+ (HW )?DOIs$/.test(t)).sort((a, b) => a.length - b.length)[0] ?? ""`)
  record("K1", "QPU figure is computed from hardware-attested records", /^1,044,480 QPU Shots · 3 (HW )?DOIs$/.test(kpi), kpi)

  const before = await evaluate(`(() => { const c = ${card}; const b = c.querySelector("[data-verify-task]"); return { verifyDisabled: b?.disabled ?? null, advance: [...c.querySelectorAll("button")].some((x) => x.textContent.includes("Advance")), text: c.innerText } })()`)
  record("G1", "task in review: no Advance to Verified; Verify disabled until its circuit is run", before.verifyDisabled === true && !before.advance && /(Run .* first|different circuit)/.test(before.text), before.text.replace(/\n/g, " | ").slice(0, 200))
  await shot("board-before.png")

  await click(`[...(${card}).querySelectorAll("button")].find((x) => x.textContent.trim() === "Open Circuit")`)
  await sleep(500)
  await click(`${byText("button", "Run")}`)
  await waitFor(`!${byText("button", "Running")}`, 30000)
  await sleep(500)
  await click(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Open ·") || b.textContent.includes("Open") && b.textContent.includes("Verified"))`)
  await waitFor(`!!(${card})?.querySelector("[data-verify-task]:not([disabled])")`, 20000)
  await click(`(${card}).querySelector("[data-verify-task]")`)
  const after = await waitFor(`(() => { const c = ${card}; return c && /SIMULATED receipt sim-/.test(c.innerText) ? c.innerText : null })()`, 10000)
  record("G2", "after running the linked circuit, Verify by receipt moves the card to Verified with its receipt", /SIMULATED receipt sim-/.test(after), after.replace(/\n/g, " | ").slice(0, 200))
  await shot("board-after-verify.png")

  await goto(`${BASE}/?view=research`)
  await waitFor(`!!${byText("div", "NSF PESOSE")}`, 20000)
  const nsfCard = `${byText("div", "NSF PESOSE")}.closest("div.rounded-lg, div.rounded-xl, div[class*='rounded']").parentElement`
  await click(`[...document.querySelectorAll("button")].filter((b) => b.textContent.includes("Convert to Task")).find((b) => b.closest("div").parentElement.textContent.includes("NSF 26-506"))`)
  await sleep(300)
  await goto(`${BASE}/?view=projects`).catch(() => null)
  const fb = await evaluate(`document.body.innerText.includes("NSF PESOSE") ? [...document.querySelectorAll("div")].filter((d) => d.textContent.includes("NSF PESOSE") && d.querySelector("button")).sort((a, b) => a.textContent.length - b.textContent.length)[0]?.innerText ?? "" : ""`)
  record("R1", "converted NSF card lands in DNALANG-IR backlog, not the first project", /DNALANG-IR/.test(fb) && !/QEC-HELIOS/.test(fb), fb.replace(/\n/g, " | ").slice(0, 200))

  await goto(`${BASE}/?view=qec`)
  await waitFor(`document.body.innerText.includes("Measured QPU Syndrome Scaling")`, 20000)
  const table = await evaluate(`[...document.querySelectorAll("table")].find((t) => t.innerText.includes("Sector"))?.innerText ?? ""`)
  const ok = /bit_flip_z\s+d=3, R=1\s+0\.76%\s+0\.76%\s+1\.00×/.test(table) && /bit_flip_z\s+d=7, R=7\s+9\.74%\s+1\.35%\s+7\.22×/.test(table) && /phase_flip_x\s+d=7, R=7\s+8\.87%\s+1\.82%\s+4\.86×/.test(table) && !/3\.82%/.test(table)
  record("Q1", "ibm_fez table shows the measured grid with Pauli sectors", ok, table.replace(/\s+/g, " ").slice(0, 240))
  await shot("qec-fez-table.png")
} catch (err) {
  record("X", "harness", false, String(err).slice(0, 300)); await shot("failure.png").catch(() => null)
} finally {
  writeFileSync(join(OUT, "results-workspace-gate.json"), JSON.stringify({ base: BASE, browser: version, results }, null, 2))
  chrome.kill(); await sleep(300); rmSync(profile, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.ok).length
console.log(`${results.length - failed}/${results.length} passed (${version})`)
process.exit(failed ? 1 : 0)

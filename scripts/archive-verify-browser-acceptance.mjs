// Browser acceptance for the archive move and the /verify page.
//
//   node scripts/archive-verify-browser-acceptance.mjs --base http://127.0.0.1:3113 --chrome <chromium.sh> --out <dir>
//
// Real headless Chromium (its sandbox on), real mouse clicks and typing over CDP. Run against a build
// with no OSIRIS service connected (like the public site): /verify must then say NOT VERIFIED.
import { spawn } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { canonicalJson, sha256Hex } from "../lib/osiris/pqa-verify.ts"

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d }
const BASE = arg("base", "http://127.0.0.1:3113"), CHROME = arg("chrome"), OUT = arg("out")
if (!CHROME || !OUT) { console.error("need --chrome and --out"); process.exit(2) }
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (id, name, ok, observed) => { results.push({ id, name, ok, observed }); console.log(`${ok ? "PASS" : "FAIL"} ${id} ${name} — ${observed}`) }

const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "osiris-arch-"))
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

const manifest = { framework_version: "dna-lang-v51.843", circuit_family: "bell_pair_baseline", parameters: { theta_lock: 51.843, scrambling_depth: 2 }, shots: 4096 }
const claimed = { counts: { "00": 2041, "11": 2055 }, tvd: 0.0034 }
const bundle = { experiment_id: sha256Hex(canonicalJson(manifest)), manifest, claimed_results: claimed,
  expected_results_sha256: sha256Hex(canonicalJson(claimed)), receipt_hash: "c".repeat(64) }

try {
  await goto(`${BASE}/pqa-service`)
  const a = await evaluate(`({ path: location.pathname, banner: document.querySelector("[data-archive-banner]")?.innerText ?? "", top: (() => { const r = document.querySelector("[data-archive-banner]")?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= 160 && document.elementFromPoint(innerWidth / 2, r.top + r.height / 2)?.closest("[data-archive-banner]") !== null })(), robots: document.querySelector('meta[name="robots"]')?.content ?? "" })`)
  record("A1", "old URL lands on /archive with the banner on top, noindex", a.path === "/archive/pqa-service" && /simulated numbers/.test(a.banner) && a.top && /noindex/.test(a.robots), JSON.stringify(a))
  await shot("archived-pqa-service.png")

  await goto(`${BASE}/`)
  const b = await evaluate(`({ banner: !!document.querySelector("[data-archive-banner]") })`)
  record("A2", "the workbench home has no legacy banner", !b.banner, JSON.stringify(b))
  await click(`document.querySelector('a[href="/verify"]')`)
  await waitFor(`location.pathname === "/verify" && !!document.querySelector('[aria-label="Verification bundle (JSON)"]')`, 20000)
  record("V1", "Verify Receipt in the navigation opens /verify", true, await evaluate("location.pathname"))

  await click(`document.querySelector('[aria-label="Verification bundle (JSON)"]')`)
  await s("Input.insertText", { text: JSON.stringify(bundle, null, 1) })
  await click(`[...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Verify")`)
  await waitFor(`document.querySelector("[data-verify]")?.dataset.verify !== "idle"`, 20000)
  const v = await evaluate(`({ state: document.querySelector("[data-verify]").dataset.verify, text: document.querySelector('[aria-label="Verification result"]')?.innerText ?? "" })`)
  record("V2", "digests match but no ledger connected: NOT VERIFIED, ledger unavailable", v.state === "not-verified" && /NOT VERIFIED/.test(v.text) && /UNSUPPORTED_LEDGER_UNAVAILABLE/.test(v.text) && !/INTEGRITY VERIFIED/.test(v.text), v.text.replace(/\n/g, " | ").slice(0, 300))
  await shot("verify-no-ledger.png")

  await click(`document.querySelector('[aria-label="Verification bundle (JSON)"]')`)
  await s("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, commands: ["selectAll"] })
  await s("Input.insertText", { text: "{ not json" })
  await click(`[...document.querySelectorAll("button")].find((x) => x.textContent.trim() === "Verify")`)
  const e = await waitFor(`document.querySelector('[role="alert"]')?.innerText`, 10000)
  record("V3", "non-JSON input is refused before anything is sent", /not valid JSON/.test(e), e)
} catch (err) {
  record("X", "harness", false, String(err).slice(0, 300)); await shot("failure.png").catch(() => null)
} finally {
  writeFileSync(join(OUT, "results-archive-verify.json"), JSON.stringify({ base: BASE, browser: version, results }, null, 2))
  chrome.kill(); await sleep(300); rmSync(profile, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.ok).length
console.log(`${results.length - failed}/${results.length} passed (${version})`)
process.exit(failed ? 1 : 0)

// Browser acceptance for the Mission Control "Code runs" panel (T1).
//
//   node scripts/code-runs-browser-acceptance.mjs --base http://127.0.0.1:3112 --chrome <chromium.sh> \
//        --out <dir> --run <run_id> [--expect-unavailable]
//
// Drives a real headless Chromium (its sandbox on) over CDP with real mouse clicks. With
// --expect-unavailable it only checks that the panel says UNAVAILABLE (OSIRIS stopped).
import { spawn } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d }
const BASE = arg("base", "http://127.0.0.1:3112"), CHROME = arg("chrome"), OUT = arg("out"), RUN = arg("run")
const UNAVAILABLE = process.argv.includes("--expect-unavailable")
if (!CHROME || !OUT || (!RUN && !UNAVAILABLE)) { console.error("need --chrome, --out and --run (or --expect-unavailable)"); process.exit(2) }
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (id, name, ok, observed) => { results.push({ id, name, ok, observed }); console.log(`${ok ? "PASS" : "FAIL"} ${id} ${name} — ${observed}`) }

const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "osiris-cr-"))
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
  const box = await evaluate(`(() => { const e = ${finder}; if (!e) return null; e.scrollIntoView({ block: "center", behavior: "instant" }); const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; return document.elementFromPoint(x, y)?.closest("button") === e.closest("button") ? { x, y } : null })()`)
  if (!box) throw new Error(`not clickable: ${finder}`)
  for (const type of ["mousePressed", "mouseReleased"]) await s("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 })
}
const shot = async (name) => { const { data } = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); writeFileSync(join(OUT, name), Buffer.from(data, "base64")) }
const panel = `document.querySelector('[aria-label="Code runs"]')`

try {
  await s("Page.navigate", { url: `${BASE}/mission-control` })
  await waitFor("document.readyState === 'complete'", 30000)
  if (UNAVAILABLE) {
    const st = await waitFor(`${panel}?.dataset.codeRuns !== "loading" && ${panel}.dataset.codeRuns`, 20000)
    const text = await evaluate(`${panel}.innerText`)
    record("U1", "OSIRIS stopped: panel says UNAVAILABLE, shows no runs", st === "unavailable" && /UNAVAILABLE/.test(text) && !/SUCCEEDED/.test(text), `state=${st}; ${text.split("\n").slice(0, 3).join(" | ")}`)
    await shot("unavailable.png")
  } else {
    const st = await waitFor(`${panel}?.dataset.codeRuns === "loaded" && "loaded"`, 20000)
    const rows = await evaluate(`[...${panel}.querySelectorAll("[data-run-id]")].map((li) => li.dataset.runId + ":" + li.dataset.runState)`)
    record("R1", "panel lists the runs OSIRIS recorded", st === "loaded" && rows.some((r) => r.startsWith(RUN + ":")), rows.join(", "))
    await shot("list.png")
    await click(`${panel}.querySelector('[data-run-id="${RUN}"] button')`)
    await waitFor(`!!${panel}.querySelector('[data-run-id="${RUN}"] [aria-label="Receipts"]')`, 20000)
    const detail = await evaluate(`${panel}.querySelector('[data-run-id="${RUN}"]').innerText`)
    const need = { lifecycle: /↻ RESUMED/.test(detail) && /↻ RETRYING/.test(detail) && /SUCCEEDED/.test(detail),
      critic: /PASS — not verification/.test(detail), diff: /\+\s+return a \+ b/.test(detail),
      acceptance: /VERIFIED · exit 0/.test(detail), receipts: /chain verified/i.test(detail) && /code\.agent\.verify/.test(detail), noHome: !/\/home\//.test(detail) }
    record("R2", "expanded run shows lifecycle, critic, diff, acceptance and verified receipts", Object.values(need).every(Boolean), JSON.stringify(need))
    await shot("detail.png")
    writeFileSync(join(OUT, "detail.txt"), detail)
  }
} catch (e) {
  record("X", "harness", false, String(e).slice(0, 300)); await shot("failure.png").catch(() => null)
} finally {
  writeFileSync(join(OUT, UNAVAILABLE ? "results-unavailable.json" : "results.json"), JSON.stringify({ base: BASE, browser: version, results }, null, 2))
  chrome.kill(); await sleep(300); rmSync(profile, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.ok).length
console.log(`${results.length - failed}/${results.length} passed (${version})`)
process.exit(failed ? 1 : 0)

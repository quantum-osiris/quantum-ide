// End-to-end acceptance journey of the OSIRIS Notebook through the running web server.
//
//   node scripts/notebook-e2e.mjs --base http://127.0.0.1:3102 --outbox <local stack>/outbox.log [--assist]
//
// LIVE LOCAL INTEGRATION, not a mock: every step is an HTTP request to the web app's own route, which
// forwards to the running OSIRIS service (IDE API 1.4.0), the real dnalang compiler and the Aer simulator,
// and to whatever store that service uses. --outbox reads one-time codes from the local stand-in, so this
// works against the stand-in only. --assist asks the configured AURA model (local Ollama by default);
// without it, steps 11-14 are reported as SKIP. It drives no browser, so rendering is not tested.
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { BELL_TEMPLATE } from "../lib/osiris/editor-model.ts"
import { compareCounts, editCell, insertCell, newNotebook, parseNotebook, runsByCell, serialize } from "../lib/osiris/notebook-model.ts"

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const BASE = arg("base", "http://127.0.0.1:3102"), OUTBOX = arg("outbox"), ASSIST = process.argv.includes("--assist")
const sha = (t) => "sha256:" + createHash("sha256").update(t).digest("hex")

class Client {
  jar = new Map()
  async call(action, payload = {}) {
    const init = action === null ? {} : { method: "POST", body: JSON.stringify({ action, ...payload }) }
    const res = await fetch(`${BASE}/api/osiris/editor`, { ...init, headers: { "Content-Type": "application/json", Origin: BASE, Cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } })
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";").map((s) => s.trim()); const i = pair.indexOf("=")
      if (!pair.slice(i + 1) || attrs.some((a) => /^max-age=0$/i.test(a))) this.jar.delete(pair.slice(0, i)); else this.jar.set(pair.slice(0, i), pair.slice(i + 1))
    }
    return { status: res.status, body: JSON.parse(await res.text()) }
  }
}

let failed = 0
const results = []
const step = (no, name, ok, detail = "") => { const s = ok === null ? "SKIP" : ok ? "PASS" : "FAIL"; if (ok === false) failed++; results.push({ no, name, status: s, detail }); console.log(`${s} ${String(no).padStart(4)}  ${name}${detail ? `  — ${detail}` : ""}`) }
const code = (email) => readFileSync(OUTBOX, "utf8").trim().split("\n").filter((l) => l.includes(`to=${email} `)).at(-1).split("code=")[1]
const signIn = async (c, email) => { await c.call("auth.request", { email }); return c.call("auth.verify", { email, code: code(email) }) }
const stamp = Date.now().toString(36)
const me = new Client(), other = new Client()

const info = (await me.call(null)).body
step(0, "OSIRIS reachable; compiler and simulator identified; no hardware", info.ok && info.info.api_version === "1.4.0" && info.info.hardware.available === false,
  `API ${info.info?.api_version}, dnalang ${info.info?.compiler?.version}, ${info.info?.simulator?.backend}`)

// 1. sign in
const s = await signIn(me, `nb-${stamp}@osiris.local`)
step(1, "sign in", s.status === 200 && s.body.ok && !JSON.stringify(s.body).includes("access_token"), "tokens stay in httpOnly cookies")
// 2. project
const p = await me.call("projects.create", { name: `Notebook acceptance ${stamp}` })
step(2, "create a project", p.body.ok, p.body.project?.id)
const projectId = p.body.project.id
// 3. new notebook (the page's own format)
let nb = newNotebook("Bell acceptance", BELL_TEMPLATE)
let f = await me.call("files.create", { project_id: projectId, path: `notebooks/bell-${stamp}.dnanb`, content: serialize(nb) })
step(3, "open a new notebook", f.body.ok && f.body.file.revision === 1, `${f.body.file?.path} r1`)
let file = f.body.file
// 4. add a DNA-Lang cell and save
const ins = insertCell(nb, nb.cells.length, "dnalang"); nb = editCell(ins.notebook, ins.id, BELL_TEMPLATE); const cellId = ins.id
let sv = await me.call("files.save", { file_id: file.id, base_revision: 1, content: serialize(nb) })
step(4, "add a DNA-Lang cell (saved)", sv.body.ok && sv.body.status === "SAVED" && sv.body.file.revision === 2, `cell ${cellId}, r2`)
file = sv.body.file
// 5. compile
const comp = await me.call("compile", { source: nb.cells.find((c) => c.id === cellId).source })
const circ = comp.body.result?.circuit ?? {}
step(5, "compile a supported Bell circuit with the real compiler", comp.body.ok && comp.body.result.ok === true && (comp.body.result.diagnostics?.errors ?? []).length === 0,
  `dnalang ${comp.body.result?.compiler?.version}; ${circ.n_qubits} qubits; ops ${JSON.stringify(circ.ops ?? circ.gate_counts ?? "")}`.slice(0, 160))
// 6-7. run on the simulator, real counts
const run1 = (await me.call("notebook.run", { file_id: file.id, revision: 2, cell_id: cellId, shots: 2000, seed: 1234 })).body
const c1 = run1.result?.simulation?.counts ?? {}
const total1 = Object.values(c1).reduce((a, b) => a + b, 0)
step(6, "execute it on the simulator", run1.ok && run1.result.status === "COMPLETED" && run1.result.evidence_class === "SIMULATED" && run1.result.hardware === false,
  `run ${run1.result?.run_id} on ${run1.result?.simulation?.backend}`)
step(7, "display real returned counts", total1 === 2000 && Object.keys(c1).every((k) => k === "00" || k === "11"), JSON.stringify(c1))
const b1 = run1.result?.source_binding ?? {}
step("7b", "result is bound to notebook revision and cell", b1.file_id === file.id && b1.revision === 2 && b1.cell_id === cellId && b1.cell_source_sha256 === sha(BELL_TEMPLATE) && b1.content_sha256 === sha(serialize(nb)))
// 8. save (the notebook text equals stored r2)
step(8, "save the notebook", file.content_sha256 === sha(serialize(nb)).slice(7), `r${file.revision} ${file.content_sha256.slice(0, 12)}…`)
// 9-10. reload: a fresh session reads the stored source and recovers the result from the receipt chain
const reloaded = new Client(); reloaded.jar = new Map(me.jar)
const op = (await reloaded.call("files.open", { file_id: file.id })).body
const parsed = parseNotebook(op.file?.content ?? "")
step(9, "reload", op.ok && parsed.ok, `revision ${op.file?.revision}`)
const runsA = (await reloaded.call("runs.list", { file_id: file.id })).body
const rec1 = runsByCell(runsA.runs).get(cellId)?.at(-1)
step(10, "recover exact source and artifacts", parsed.ok && serialize(parsed.notebook) === serialize(nb) && rec1?.runId === run1.result.run_id && rec1.receiptHash === run1.result.receipt.hash && JSON.stringify(rec1.counts) === JSON.stringify(c1),
  `source identical; run ${rec1?.runId} recovered with receipt ${rec1?.receiptHash?.slice(0, 12)}…`)

// 11-14. AURA proposes, the user reviews and accepts, the cell is rerun and compared
let run2 = null
if (!ASSIST) { for (const [n, t] of [[11, "ask AURA to improve the code"], [12, "inspect and accept a proposed diff"], [13, "rerun the changed cell"], [14, "compare results"]]) step(n, t, null, "run with --assist") }
else {
  const src = nb.cells.find((c) => c.id === cellId).source
  const a = (await me.call("assist", { assist_action: "propose_change", source: src, instruction: "Add a third qubit so the circuit prepares a 3-qubit GHZ state, measured on all three qubits.", allow_cloud: false })).body
  const r = a.result ?? {}
  step(11, "ask AURA to improve the code", a.ok && r.status === "ANSWERED", `${r.route?.runtime}: ${r.route?.resolved_model}; left device: ${r.route?.left_device}`)
  const proposal = typeof r.proposed_source === "string" ? r.proposed_source : null
  const ok12 = proposal !== null && proposal !== src && r.proposal_compiles === true
  step(12, "inspect and accept a proposed diff", ok12, proposal === null ? "no proposal returned" : `proposal ${r.proposal_compiles ? "compiles" : "does NOT compile"}; ${proposal.split("\n").length} lines`)
  if (ok12) {
    nb = editCell(nb, cellId, proposal)
    sv = await me.call("files.save", { file_id: file.id, base_revision: file.revision, content: serialize(nb) }); file = sv.body.file
    run2 = (await me.call("notebook.run", { file_id: file.id, revision: file.revision, cell_id: cellId, shots: 2000, seed: 1234 })).body
    step(13, "rerun the changed cell", run2.ok && run2.result.status === "COMPLETED" && run2.result.source_binding.revision === file.revision && run2.result.source_binding.cell_source_sha256 === sha(proposal),
      `r${file.revision}: ${JSON.stringify(run2.result?.simulation?.counts)}`)
    const cmp = run2.ok ? compareCounts(c1, run2.result.simulation.counts) : null
    step(14, "compare results", !!cmp, cmp ? `TVD ${cmp.tvd.toFixed(4)} over ${cmp.rows.length} outcomes` : "")
  } else { step(13, "rerun the changed cell", null, "no acceptable proposal"); step(14, "compare results", null, "no second run") }
}

// 15. receipts verify; isolation and refusal checks
const runsB = (await me.call("runs.list", { file_id: file.id })).body
const mine = runsByCell(runsB.runs).get(cellId) ?? []
step(15, "verify execution receipts", runsB.chain_valid === true && mine.length === (run2?.ok ? 2 : 1) && mine.every((x) => /^[0-9a-f]{64}$/.test(x.receiptHash)), `chain valid ${runsB.chain_valid}; ${mine.length} receipted run(s) of this cell`)
const stale = (await me.call("notebook.run", { file_id: file.id, revision: 1, cell_id: cellId })).body
step("15b", "a stale revision executes nothing", stale.ok && stale.result.status === "REVISION_MISMATCH" && stale.result.executed === false)
const md = await me.call("notebook.run", { file_id: file.id, revision: file.revision, cell_id: nb.cells[0].id })
step("15c", "a text cell is refused", md.status === 400 && md.body.kind === "NOTEBOOK_CELL_NOT_EXECUTABLE")
await signIn(other, `nb-other-${stamp}@osiris.local`)
const x1 = await other.call("notebook.run", { file_id: file.id, revision: file.revision, cell_id: cellId })
const x2 = await other.call("files.open", { file_id: file.id })
step("15d", "another account can neither run nor read it", x1.status === 404 && x2.status === 404, `${x1.status}/${x2.status}`)
const anon = await new Client().call("notebook.run", { file_id: file.id, revision: file.revision, cell_id: cellId })
step("15e", "no session: refused before OSIRIS", anon.status === 401)

console.log(`\n${failed === 0 ? "ALL REQUIRED STEPS PASSED" : `${failed} STEP(S) FAILED`}${results.some((r) => r.status === "SKIP") ? " (some skipped)" : ""}`)
process.exit(failed ? 1 : 0)

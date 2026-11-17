// End-to-end check of the DNA-Lang editor's journey through the running web server.
//
//   node scripts/editor-e2e.mjs --base http://127.0.0.1:3101 --outbox <local stack>/outbox.log [--assist]
//
// LIVE LOCAL INTEGRATION, not a mock: every step is an HTTP request to the web app's own route, which
// forwards to the running OSIRIS service, the real dnalang compiler and the Aer simulator. Sign-in and
// storage go to whatever store that OSIRIS service is configured with; --outbox reads the one-time code
// from the local stand-in's file, so this script works against the stand-in only (no email is involved).
// It exercises the server side of the journey. It does not drive a browser, so it does not test rendering.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const BASE = arg("base", "http://127.0.0.1:3101"), OUTBOX = arg("outbox"), ASSIST = process.argv.includes("--assist")
const URL_ = `${BASE}/api/osiris/editor`
const sha = (t) => createHash("sha256").update(t).digest("hex")
const BELL = readFileSync(new URL("../lib/osiris/editor-model.ts", import.meta.url), "utf8").match(/export const BELL_TEMPLATE = `([\s\S]*?)`\n/)[1]
const LEGACY = "# DNA::}{::LANG\nORGANISM X {\n  EVOLUTION { generations: 100 }\n}\nprint(1)\n"

class Client {
  jar = new Map()
  async call(action, payload = {}, headers = {}) {
    const init = action === null ? {} : { method: "POST", body: JSON.stringify({ action, ...payload }) }
    const res = await fetch(URL_, { ...init, headers: { "Content-Type": "application/json", Origin: BASE, Cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers } })
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";").map((s) => s.trim()); const i = pair.indexOf("=")
      const name = pair.slice(0, i), value = pair.slice(i + 1)
      this.lastCookieAttrs = attrs.map((a) => a.toLowerCase())
      if (!value || attrs.some((a) => /^max-age=0$/i.test(a))) this.jar.delete(name); else this.jar.set(name, value)
    }
    const text = await res.text()
    return { status: res.status, body: JSON.parse(text), text }
  }
}

let n = 0, failed = 0
const step = (name, ok, detail = "") => { n++; if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${String(n).padStart(2)}  ${name}${detail ? `  — ${detail}` : ""}`) }
const code = (email) => readFileSync(OUTBOX, "utf8").trim().split("\n").filter((l) => l.includes(`to=${email} `)).at(-1).split("code=")[1]
const signIn = async (client, email) => {
  const r1 = await client.call("auth.request", { email })
  const r2 = await client.call("auth.verify", { email, code: code(email) })
  return { r1, r2 }
}

const stamp = Date.now().toString(36)
const alice = new Client(), bob = new Client(), anon = new Client()

// 1. service description
const info = (await anon.call(null)).body
step("service reports a real compiler version, simulator only", info.ok && /^\d+\.\d+\.\d+$/.test(info.info.compiler.version) && info.info.hardware.available === false && info.info.operations.evolve === false && info.info.queue.supported === false,
  `dnalang ${info.info?.compiler?.version}; store target ${info.info?.files?.target}; user ${JSON.stringify(info.user)}`)

// 2. no session: protected operations refused, nothing stored
const unsigned = await Promise.all([["projects.list", {}], ["files.list", { project_id: "00000000-0000-4000-8000-000000000000" }], ["files.save", { file_id: "00000000-0000-4000-8000-000000000000", base_revision: 1, content: "x" }],
  ["files.create", { project_id: "00000000-0000-4000-8000-000000000000", path: "a.dna", content: "" }], ["run.file", { file_id: "00000000-0000-4000-8000-000000000000", revision: 1 }], ["runs.list", { file_id: "00000000-0000-4000-8000-000000000000" }]].map(([a, p]) => anon.call(a, p)))
step("without a session every project/file/run operation answers 401", unsigned.every((r) => r.status === 401 && r.body.ok === false), unsigned.map((r) => r.status).join(","))
const forged = await anon.call("projects.list", {}, { Cookie: "osiris_editor_at=" + "A".repeat(60) })
step("a made-up session cookie is refused", forged.status === 401)

// 3. compiler: supported template compiles, unsupported text does not fall back
const good = (await anon.call("compile", { source: BELL })).body.result
step("the default template compiles to a 2-qubit circuit with one CX", good.ok === true && good.circuit.n_qubits === 2 && good.circuit.two_qubit === 1 && good.source_sha256 === "sha256:" + sha(BELL), `depth ${good.circuit?.depth}, ${good.circuit?.ops} ops, compiler ${good.compiler?.name} ${good.compiler?.version}`)
const bad = (await anon.call("compile", { source: LEGACY })).body.result
step("legacy syntax is rejected with the compiler's own position and no circuit", bad.ok === false && bad.circuit === undefined && bad.diagnostics.errors[0].line === 1, bad.diagnostics.errors[0]?.message)
const badRun = (await anon.call("run.scratch", { source: LEGACY, shots: 100 })).body.result
step("simulating unsupported text executes nothing", badRun.status === "REJECTED" && badRun.simulation === undefined && badRun.receipt === undefined)

// 4. sign in
const a = await signIn(alice, `alice-${stamp}@example.test`)
step("sign-in sets httpOnly SameSite=Strict cookies and returns no token to the page", a.r2.status === 200 && alice.jar.has("osiris_editor_at") && alice.lastCookieAttrs.includes("httponly") && alice.lastCookieAttrs.includes("samesite=strict") && !/access_token|refresh_token|eyJ/.test(a.r2.text), `user ${a.r2.body.user?.id}`)
const wrong = await new Client().call("auth.verify", { email: `alice-${stamp}@example.test`, code: "000000" })
step("a wrong code does not sign in", wrong.status === 400 && wrong.body.kind === "EDITOR_CODE_REJECTED")

// 5. project, file, save, conflict, reopen
const project = (await alice.call("projects.create", { name: `Bell ${stamp}` })).body.project
const created = (await alice.call("files.create", { project_id: project.id, path: "src/bell.dna", content: BELL })).body.file
step("owner creates a project and a file", project?.owner_id === a.r2.body.user.id && created?.revision === 1 && created.content_sha256 === sha(BELL))
const edited = BELL.replace("// The smallest organism", "// Edited in the e2e run")
const saved = (await alice.call("files.save", { file_id: created.id, base_revision: 1, content: edited })).body
step("save stores revision 2 with the digest of the sent text", saved.status === "SAVED" && saved.file.revision === 2 && saved.file.content_sha256 === sha(edited))
const stale = (await alice.call("files.save", { file_id: created.id, base_revision: 1, content: "stale tab text" })).body
step("a save from a stale revision is a conflict, not an overwrite", stale.status === "CONFLICT" && stale.current.revision === 2)
const reopened = (await alice.call("files.open", { file_id: created.id })).body.file
step("reopening returns exactly the saved text", reopened.content === edited && reopened.revision === 2 && reopened.path === "src/bell.dna")
const dup = await alice.call("files.create", { project_id: project.id, path: "src/bell.dna", content: "" })
const trav = await alice.call("files.create", { project_id: project.id, path: "../outside.dna", content: "" })
step("duplicate path and path traversal are refused", dup.status === 409 && trav.status === 400, `${dup.body.kind}, ${trav.body.kind}`)

// 6. another user
await signIn(bob, `bob-${stamp}@example.test`)
const b = await Promise.all([bob.call("files.open", { file_id: created.id }), bob.call("files.save", { file_id: created.id, base_revision: 2, content: "bob" }), bob.call("files.delete", { file_id: created.id }),
  bob.call("files.create", { project_id: project.id, path: "planted.dna", content: "" }), bob.call("run.file", { file_id: created.id, revision: 2 }), bob.call("runs.list", { file_id: created.id })])
const bobProjects = (await bob.call("projects.list")).body.projects
const bobFiles = (await bob.call("files.list", { project_id: project.id })).body.files
step("another signed-in user cannot read, change, delete, add to or run the file", b.every((r) => [403, 404].includes(r.status)) && bobProjects.length === 0 && bobFiles.length === 0, b.map((r) => r.status).join(","))
step("the owner's file is unchanged afterwards", (await alice.call("files.open", { file_id: created.id })).body.file.content === edited)

// 7. simulate the stored revision
const run = (await alice.call("run.file", { file_id: created.id, revision: 2, shots: 1000, seed: 7, source: "organism Ignored {}" })).body.result
const total = Object.values(run.simulation?.counts ?? {}).reduce((x, y) => x + y, 0)
step("simulation of stored revision 2 completes, labelled SIMULATED, not hardware", run.status === "COMPLETED" && run.evidence_class === "SIMULATED" && run.hardware === false && run.simulation.label === "SIMULATED", `run ${run.run_id}, backend ${run.simulation?.backend}`)
step("counts add up to the requested 1000 shots", total === 1000 && run.simulation.shots === 1000, JSON.stringify(run.simulation?.counts))
step("the result names the exact source it executed", run.source_binding.file_id === created.id && run.source_binding.revision === 2 && run.source_binding.content_sha256 === "sha256:" + sha(edited) && run.compile.source_sha256 === "sha256:" + sha(edited), `revision ${run.source_binding?.revision}, sha ${run.source_binding?.content_sha256?.slice(7, 23)}…`)
step("a receipt was written and OSIRIS reports its chain intact", /^[0-9a-f]{64}$/.test(run.receipt.hash) && run.receipt.chain_valid === true, `receipt ${run.receipt?.hash?.slice(0, 16)}…`)
const oldRev = (await alice.call("run.file", { file_id: created.id, revision: 1 })).body.result
step("asking for a revision that is no longer stored executes nothing", oldRev.status === "REVISION_MISMATCH" && oldRev.executed === false && oldRev.simulation === undefined)
const runs = (await alice.call("runs.list", { file_id: created.id })).body
step("the run is retrievable later with its counts and binding", runs.runs.length === 1 && runs.runs[0].receipt_hash === run.receipt.hash && runs.runs[0].source_binding.revision === 2 && JSON.stringify(runs.runs[0].counts) === JSON.stringify(run.simulation.counts) && runs.chain_valid === true)

// 8. "reload": a fresh client that has only the cookies
const reloaded = new Client(); reloaded.jar = new Map(alice.jar)
const me = (await reloaded.call(null)).body
const again = (await reloaded.call("files.open", { file_id: created.id })).body.file
step("after a reload the session and the saved file are still there", me.user?.id === a.r2.body.user.id && again.content === edited && again.revision === 2)

// 9. request-origin rule
const cross = await alice.call("files.open", { file_id: created.id }, { Origin: "http://evil.example" })
step("a cross-origin request is refused even with valid cookies", cross.status === 403)

// 10. assistance (optional: needs a local model and can take a while)
if (ASSIST) {
  const before = (await alice.call("files.open", { file_id: created.id })).body.file
  const r = (await alice.call("assist", { assist_action: "propose_change", source: edited, instruction: "add an x gate on qubit b after the bond" })).body.result
  const after = (await alice.call("files.open", { file_id: created.id })).body.file
  step("assistance answers through OSIRIS's router and changes nothing", ["ANSWERED", "UNAVAILABLE"].includes(r.status) && r.applied === false && after.revision === before.revision && after.content === before.content,
    r.status === "ANSWERED" ? `model ${r.route.runtime}:${r.route.resolved_model}, left device: ${r.route.left_device}, proposal ${r.proposed_source ? (r.proposal_compiles ? "compiles" : "does not compile") : "none"}` : "no model available")
}

// 11. delete and sign out
const del = await alice.call("files.delete", { file_id: created.id })
const gone = await alice.call("files.open", { file_id: created.id })
step("delete removes the file", del.status === 200 && gone.status === 404)
await alice.call("auth.signout")
const afterOut = await reloaded.call("projects.list")
step("after sign-out the old session no longer works", afterOut.status === 401, `HTTP ${afterOut.status} ${afterOut.body.kind ?? ""}`)

console.log(`\n${n - failed}/${n} steps passed against ${BASE} (store target: ${info.info?.files?.target})`)
process.exit(failed ? 1 : 0)

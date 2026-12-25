import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { readRevision, revisionContent } from "../lib/neon/horus-revisions.ts"
import { jcsCanonicalize, parseJsonStrict } from "../lib/osiris/jcs.ts"

const script = fileURLToPath(new URL("../scripts/convert-horus-projects.mjs", import.meta.url))
const hash = value => createHash("sha256").update(value, "utf8").digest("hex")
const key = i => "00000000-0000-4000-8000-" + String(i).padStart(12, "0")
const base = {
  id: key(1), org_id: key(2), workspace_id: key(3), created_by: key(4), neon_owner: key(5),
  name: "QEC: Δ study", language: "dnalang", archived: false,
  created_at: "2024-02-29T02:00:00Z", updated_at: "2026-12-25 00:47:20.731928+05:30",
  description: "Unverified notes\nμs", compiled_qasm: "// old compiler output\r\n",
  zenodo_doi: "example-doi", zenodo_environment: "sandbox",
  source_code: "\uFEFF// 算法 🧪 e\u0301 \r\norganism A { genome { flip @ [0]; } }\r\n\t",
}

function run(input) {
  return spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script], {
    input, encoding: "utf8", env: {}, timeout: 15000, maxBuffer: 4 * 1024 * 1024,
  })
}

function convert(rows) {
  const result = run(JSON.stringify(rows))
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, "")
  return JSON.parse(result.stdout)
}

test("migrated revisions are accepted by the actual HORUS read path, with no observation or claims", async () => {
  const [out] = convert([{ ...base, trace: { evidence: "[QPU]" }, messages: ["do not copy"], extra: "not selected" }])
  assert.equal(out.owner_id, base.neon_owner)
  assert.equal(out.org_id, base.org_id)
  assert.equal(out.workspace_id, base.workspace_id)
  assert.equal(out.project_id, base.id)
  assert.equal(out.title, base.name)
  assert.equal(out.revision, 1)
  assert.equal(out.updated_at, "2026-12-24T19:17:20.731Z")
  assert.equal(out.previous_entry_sha256, "0".repeat(64))
  assert.match(out.request_key, /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  for (const field of ["trace_jcs", "trace_sha256", "trace_sequence", "trace_entry_sha256", "previous_trace_entry_sha256"]) {
    assert.equal(out[field], null)
  }
  assert.equal(Object.keys(out).length, 17)
  const project = parseJsonStrict(out.project_jcs)
  assert.equal(project.schema, "horus.studio/1")
  assert.equal(project.active, "qec_study.dna")
  assert.deepEqual(Buffer.from(project.source), Buffer.from(base.source_code))
  assert.deepEqual(Buffer.from(project.files[project.active]), Buffer.from(base.source_code))
  assert.equal(project.files["legacy-compiled.txt"], base.compiled_qasm)
  assert.equal(JSON.parse(project.files["legacy.json"]).description, base.description)
  assert.equal(JSON.parse(project.files["legacy.json"]).zenodo_doi, base.zenodo_doi)
  assert.deepEqual(project.messages, [])
  assert.doesNotMatch(out.project_jcs, /QPU|do not copy|not selected/)
  assert.equal(out.project_jcs, jcsCanonicalize(project))
  assert.equal(out.project_sha256, hash(out.project_jcs))
  assert.equal(out.project_sha256, revisionContent(project).projectSha256)
  const scope = { owner: out.owner_id, orgId: out.org_id, workspaceId: out.workspace_id }
  const row = {
    id: out.project_id, title: out.title, updatedAt: new Date(out.updated_at), revision: out.revision,
    project_jcs: out.project_jcs, trace_jcs: out.trace_jcs, projectSha256: out.project_sha256,
    previousEntrySha256: out.previous_entry_sha256, entrySha256: out.entry_sha256, traceSha256: out.trace_sha256,
    traceSequence: out.trace_sequence, traceEntrySha256: out.trace_entry_sha256,
    previousTraceEntrySha256: out.previous_trace_entry_sha256,
  }
  // One in-memory row only. The production reader independently rechecks links and JCS.
  const fakeTx = { query: async () => ({ rows: [row] }) }
  const snapshot = await readRevision(fakeTx, scope, out.project_id, 1)
  assert.deepEqual(snapshot.project, project)
  assert.equal(snapshot.trace, null)
})

test("replay is stable across array order, timezone spelling and source-row field order", () => {
  const qasm = { ...base, id: key(7), name: "../../CON", language: "openqasm3", source_code: "OPENQASM 3.0;" }
  const py = { ...base, id: key(8), name: "A".repeat(160), language: "python", source_code: "raise RuntimeError('never run')\n" }
  const [a, b, c] = convert([base, qasm, py])
  assert.equal(JSON.parse(b.project_jcs).active, "project_con.qasm")
  assert.equal(JSON.parse(c.project_jcs).active, "a".repeat(120) + ".py")
  const reordered = Object.fromEntries(Object.entries(base).reverse())
  assert.deepEqual(convert([py, qasm, { ...reordered, updated_at: "2026-12-24 19:17:20.731+00" }]), [c, b, a])
  const [changed] = convert([{ ...base, source_code: base.source_code + " " }])
  assert.equal(changed.request_key, a.request_key)
  assert.notEqual(changed.entry_sha256, a.entry_sha256)
  const [remapped] = convert([{ ...base, neon_owner: key(9) }])
  assert.notEqual(remapped.request_key, a.request_key)
  assert.notEqual(remapped.entry_sha256, a.entry_sha256)
  assert.deepEqual(convert([]), [])
})

test("invalid input never emits a partial batch or echoes row data", () => {
  const bad = [
    { source_code: "" }, { source_code: " \n" }, { source_code: "é".repeat(150001) },
    { language: "constructor" }, { language: "qasm" }, { archived: true }, { neon_owner: "bad" },
    { org_id: null }, { workspace_id: "none" }, { updated_at: "2026-02-29T12:00:00Z" },
    { updated_at: "2026-12-25T12:00:00" }, { updated_at: "2026-12-25T12:00:00+27:00" },
    { created_at: "2027-01-01T00:00:00Z" }, { id: base.id },
  ]
  for (const override of bad) {
    const input = JSON.stringify([base, { ...base, id: key(8), name: "sensitive fixture", ...override }])
    const result = run(input)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, "")
    assert.match(result.stderr, /^HORUS conversion failed at row 2 \([a-z_ ]+\)\.\n$/)
  }
  for (const input of ["{}", '[{"source_code":"private","source_code":"other"}]', '["\\ud800"]', Buffer.of(0xff)]) {
    const result = run(input)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, "")
    assert.match(result.stderr, /^HORUS conversion failed \([a-zA-Z ]+\)\.\n$/)
  }
})

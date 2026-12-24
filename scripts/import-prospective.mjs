// Offline, deterministic conversion. No source, archive or compiler code is executed.
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import assert from "node:assert/strict"

const root = fileURLToPath(new URL("../../dnalang-core/research_library/", import.meta.url))
const target = fileURLToPath(new URL("../lib/quantum/prospective-data.json", import.meta.url))
const pin = "8e4dd097ba9d365585c7df0ef209c42c5c588e2ed55d43e37eb42c5744f4cc7b"

export function renderLibrary(directory = root, read = readFileSync) {
  const verified = (path, expected) => {
    const bytes = read(join(directory, path))
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, "Digest mismatch for " + path)
    return bytes.toString("utf8")
  }
  // Verify exact bytes before interpreting any paths from the manifest.
  const m = JSON.parse(verified("prospective/manifest.json", pin))
  assert.equal(m.schema, "dna-research/prospective-v1")
  assert.equal(m.execution_class, "IDEAL_SIMULATION")
  assert.equal(m.hardware, "NOT_RUN")
  assert.equal(m.pulse_scheduler, "NOT_RUN")
  const ref = JSON.parse(verified(m.verification_path, m.verification_sha256))
  const build = JSON.parse(verified(m.build_path, m.build_sha256))
  verified(m.plan_path, m.plan_sha256)
  assert.equal(build.pin, m.compiler_revision)
  assert.equal(ref.hardware, "NOT_RUN")
  assert.equal(ref.pulse_scheduler, "NOT_RUN")
  assert.deepEqual(ref.n, { P4: 82, P5: 9, P6: 25 })
  const ids = m.cases.map(c => c.id)
  assert.equal(new Set(ids).size, 116)
  assert.deepEqual(ids.slice().sort(), Object.keys(ref.cases).sort())
  assert.deepEqual(ids.slice().sort(), Object.keys(build.cases).sort())
  const cases = m.cases.map(c => {
    const row = ref.cases[c.id]
    assert.deepEqual(Object.keys(row.checks).sort(), [..."ABCDEFGHIJ"])
    assert.ok(Object.values(row.checks).every(value => value === "PASS"))
    assert.deepEqual(build.cases[c.id].files, {
      dna: c.source_sha256, "ir.json": c.ir_sha256, qasm: c.qasm_sha256,
    })
    verified(c.ir_path, c.ir_sha256)
    return {
      id: c.id, program: c.program, qubits: c.qubits, depth: row.raw.logical_depth, cx: c.cx,
      sourceSha256: c.source_sha256, qasmSha256: c.qasm_sha256, irSha256: c.ir_sha256, lcid: c.lcid,
      dna: verified(c.path, c.source_sha256), qasm: verified(c.qasm_path, c.qasm_sha256),
      tvd: row.raw.tvd, infidelity: row.raw.abs_infidelity,
    }
  })
  return JSON.stringify({
    manifestSha256: pin, compilerRevision: m.compiler_revision, verificationSha256: m.verification_sha256,
    qiskit: ref.qiskit, tolerance: ref.tolerance, cases,
  }, null, 2) + "\n"
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const check = process.argv[2] === "--check"
  const library = renderLibrary(process.argv[check ? 3 : 2] || root)
  if (check) assert.ok(readFileSync(target, "utf8") === library, "Catalog differs from the pinned import")
  else writeFileSync(target, library)
  console.log((check ? "Verified " : "Imported ") + JSON.parse(library).cases.length + " prospective circuits")
}

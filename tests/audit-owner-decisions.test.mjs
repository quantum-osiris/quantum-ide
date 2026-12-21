// Owner decisions of 2026-12-21 on the audit's open items (audit/PRODUCTION_READINESS.md).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { VERIFIED_EVIDENCE_LEDGER } from "../lib/quantum/workspace-data.ts"
import { canonicalFromLedger } from "../lib/quantum/evidence-taxonomy.ts"
import { simulateSource } from "../lib/quantum/engine.ts"
import { computeLegacyV1OutputSha256, computeLegacyV1ReceiptSha256 } from "../lib/quantum/evidence-receipt.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (p) => readFileSync(path.join(ROOT, p), "utf8")

// Decision 1: archived hardware records are HARDWARE_REPORTED; HARDWARE_ATTESTED is for provider-verified jobs only.
test("decision 1: no ledger record carries HARDWARE_ATTESTED; hardware records are HARDWARE_REPORTED", () => {
  const hardware = VERIFIED_EVIDENCE_LEDGER.filter((r) => r.evidenceTag === "HARDWARE")
  assert.ok(hardware.length > 0)
  for (const r of VERIFIED_EVIDENCE_LEDGER) assert.notEqual(r.evidenceClass, "HARDWARE_ATTESTED", r.id)
  for (const r of hardware) {
    assert.equal(r.evidenceClass, "HARDWARE_REPORTED", r.id)
    assert.equal(canonicalFromLedger(r).evidenceClass, "HARDWARE_REPORTED", r.id)
  }
  assert.doesNotMatch(read("components/workbench/quantum-workspace.tsx"), /Hardware-Attested QPU Benchmarks/)
})

// Decision 2: /quantum-hardware is retired with a permanent (308) redirect to /verify, and nothing links to it.
test("decision 2: /quantum-hardware is retired and permanently redirected to /verify", async () => {
  assert.ok(existsSync(path.join(ROOT, "app/verify/page.tsx")))
  assert.ok(!existsSync(path.join(ROOT, "app/quantum-hardware")))
  const { default: config } = await import("../next.config.mjs")
  const redirects = await config.redirects()
  for (const source of ["/quantum-hardware", "/quantum-hardware/:path*"]) {
    const rule = redirects.find((r) => r.source === source)
    assert.ok(rule, source)
    assert.equal(rule.destination, "/verify")
    assert.equal(rule.permanent, true) // Next.js answers 308 for permanent redirects
    assert.equal(rule.has, undefined)
  }
})

test("decision 2: no page or component links to /quantum-hardware", () => {
  const hits = []
  const walk = (dir) => {
    for (const name of readdirSync(path.join(ROOT, dir))) {
      const rel = path.join(dir, name)
      if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel)
      else if (/\.(tsx?|mdx?)$/.test(name) && /["'`(]\/quantum-hardware\b/.test(read(rel))) hits.push(rel)
    }
  }
  for (const dir of ["app", "components", "lib", "content"]) if (existsSync(path.join(ROOT, dir))) walk(dir)
  assert.deepEqual(hits, [])
})

// Decision 3: counts stay as they are; reset metadata is added beside them and reset_count goes in the receipt.
const RESET_CONDITIONAL = `OPENQASM 3.0;
qubit[2] q;
bit[1] a;
bit[1] b;
ry(1.1) q[0];
reset q[0];
h q[1];
a[0] = measure q[1];
ry(0.7) q[0];
if (a[0] == 1) { reset q[0]; }
b[0] = measure q[0];
`

test("decision 3: each reset is reported with its qubit, step and exact pre-reset |1> probability", () => {
  const sim = simulateSource(RESET_CONDITIONAL, { shots: 2000, seed: 11, noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 } })
  assert.equal(sim.ok, true)
  assert.equal(sim.resetEvents.length, 2)
  const [first, second] = sim.resetEvents
  assert.deepEqual([first.qubit, first.step, first.firedShots, first.postReset], [0, 1, 2000, 0])
  assert.ok(Math.abs(first.meanPreResetP1 - Math.sin(0.55) ** 2) < 1e-6)
  assert.equal(second.qubit, 0)
  assert.ok(second.firedShots > 0 && second.firedShots < 2000, "conditional reset runs in some shots only")
  assert.ok(Math.abs(second.meanPreResetP1 - Math.sin(0.35) ** 2) < 1e-6)
  assert.equal(sim.receipt.reset_count, 2)
})

test("decision 3: reset_count is outside the receipt hash, so existing verifiers still recompute it", () => {
  const sim = simulateSource(RESET_CONDITIONAL, { shots: 500, seed: 5, timestamp: "2026-12-21T00:00:00.000Z" })
  const out = computeLegacyV1OutputSha256(sim.counts, sim.shots, sim.seed, sim.noise, sim.compile.numQubits, sim.compile.qasmSha256)
  assert.equal(out, sim.receipt.output_sha256)
  const rcpt = computeLegacyV1ReceiptSha256({
    engine: sim.receipt.engine, evidence_class: "SIMULATED", hardware: false, output_sha256: out,
    qasm_sha256: sim.compile.qasmSha256, seed: sim.seed, shots: sim.shots, source_sha256: sim.compile.sourceSha256,
    timestamp: sim.receipt.timestamp,
  })
  assert.equal(rcpt, sim.receipt.receipt_sha256)
})

test("decision 3: a circuit without resets has no reset events and no reset_count", () => {
  const sim = simulateSource(`OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];\n`, { shots: 64, seed: 1 })
  assert.deepEqual(sim.resetEvents, [])
  assert.equal("reset_count" in sim.receipt, false)
})

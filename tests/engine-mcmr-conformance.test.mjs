// Cross-runtime MCMR & Dynamic-Circuit Golden Conformance Suite (dnalang-core v0.4.0 <-> engine.ts)
// Uses Node's native `node:test` runner (`node scripts/run-tests.mjs`), zero Vitest dependencies.
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"

import { MAX_QUBITS, compileSource, simulateSource } from "../lib/quantum/engine.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const FIXTURE_PATH = path.join(ROOT, "lib/quantum/__fixtures__/dnalang_core_mcmr_v040.json")
const fixtureBundle = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"))
const NOISELESS = { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 }

function reverseBitstring(bits) {
  return bits.split("").reverse().join("")
}

function toCanonicalC0ToCnCounts(counts, engineIsLittleEndian) {
  if (!engineIsLittleEndian) return counts
  const mapped = {}
  for (const [bits, cnt] of Object.entries(counts)) {
    const key = reverseBitstring(bits)
    mapped[key] = (mapped[key] ?? 0) + cnt
  }
  return mapped
}

function computeTotalVariationDistance(observedCounts, totalShots, expectedProbs) {
  const allKeys = new Set([...Object.keys(observedCounts), ...Object.keys(expectedProbs)])
  let l1Sum = 0
  for (const key of allKeys) {
    const pObs = (observedCounts[key] ?? 0) / totalShots
    const pExp = expectedProbs[key] ?? 0
    l1Sum += Math.abs(pObs - pExp)
  }
  return 0.5 * l1Sum
}

// RFC 8785 JCS serializer for flat {id, num_cbits, num_qubits, qasm3} logical spec cross-check
function computeLogicalSpecLcid(fixture) {
  const ordered = {
    id: fixture.id,
    num_cbits: fixture.num_cbits,
    num_qubits: fixture.num_qubits,
    qasm3: fixture.qasm3.trim(),
  }
  for (const k of ["num_cbits", "num_qubits"]) {
    assert.ok(Number.isSafeInteger(ordered[k]), `${fixture.id}.${k} must be an IEEE-754 safe integer`)
  }
  const jcs = JSON.stringify(ordered)
  return "sha256:" + createHash("sha256").update(Buffer.from(jcs, "utf8")).digest("hex")
}

function detectEngineLittleEndian() {
  const canaryQasm = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[2] q;",
    "bit[2] c;",
    "x q[0];",
    "c[0] = measure q[0];",
    "c[1] = measure q[1];",
  ].join("\n")
  const sim = simulateSource(canaryQasm, { shots: 64, seed: fixtureBundle.seed, noise: NOISELESS })
  assert.equal(sim.ok, true)
  if (sim.counts["01"] === 64) return true
  if (sim.counts["10"] === 64) return false
  throw new Error(`Endianness canary failed to produce deterministic single bitstring: ${JSON.stringify(sim.counts)}`)
}

const ENGINE_LITTLE_ENDIAN = detectEngineLittleEndian()

test("MCMR fixture bundle carries valid RFC 8785 LCIDs and safe int53 metadata", () => {
  assert.equal(fixtureBundle.schema, "dnalang.conformance.mcmr_fixtures.v1")
  assert.equal(fixtureBundle.fixtures.length, 7)
  assert.ok(Number.isSafeInteger(fixtureBundle.seed))
  assert.ok(Number.isSafeInteger(fixtureBundle.default_shots))

  for (const fx of fixtureBundle.fixtures) {
    assert.equal(fx.lcid, computeLogicalSpecLcid(fx), `${fx.id} cross-runtime RFC 8785 LCID mismatch`)
    const sumP = Object.values(fx.expected_probs_c0_to_cn).reduce((acc, v) => acc + v, 0)
    assert.ok(Math.abs(sumP - 1.0) < 1e-9, `${fx.id} expected probabilities must sum to 1.0`)
  }
})

test("engine.ts enforces MAX_QUBITS = 12 ceiling, QAL-COMP-004 conditional-measure refusal, and simulator provenance", () => {
  assert.equal(MAX_QUBITS, 12)

  const sim = simulateSource(fixtureBundle.fixtures[0].qasm3, {
    shots: 128,
    seed: fixtureBundle.seed,
    noise: NOISELESS,
  })
  assert.equal(sim.ok, true)
  assert.equal(sim.receipt.hardware, false)
  assert.ok(["SIMULATED", "SIMULATOR_MEASURED", "CLASSICAL_SIMULATION"].includes(sim.receipt.evidence_class))

  // 13-qubit MCMR circuit must fail closed above the 12-qubit browser cap
  const overCap = simulateSource(
    'OPENQASM 3.0; include "stdgates.inc"; qubit[13] q; bit[1] c; x q[12]; reset q[12]; c[0] = measure q[12];',
    { shots: 64, seed: fixtureBundle.seed, noise: NOISELESS },
  )
  assert.equal(overCap.ok, false)

  // QAL-COMP-004: measurement inside classical `if (...)` must fail closed at compile time
  const condMeas = compileSource(
    'OPENQASM 3.0; qubit[2] q; bit[2] c; c[0] = measure q[0]; if (c[0] == 1) { c[1] = measure q[1]; }',
  )
  assert.equal(condMeas.ok, false)
})

for (const fixture of fixtureBundle.fixtures) {
  test(`MCMR golden vector ${fixture.id} (${fixture.name}) matches dnalang-core v0.4.0 probabilities and reset trace`, () => {
    const sim = simulateSource(fixture.qasm3, {
      shots: fixtureBundle.default_shots,
      seed: fixtureBundle.seed,
      noise: NOISELESS,
    })
    assert.equal(sim.ok, true, `${fixture.id} simulation failed: ${JSON.stringify(sim.diagnostics)}`)
    assert.equal(sim.receipt.hardware, false)
    assert.equal(sim.shots, fixtureBundle.default_shots)

    const canonicalCounts = toCanonicalC0ToCnCounts(sim.counts, ENGINE_LITTLE_ENDIAN)
    const tvd = computeTotalVariationDistance(canonicalCounts, sim.shots, fixture.expected_probs_c0_to_cn)
    assert.ok(
      tvd <= fixture.tvd_tolerance,
      `${fixture.id} TVD ${tvd.toFixed(5)} exceeded tolerance ${fixture.tvd_tolerance}`,
    )

    const actualResetCount = sim.receipt.reset_count ?? 0
    assert.equal(actualResetCount, fixture.expected_reset_count, `${fixture.id} reset_count mismatch`)
    assert.equal(sim.resetEvents.length, fixture.expected_reset_events.length, `${fixture.id} resetEvents length`)

    fixture.expected_reset_events.forEach((expEv, idx) => {
      const actEv = sim.resetEvents[idx]
      assert.equal(actEv.qubit, expEv.qubit, `${fixture.id} resetEvents[${idx}].qubit`)
      assert.equal(actEv.postReset, expEv.post_reset, `${fixture.id} resetEvents[${idx}].postReset`)
      assert.equal(actEv.firedShots, expEv.fired_shots, `${fixture.id} resetEvents[${idx}].firedShots`)
      if (expEv.pre_reset_p1 === null) {
        assert.equal(actEv.meanPreResetP1, null, `${fixture.id} untaken conditional reset must report null meanPreResetP1`)
      } else {
        assert.ok(
          Math.abs(actEv.meanPreResetP1 - expEv.pre_reset_p1) <= expEv.pre_reset_tolerance,
          `${fixture.id} resetEvents[${idx}].meanPreResetP1 ${actEv.meanPreResetP1} != ${expEv.pre_reset_p1}`,
        )
      }
    })
  })
}

test("MCM-006 verifies teleported target marginal P(q2 = 1) = 0.75 across all 4 Bell branches", () => {
  const mcm006 = fixtureBundle.fixtures.find((f) => f.id === "MCM-006")
  const sim = simulateSource(mcm006.qasm3, {
    shots: fixtureBundle.default_shots,
    seed: fixtureBundle.seed,
    noise: NOISELESS,
  })
  const canonicalCounts = toCanonicalC0ToCnCounts(sim.counts, ENGINE_LITTLE_ENDIAN)
  for (const branch of ["00", "01", "10", "11"]) {
    const n0 = canonicalCounts[`${branch}0`] ?? 0
    const n1 = canonicalCounts[`${branch}1`] ?? 0
    const branchTotal = n0 + n1
    assert.ok(branchTotal > 750, `Bell branch ${branch} under-sampled: ${branchTotal}`)
    const condP1 = n1 / branchTotal
    assert.ok(Math.abs(condP1 - 0.75) <= 0.055, `Bell branch ${branch} conditional P1=${condP1}`)
  }
})

test("MCM-002 reproduces identical histograms and resetEvents across seeded deterministic reruns", () => {
  const mcm002 = fixtureBundle.fixtures.find((f) => f.id === "MCM-002")
  const runA = simulateSource(mcm002.qasm3, { shots: 1024, seed: 20261221, noise: NOISELESS })
  const runB = simulateSource(mcm002.qasm3, { shots: 1024, seed: 20261221, noise: NOISELESS })
  assert.deepEqual(runA.counts, runB.counts)
  assert.deepEqual(runA.resetEvents, runB.resetEvents)
})

test("scripts/check_brand_hygiene.sh passes on repo and blocks planted .sh1ft / mock-zenodo / SYS-024 leaks", () => {
  const script = path.join(ROOT, "scripts/check_brand_hygiene.sh")
  execFileSync("bash", [script], { cwd: ROOT, stdio: "pipe" })

  const sandbox = mkdtempSync(path.join(tmpdir(), "qal-hygiene-"))
  try {
    mkdirSync(path.join(sandbox, "lib/forensics"), { recursive: true })
    mkdirSync(path.join(sandbox, "app"), { recursive: true })
    // Allowlisted forensic/errata disclosure must pass
    writeFileSync(
      path.join(sandbox, "lib/forensics/ERRATA_SYS024.md"),
      "Historical audit: phi_estimation = 0.782, theta_lock = 51.843, and 136-bit negentropy are REFUTED (C-000124).\n",
    )
    execFileSync("bash", [script, sandbox], { cwd: ROOT, stdio: "pipe" })

    // Non-allowlisted leak must fail closed
    for (const badToken of [
      "Welcome to .sh1ft Quantum",
      "DOI: 10.1234/fake-doi",
      "record: mock-zenodo-42",
      "const phi_estimation = 0.782;",
      "const theta_lock = 51.843;",
      "claim: 136-bit negentropy advantage",
    ]) {
      writeFileSync(path.join(sandbox, "app/leak.tsx"), `${badToken}\n`)
      assert.throws(() => execFileSync("bash", [script, sandbox], { cwd: ROOT, stdio: "pipe" }), badToken)
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})

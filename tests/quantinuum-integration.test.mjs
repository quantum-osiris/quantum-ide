// Quantinuum Nexus Integration tests (QNT-01 through QNT-04)
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  BENCHMARK_BACKENDS,
  BenchmarkRequestSchema,
  benchmarkMatrixToCsv,
  runMultiBackendBenchmark,
} from "../lib/osiris/benchmarks.ts"
import { VAULT_PROVIDER_IDS } from "../lib/osiris/oauth-providers.ts"
import {
  HARD_MAX_QUANTINUUM_SHOTS,
  checkQuantinuumConnection,
  classifyQuantinuumTarget,
  estimateQuantinuumHqc,
  lowerToQuantinuumQasm,
  pollQuantinuumJob,
  runSyntaxCheck,
  submitQuantinuumJob,
} from "../lib/osiris/providers/quantinuum.ts"
import { QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("QNT-02: DNA-Lang and OpenQASM 3.0 lower to Quantinuum OpenQASM 2.0 preserving mid-circuit measurement, reset, and classical control", () => {
  // DNA-Lang Bell pair lowering
  const bell = lowerToQuantinuumQasm(QUANTUM_TEMPLATES[0].source, "dna-lang", {
    "tket-opt-level": 2,
    "no-opt": false,
    "no-reduce": false,
  })
  assert.equal(bell.ok, true)
  assert.match(bell.qasm2, /^OPENQASM 2\.0;/)
  assert.match(bell.qasm2, /include "qelib1\.inc";/)
  assert.match(bell.qasm2, /qreg q\[2\];/)
  assert.match(bell.qasm2, /measure q\[0\] -> c\[0\];/)
  assert.equal(bell.compilerOptions["tket-opt-level"], 2)

  // OpenQASM 3.0 with mid-circuit measurement, reset, and classical conditional feed-forward
  const dynamicCircuit = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[2] q;",
    "bit[2] c;",
    "h q[0];",
    "cx q[0], q[1];",
    "c[0] = measure q[0];",
    "reset q[0];",
    "if (c[0] == 1) { x q[1]; }",
    "c[1] = measure q[1];",
  ].join("\n")

  const lowered = lowerToQuantinuumQasm(dynamicCircuit, "openqasm3")
  assert.equal(lowered.ok, true)
  assert.equal(lowered.hasMidCircuitMeasurement, true)
  assert.equal(lowered.hasReset, true)
  assert.equal(lowered.hasClassicalControl, true)
  assert.match(lowered.qasm2, /measure q\[0\] -> c\[0\];/)
  assert.match(lowered.qasm2, /reset q\[0\];/)
  assert.match(lowered.qasm2, /if\(c\[0\]==1\) x q\[1\];/)
})

test("QNT-02 & QNT-03: H2-1SC syntax check is Tier 1 free SIMULATED; H2-1E emulator never sets hardware=true", async () => {
  assert.equal(classifyQuantinuumTarget("H2-1SC").tier, 1)
  assert.equal(estimateQuantinuumHqc("H2-1SC", 10, 20, 1000), 0)
  assert.equal(classifyQuantinuumTarget("H2-1E").tier, 2)
  assert.equal(classifyQuantinuumTarget("Helios").tier, 3)

  const calls = []
  const mockFetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null
    calls.push({ url, machine: body?.machine })
    return {
      ok: true,
      status: 200,
      json: async () => ({ job: `qnt-job-${calls.length}`, cost: body?.machine === "H2-1SC" ? 0 : 1.25 }),
    }
  }

  const circuit = lowerToQuantinuumQasm(QUANTUM_TEMPLATES[0].source)
  const sc = await runSyntaxCheck(circuit, "H2-1SC", { apiToken: "qnt_secret_123456" }, mockFetch)
  assert.equal(sc.ok, true)
  assert.equal(sc.tier, 1)
  assert.equal(sc.hardware, false)
  assert.equal(sc.evidenceClass, "SIMULATED")
  assert.equal(sc.hqcCost, 0)

  // Emulator automatically runs H2-1SC pre-flight first and NEVER claims hardware=true or HARDWARE_ATTESTED
  calls.length = 0
  const emu = await submitQuantinuumJob(
    {
      target: "H2-1E",
      source: QUANTUM_TEMPLATES[0].source,
      shots: 256,
      maxHqc: 20,
      approvedTier3: false,
      credentials: { apiToken: "qnt_secret_123456" },
    },
    mockFetch,
  )
  assert.equal(emu.ok, true)
  assert.equal(emu.hardware, false)
  assert.equal(emu.evidenceClass, "SIMULATED")
  assert.equal(emu.syntaxCheckPassed, true)
  assert.deepEqual(
    calls.map((c) => c.machine),
    ["H2-1SC", "H2-1E"],
  )

  // Poll on emulator NEVER sets hardware=true even when completed
  const emuPoll = await pollQuantinuumJob(
    "qnt-job-2",
    "H2-1E",
    { apiToken: "qnt_secret_123456" },
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: "completed", counts: { "00": 128, "11": 128 }, cost: 1.25 }),
    }),
  )
  assert.equal(emuPoll.ok, true)
  assert.equal(emuPoll.hardware, false)
  assert.equal(emuPoll.evidenceClass, "SIMULATED")
})

test("QNT-03: live hardware targets fail closed 403 without Tier 3 approval, enforce shot/HQC caps, and attest hardware when approved", async () => {
  // Missing Tier 3 approval -> 403 refusal without hitting Nexus
  let called = false
  const denied = await submitQuantinuumJob(
    {
      target: "H2-1",
      source: QUANTUM_TEMPLATES[0].source,
      shots: 100,
      maxHqc: 50,
      approvedTier3: false,
      credentials: { apiToken: "qnt_secret_123456" },
    },
    async () => {
      called = true
      throw new Error("should not call network")
    },
  )
  assert.equal(denied.ok, false)
  assert.equal(denied.status, 403)
  assert.equal(denied.hardware, false)
  assert.equal(called, false)

  // Exceeding hard shot cap (> 10,000) rejected
  const tooManyShots = await submitQuantinuumJob({
    target: "H2-1",
    source: QUANTUM_TEMPLATES[0].source,
    shots: HARD_MAX_QUANTINUUM_SHOTS + 1,
    approvedTier3: true,
    credentials: { apiToken: "qnt_secret_123456" },
  })
  assert.equal(tooManyShots.ok, false)
  assert.equal(tooManyShots.status, 400)

  // Approved live Helios run executes H2-1SC pre-flight then Helios and attests HARDWARE_ATTESTED
  const machines = []
  const live = await submitQuantinuumJob(
    {
      target: "Helios",
      source: QUANTUM_TEMPLATES[0].source,
      shots: 100,
      maxHqc: 50,
      approvedTier3: true,
      credentials: { apiToken: "qnt_secret_123456" },
    },
    async (_url, init) => {
      const body = JSON.parse(init.body)
      machines.push(body.machine)
      return {
        ok: true,
        status: 200,
        json: async () => ({
          job: "nexus-helios-98q-001",
          cost: 2.4,
          counts: { "00": 51, "11": 49 },
          calibration: { fidelity_2q: 0.9987 },
        }),
      }
    },
  )
  assert.equal(live.ok, true)
  assert.equal(live.hardware, true)
  assert.equal(live.evidenceClass, "HARDWARE_ATTESTED")
  assert.equal(live.providerJobId, "nexus-helios-98q-001")
  assert.deepEqual(machines, ["H2-1SC", "Helios"])

  const conn = await checkQuantinuumConnection({ apiToken: "qnt_secret_123456" }, async () => ({
    ok: true,
    status: 200,
    json: async () => ({ backends: [{ name: "H2-1SC" }, { name: "H2-1E" }, { name: "H2-1" }, { name: "Helios" }] }),
  }))
  assert.equal(conn.ok, true)
  assert.ok(conn.targets.includes("Helios"))
})

test("QNT-01 & QNT-04: vault catalog, SQL migration, routes, and Multi-QPU benchmark matrix include Quantinuum H2-1 & Helios", () => {
  assert.ok(VAULT_PROVIDER_IDS.includes("quantinuum_nexus"))
  assert.ok(BENCHMARK_BACKENDS.includes("quantinuum_h2_1"))
  assert.ok(BENCHMARK_BACKENDS.includes("quantinuum_helios"))

  const req = BenchmarkRequestSchema.parse({
    source: QUANTUM_TEMPLATES[0].source,
    shots: 500,
    seed: 42,
    backends: ["qccd", "quantinuum_h2_1", "quantinuum_helios"],
  })
  const out = runMultiBackendBenchmark(req)
  assert.equal(out.ok, true)

  const qccd = out.results.find((r) => r.backend === "qccd")
  assert.equal(qccd.evidenceClass, "SIMULATED")
  assert.equal(qccd.hardware, false)

  const h2 = out.results.find((r) => r.backend === "quantinuum_h2_1")
  assert.equal(h2.status, "REQUIRES_TIER3_QPU_APPROVAL")
  assert.equal(h2.evidenceClass, "STATIC_ESTIMATE")
  assert.equal(h2.hardware, false)
  assert.ok(typeof h2.estimatedHqc === "number" && h2.estimatedHqc > 0)

  const helios = out.results.find((r) => r.backend === "quantinuum_helios")
  assert.equal(helios.status, "REQUIRES_TIER3_QPU_APPROVAL")
  assert.ok(typeof helios.estimatedHqc === "number" && helios.estimatedHqc > h2.estimatedHqc)

  const csv = benchmarkMatrixToCsv(out.results)
  assert.match(csv, /estimatedHqc/)
  assert.match(csv, /quantinuum_h2_1,hardware_estimate,REQUIRES_TIER3_QPU_APPROVAL,STATIC_ESTIMATE,false/)
  assert.match(csv, /quantinuum_helios,hardware_estimate,REQUIRES_TIER3_QPU_APPROVAL,STATIC_ESTIMATE,false/)

  const testRoute = read("app/api/osiris/providers/quantinuum/test/route.ts")
  assert.match(testRoute, /401/)
  assert.match(testRoute, /403/)
  assert.match(testRoute, /Cache-Control.*no-store/)

  const submitRoute = read("app/api/osiris/providers/quantinuum/submit/route.ts")
  assert.match(submitRoute, /verifyApprovalToken/)
  assert.match(submitRoute, /403/)
  assert.match(submitRoute, /verified_dispositions/)
  assert.match(submitRoute, /Cache-Control.*no-store/)

  const sql = read("supabase/migrations/20261121000006_osiris_quantinuum_nexus_provider.sql")
  assert.match(sql, /'quantinuum_nexus'/)
  assert.match(sql, /verified_dispositions_hardware_attestation_check/)
})

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import {
  executeTier1WithCapabilityFallback,
  resolveTier1CommandSource,
  shouldFallbackToInProcessTier1,
} from "../lib/osiris/cli-fallback-policy.ts"
import {
  analyzeAndOptimizeCircuit,
  compareProposalWithBaseline,
  extractProposedCircuit,
  validateCircuitProposal,
  verifyCircuitSemanticEquivalence,
} from "../lib/osiris/copilot-circuit.ts"
import { sha256Utf8 } from "../lib/osiris/run-inputs.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const BELL = `organism Bell {
  gene bell_pair() on a, b {
    helix a;
    bond a, b;
    cleave a -> ca;
    cleave b -> cb;
  }
  genome { bell_pair() @ [0, 1]; }
}`
const FILE = "bell.dna"
const NOISE = "ideal"

function localTier1(command, source) {
  const inputSha256 = sha256Utf8(source)
  const compiled = compileSource(source)
  if (command.cmd === "compile") {
    return Promise.resolve({
      ok: compiled.ok,
      exitCode: compiled.ok ? 0 : 1,
      inputSha256,
      diagnostics: compiled.diagnostics,
    })
  }
  const simulated = simulateSource(source, { shots: command.shots, seed: command.seed, noise: {
    depolarizing1Q: 0,
    depolarizing2Q: 0,
    readoutError: 0,
  } })
  return Promise.resolve({ ok: simulated.ok, exitCode: simulated.ok ? 0 : 1, inputSha256, simulated })
}

test("proposal extraction removes only a Markdown fence and preserves executable lines", () => {
  const source = "OPENQASM 3.0;\nqubit[1] q;\nreset q[1];\nif (c[0] == 1) x q[0];"
  assert.equal(extractProposedCircuit(`\`\`\`qasm\n${source}\n\`\`\``), source)
  assert.equal(extractProposedCircuit(source), source)
  assert.ok(extractProposedCircuit(source).includes("reset q[1];"))
  assert.ok(extractProposedCircuit(source).includes("if (c[0] == 1) x q[0];"))
})

test("unsupported reset and conditional proposals remain unchanged and do not simulate", async () => {
  for (const source of [
    "OPENQASM 3.0;\nqubit[1] q;\nreset q[1];",
    "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nif (c[0] == 1) x q[0];",
  ]) {
    const calls = []
    const result = await validateCircuitProposal({
      rawSource: source,
      filePath: "candidate.qasm",
      noiseModel: NOISE,
      run: async (command, executedSource) => {
        calls.push({ command, source: executedSource })
        return localTier1(command, executedSource)
      },
    })
    assert.equal(result.source, source)
    assert.equal(result.compile.ok, false)
    assert.equal(result.simulation, null)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].source, source)
  }
})

test("invalid generated source stays invalid; compile failure cannot become a simulation success", async () => {
  const source = "this is not a circuit"
  let simulationCalls = 0
  const result = await validateCircuitProposal({
    rawSource: source,
    filePath: FILE,
    noiseModel: NOISE,
    run: async (command, executedSource) => {
      if (command.cmd === "sim") simulationCalls++
      return localTier1(command, executedSource)
    },
  })
  assert.equal(result.source, source)
  assert.equal(result.sourceSha256, sha256Utf8(source))
  assert.equal(result.compile.ok, false)
  assert.equal(result.simulation, null)
  assert.equal(result.executedSourceSha256, null)
  assert.equal(simulationCalls, 0)
})

test("supported circuit compiles and simulates the exact proposal bytes", async () => {
  const result = await validateCircuitProposal({
    rawSource: `\`\`\`dna\n${BELL}\n\`\`\``,
    filePath: FILE,
    noiseModel: NOISE,
    run: localTier1,
  })
  assert.equal(result.source, BELL)
  assert.equal(result.compile.ok, true)
  assert.equal(result.compileInputSha256, result.sourceSha256)
  assert.equal(result.simulation.ok, true)
  assert.equal(result.simulation.inputSha256, result.sourceSha256)
  assert.equal(result.executedSourceSha256, result.sourceSha256)
  assert.equal(Object.values(result.simulation.simulated.counts).reduce((a, b) => a + b, 0), 1024)
})

test("fallback requires a verified terminal exit-2 refusal and never accepts unverified or mismatched states", () => {
  const command = { cmd: "compile", file: FILE, target: "openqasm3" }
  const terminalRefusal = {
    ok: false,
    exitCode: 2,
    timedOut: false,
    truncated: false,
    stdout: "",
    stderr: "[worker] refused: command 'compile' is not supported by this worker (only 'sim')",
    errorCode: "UNSUPPORTED_CAPABILITY",
  }
  assert.equal(shouldFallbackToInProcessTier1(command, terminalRefusal), true)
  // Missing ok=false, exitCode=2, or stderr must fail closed
  assert.equal(shouldFallbackToInProcessTier1(command, { errorCode: "UNSUPPORTED_CAPABILITY", stderr: "refused" }), false)
  assert.equal(shouldFallbackToInProcessTier1(command, { ...terminalRefusal, stderr: "" }), false)
  assert.equal(shouldFallbackToInProcessTier1(command, { ...terminalRefusal, truncated: true }), false)
  for (const errorCode of ["SANDBOX_UNAVAILABLE", "WORKER_AUTH", "INPUT_REQUIRED", "INVALID_WORKSPACE", "WORKER_ERROR", "TIMEOUT", undefined]) {
    assert.equal(shouldFallbackToInProcessTier1(command, { ...terminalRefusal, errorCode }), false, String(errorCode))
  }
  assert.equal(
    shouldFallbackToInProcessTier1(
      { cmd: "qec-decode", syndromeFile: "syndrome.json", decoder: "mwpm" },
      terminalRefusal,
    ),
    false,
  )
})

test("source integrity: resolveTier1CommandSource never binds activeSource when command targets a different file", () => {
  const sameFile = resolveTier1CommandSource({
    command: { cmd: "sim", file: "bell.dna", shots: 1024, noiseModel: "ideal" },
    activeFile: "bell.dna",
    activeSource: BELL,
  })
  assert.equal(sameFile.targetFile, "bell.dna")
  assert.equal(sameFile.effectiveSource, BELL)

  const differentFile = resolveTier1CommandSource({
    command: { cmd: "sim", file: "other_circuit.dna", shots: 1024, noiseModel: "ideal" },
    activeFile: "bell.dna",
    activeSource: BELL,
  })
  assert.equal(differentFile.targetFile, "other_circuit.dna")
  assert.equal(differentFile.effectiveSource, undefined)

  const patchedOther = resolveTier1CommandSource({
    command: { cmd: "sim", file: "other_circuit.dna", shots: 1024, noiseModel: "ideal" },
    activeFile: "bell.dna",
    activeSource: BELL,
    proposedPatches: new Map([["other_circuit.dna", "OPENQASM 3.0;\nqubit[1] q;"]]),
  })
  assert.equal(patchedOther.effectiveSource, "OPENQASM 3.0;\nqubit[1] q;")
})

test("independent semantic equivalence verifier checks exact probabilities, Pauli <X>/<Y>/<Z> expectations, correlators, and multi-seed counts", () => {
  const basePlus = "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\nx q[1];\nx q[1];\nmeasure q -> c;"
  const candPlus = "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\nmeasure q -> c;"
  const eq = verifyCircuitSemanticEquivalence(basePlus, candPlus)
  assert.equal(eq.equivalent, true)
  assert.equal(eq.qubitExpectationsMatch, true)

  // Relative phase flip |+> -> |-> has identical Z-basis 50/50 probabilities but opposite <X> expectation (+1 vs -1)
  const candMinus = "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\nz q[0];\nmeasure q -> c;"
  const phaseDiff = verifyCircuitSemanticEquivalence(candPlus, candMinus)
  assert.equal(phaseDiff.equivalent, false)
  assert.equal(phaseDiff.qubitExpectationsMatch, false)

  // Precomputed simulation labels verify requested noiseModel, effectiveNoise, and shots
  const noisyReport = analyzeAndOptimizeCircuit(candPlus, "plus.qasm", {
    noiseModel: "qccd",
    shots: 512,
    seed: 99,
  })
  assert.equal(noisyReport.ok, true)
  assert.equal(noisyReport.baseline.noiseModel, "qccd")
  assert.equal(noisyReport.baseline.shots, 512)
  assert.equal(noisyReport.baseline.seed, 99)
  assert.match(noisyReport.baseline.effectiveNoise, /depolarizing1Q:0\.0001,depolarizing2Q:0\.0011,readoutError:0\.003/)
})

test("fallback execution is attributed and authorization refusal never invokes another backend", async () => {
  const command = { cmd: "sim", file: FILE, shots: 64, noiseModel: NOISE, seed: 7 }
  const workerRefusal = {
    ok: false,
    exitCode: 2,
    stdout: "",
    stderr: "unsupported command",
    durationMs: 1,
    artifactSha256: "a".repeat(64),
    truncated: false,
    timedOut: false,
    errorCode: "UNSUPPORTED_CAPABILITY",
  }
  let fallbackCalls = 0
  const fallback = async () => {
    fallbackCalls++
    return localTier1(command, BELL)
  }
  const used = await executeTier1WithCapabilityFallback({
    command,
    execute: async () => workerRefusal,
    fallback,
  })
  assert.equal(used.result.ok, true)
  assert.equal(used.result.inputSha256, sha256Utf8(BELL))
  assert.equal(Object.values(used.result.simulated.counts).reduce((a, b) => a + b, 0), 64)
  assert.match(used.fallbackReason, /unsupported command/)
  assert.equal(fallbackCalls, 1)

  const authRefusal = { ...workerRefusal, errorCode: "WORKER_AUTH", stderr: "token rejected" }
  const refused = await executeTier1WithCapabilityFallback({
    command,
    execute: async () => authRefusal,
    fallback,
  })
  assert.equal(refused.result.errorCode, "WORKER_AUTH")
  assert.equal(refused.fallbackReason, null)
  assert.equal(fallbackCalls, 1)
})

test("the API keeps proposals approval-gated and delegates validation to the source-preserving flow", () => {
  const route = readFileSync(path.join(ROOT, "app/api/osiris/copilot/route.ts"), "utf8")
  assert.match(route, /status: "AWAITING_USER_APPROVAL"/)
  assert.match(route, /validateCircuitProposal\(/)
  assert.match(route, /executeTier1WithCapabilityFallback/)
  assert.match(route, /\[fallback\] requested=osiris-cli-worker actual=in-process TypeScript engine/)
  assert.doesNotMatch(route, /normalizeProposedCircuit/)
})

test("sandbox refusal never triggers unsandboxed in-process fallback even if tagged", async () => {
  const command = { cmd: "sim", file: FILE, shots: 64, noiseModel: NOISE, seed: 7 }
  const sandboxRefusal = {
    ok: false,
    exitCode: 2,
    stdout: "",
    stderr: "[worker] refused: bwrap sandbox facility unavailable",
    durationMs: 1,
    artifactSha256: "b".repeat(64),
    truncated: false,
    timedOut: false,
    errorCode: "UNSUPPORTED_CAPABILITY",
  }
  assert.equal(shouldFallbackToInProcessTier1(command, sandboxRefusal), false)
  let fallbackCalled = false
  const res = await executeTier1WithCapabilityFallback({
    command,
    execute: async () => sandboxRefusal,
    fallback: async () => {
      fallbackCalled = true
      return localTier1(command, BELL)
    },
  })
  assert.equal(fallbackCalled, false)
  assert.equal(res.result.ok, false)
  assert.equal(res.fallbackReason, null)

  // Non-exit-2, timedOut, workerStatus, non-empty stdout, or ok=true never trigger fallback
  const validRefusal = {
    ok: false,
    exitCode: 2,
    stdout: "",
    stderr: "[worker] refused: unsupported capability",
    timedOut: false,
    errorCode: "UNSUPPORTED_CAPABILITY",
  }
  assert.equal(shouldFallbackToInProcessTier1(command, validRefusal), true)
  assert.equal(shouldFallbackToInProcessTier1(command, { ...validRefusal, ok: true }), false)
  assert.equal(shouldFallbackToInProcessTier1(command, { ...validRefusal, exitCode: 1 }), false)
  assert.equal(shouldFallbackToInProcessTier1(command, { ...validRefusal, timedOut: true }), false)
  assert.equal(shouldFallbackToInProcessTier1(command, { ...validRefusal, workerStatus: "in_progress" }), false)
  assert.equal(shouldFallbackToInProcessTier1(command, { ...validRefusal, stdout: "partial output" }), false)

  const cliRoute = readFileSync(path.join(ROOT, "app/api/osiris/cli/route.ts"), "utf8")
  const copilotRoute = readFileSync(path.join(ROOT, "app/api/osiris/copilot/route.ts"), "utf8")
  assert.match(cliRoute, /executeTier1WithCapabilityFallback/)
  assert.match(copilotRoute, /runWriterClient\(\)/)
})

test("golden acceptance: helios_qec_starter.qasm deterministic optimizer reduces depth 9 -> 8 and preserves X flip and syndrome counts", () => {
  const helios = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    "qubit[5] q;",
    "bit[5] c;",
    "// 3 data qubits q[0..2] + 2 syndrome ancillas q[3..4] (QCCD all-to-all)",
    "h q[0];",
    "cx q[0], q[1];",
    "cx q[0], q[2];",
    "x q[1];",
    "cx q[0], q[3];",
    "cx q[1], q[3];",
    "cx q[1], q[4];",
    "cx q[2], q[4];",
    "measure q -> c;",
  ].join("\n")

  const report = analyzeAndOptimizeCircuit(helios, "helios_qec_starter.qasm")
  assert.equal(report.ok, true)
  assert.equal(report.baseline.metrics.numQubits, 5)
  assert.equal(report.baseline.metrics.depth, 9)
  assert.equal(report.baseline.metrics.twoQubitGates, 6)
  assert.equal(report.candidate.found, true)
  assert.equal(report.candidate.metrics?.depth, 8)
  assert.equal(report.candidate.metrics?.twoQubitGates, 6)
  assert.equal(report.candidate.semanticsPreserved, true)
  assert.deepEqual(report.candidate.counts, report.baseline.counts)
  assert.ok(report.candidate.source?.includes("x q[1];"))
  assert.match(report.candidate.receiptSha256 ?? "", /^[0-9a-f]{64}$/)

  const cmp = compareProposalWithBaseline(helios, report.candidate.source)
  assert.equal(cmp.baselineMetrics?.depth, 9)
  assert.equal(cmp.candidateMetrics?.depth, 8)
  assert.equal(cmp.semanticsPreserved, true)

  // Minimal-depth Bell circuit reports no improvement rather than fabricating one
  const bellReport = analyzeAndOptimizeCircuit(BELL, "bell.dna")
  assert.equal(bellReport.ok, true)
  assert.equal(bellReport.candidate.found, false)
})

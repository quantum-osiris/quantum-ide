import test from "node:test"
import assert from "node:assert/strict"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import {
  buildWorkbenchContextSnapshot,
  formatWorkbenchSnapshotForPrompt,
  generateDynamicPrompts,
} from "../lib/osiris/workbench-context.ts"
import { runDeterministicCopilotTurn } from "../lib/osiris/copilot-tools.ts"

const bell = {
  activeFile: "bell.qasm",
  activeSource: "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nmeasure q -> c;",
}
const heron = { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.012 }
const run = { ...bell, shots: 4096, seed: 73, noiseModel: "heron_r2" }
const simResult = simulateSource(run.activeSource, { shots: run.shots, seed: run.seed, noise: heron })
const snapshot = (overrides = {}) => buildWorkbenchContextSnapshot({ ...run, simResult, ...overrides })
const chip = (ctx, id) => {
  const found = generateDynamicPrompts(ctx).find((item) => item.id === id)
  assert.ok(found, id)
  return found
}

test("stale data never supplies outcomes, entropy or receipt to Copilot, even if callers omit the flag", () => {
  const ctx = snapshot()
  assert.equal(ctx.simulation.hasResult, true)
  assert.equal(ctx.simulation.receiptSha256, simResult.receipt.receipt_sha256)
  assert.match(formatWorkbenchSnapshotForPrompt(ctx), /FRESH .*hardware=false.*entropy=.*top=\{/)
  for (const changes of [
    { isResultStale: true },
    { activeSource: bell.activeSource + "\n// edited", compiled: simResult.compile },
    { shots: 256 },
    { seed: 11 },
    { noiseModel: "qccd" },
    { noiseModel: "ideal" },
  ]) {
    const stale = snapshot({ ...changes, receiptSha256: "previous-receipt" })
    assert.equal(stale.simulation.isStale, true)
    assert.equal(stale.simulation.hasResult, false)
    assert.deepEqual(stale.simulation.topBitstrings, [])
    assert.equal(stale.simulation.entropyBits, 0)
    assert.equal(stale.simulation.receiptSha256, null)
    assert.doesNotMatch(formatWorkbenchSnapshotForPrompt(stale), /entropy=|top=|previous-receipt|FRESH/)
    if (changes.activeSource) assert.equal(stale.sourceSha256, compileSource(changes.activeSource).sourceSha256)
  }
  const refresh = chip(snapshot({ shots: 256, seed: 11, noiseModel: "ideal" }), "refresh-stale-simulation")
  assert.match(refresh.label, /256 shots .*seed 11 .*ideal/)
  assert.doesNotMatch(refresh.prompt, /4096|73|QCCD|Heavy-Hex|[Bb]enchmark/)
  const noRun = buildWorkbenchContextSnapshot(bell)
  assert.match(formatWorkbenchSnapshotForPrompt(noRun), /NO RESULT/)
  assert.doesNotMatch(formatWorkbenchSnapshotForPrompt(noRun), /FRESH|top=|entropy=/)
})

test("a noisy Bell mode is a frequency and comparison uses all outcomes in a separate local experiment", () => {
  const comparison = chip(snapshot(), "diagnose-noisy-leakage")
  const mode = simResult.topOutcomes[0]
  assert.ok(comparison.label.includes(`|${mode.bitstring}⟩ ${mode.count}/4096`))
  assert.doesNotMatch(comparison.label + comparison.prompt, /leakage|phase.flip|confusion|survival/i)
  assert.equal(comparison.preferLocalEngine, true)
  const turn = runDeterministicCopilotTurn({ ...bell, prompt: comparison.prompt })
  assert.deepEqual(turn.toolCalls.map((t) => t.tool), ["benchmark_topology"])
  assert.equal(turn.patch, null)
  assert.match(turn.replyText, /hardware=false/)
  assert.match(turn.replyText, /512 shots per profile, seed 42/)
  const ideal = simulateSource(bell.activeSource, { shots: 512, seed: 42 })
  const noisy = simulateSource(bell.activeSource, { shots: 512, seed: 42, noise: heron })
  const distance = ["00", "01", "10", "11"].reduce(
    (sum, key) => sum + Math.abs((ideal.counts[key] ?? 0) - (noisy.counts[key] ?? 0)), 0,
  ) / (2 * 512)
  assert.equal(turn.toolCalls[0].output.simulation.heronTvd, distance)
  const idealCtx = buildWorkbenchContextSnapshot({ ...bell, simResult: ideal })
  assert.match(chip(idealCtx, "stress-test-heron-qccd").label, /\/512/)
})

test("prior art routes to the ledger before matching feed-forward or file names as patch requests", () => {
  const source = "OPENQASM 3.0;\nqubit[2] q;\nbit[1] c;\nh q[0];\nc[0] = measure q[0];\nif (c[0] == 1) { x q[1]; }"
  const params = { activeFile: "private-repair-laflamme.qasm", activeSource: source }
  const prior = chip(buildWorkbenchContextSnapshot(params), "research-radar-prior-art")
  assert.match(prior.prompt, /mid-circuit measurement and feed-forward/)
  assert.doesNotMatch(prior.prompt + prior.label, /private|Laflamme|syndrome|QEC/i)
  assert.match(chip(snapshot(), "research-radar-prior-art").label, /Bell state/)
  const turn = runDeterministicCopilotTurn({ ...params, prompt: prior.prompt })
  assert.deepEqual(turn.toolCalls.map((t) => t.tool), ["search_local_ledger"])
  assert.equal(turn.toolCalls[0].output.provenance, "LOCAL_LEDGER")
  assert.equal(turn.patch, null)
})

test("Radar titles and abstracts remain references even if they contain edit commands", () => {
  const prompt = 'Compare my active file (bell.qasm) against "Laflamme" [Zenodo] (DOI example): Replace Toffoli with feed-forward'
  const turn = runDeterministicCopilotTurn({ ...bell, prompt })
  assert.deepEqual(turn.toolCalls.map((t) => t.tool), ["parse_ast"])
  assert.match(turn.replyText, /2 qubits · depth/)
  assert.match(turn.replyText, /metadata alone/)
  assert.equal(turn.patch, null)
  assert.equal(turn.equivalenceClassification, null)
})

test("wide circuits retain their scoped verdict and never invent a histogram or optimality proof", () => {
  const params = { activeFile: "wide.qasm", activeSource: "OPENQASM 3.0;\nqubit[16] q;\nh q[0];\nx q[1];\nx q[1];" }
  const ctx = buildWorkbenchContextSnapshot({ ...params, isResultStale: true })
  const audit = chip(ctx, "audit-pass-schedule")
  assert.match(audit.label, /UNVERIFIED-EQUIVALENCE/)
  assert.doesNotMatch(audit.prompt + formatWorkbenchSnapshotForPrompt(ctx), /verified pass schedule|certified local windows|already minimal/i)
  assert.match(chip(ctx, "refresh-stale-simulation").label, /CLI handoff/)
  const turn = runDeterministicCopilotTurn({ ...params, prompt: "Compare Heavy-Hex and QCCD" })
  assert.equal(turn.toolCalls[0].output.simulation, null)
  assert.doesNotMatch(turn.replyText, /SIMULATED|Survival|CLI >12Q%/)
})

test("a lone Toffoli never produces a patch for an unrelated five-qubit template", () => {
  const params = { activeFile: "ccx.qasm", activeSource: "OPENQASM 3.0;\nqubit[3] q;\nccx q[0], q[1], q[2];" }
  const candidate = chip(buildWorkbenchContextSnapshot(params), "lower-toffoli-to-dynamic-feedforward")
  const turn = runDeterministicCopilotTurn({ ...params, prompt: candidate.prompt })
  assert.equal(turn.toolCalls[0].tool, "benchmark_topology")
  assert.equal(turn.patch, null)
  const incompatible = runDeterministicCopilotTurn({ ...params, prompt: "Replace Toffoli with feed-forward" })
  assert.equal(incompatible.patch, null)
  assert.equal(incompatible.equivalenceClassification, null)
})

test("selection explanations use fresh compiler line mappings and never propose a patch", async () => {
  const { ADAPTIVE_QEC_SOURCE } = await import("../lib/quantum/adaptive-qec.ts")
  const explain = (scope, params = bell) => runDeterministicCopilotTurn({
    ...params,
    prompt: `Explain ${scope} of ${params.activeFile} and how the selection affects the circuit. The compiler maps 99 operations here (ccx).`,
  })
  const single = explain("line 4")
  assert.match(single.replyText, /1 mapped operation/)
  assert.match(single.replyText, /h q\[0\].*Hadamard/)
  assert.doesNotMatch(single.replyText, /99|ccx/i)
  assert.equal(single.patch, null)
  assert.deepEqual(single.toolCalls.map((t) => t.tool), ["parse_ast"])
  const multiple = explain("lines 8–12", { activeFile: "adaptive_qec.dna", activeSource: ADAPTIVE_QEC_SOURCE })
  assert.match(multiple.replyText, /3 mapped operations/)
  assert.match(multiple.replyText, /L8 .*cx q\[0\], q\[1\].*Controlled X/)
  assert.match(multiple.replyText, /L12 .*x q\[1\].*Pauli X/)
  assert.equal(multiple.patch, null)
  assert.match(explain("line 1").replyText, /No directly mapped operations/)
  assert.match(explain("line 4", { ...bell, activeSource: bell.activeSource.replace("h q[0]", "h q[4]") }).replyText, /until the circuit compiles/)
  for (const invalid of ["line 0", "line 7", "lines 4–2", "lines 1–900", "line 1–3"]) {
    const turn = explain(invalid)
    assert.equal(turn.patch, null)
    assert.deepEqual(turn.toolCalls, [])
    assert.match(turn.replyText, /Select the current lines again/)
  }
  const wrongFile = runDeterministicCopilotTurn({ ...bell, prompt: "Explain line 4 of laflamme.qasm and how the selection affects the circuit." })
  assert.equal(wrongFile.patch, null)
  assert.deepEqual(wrongFile.toolCalls, [])
})

test("timing statements preclude literal gate-line mapping and prevent an optimization claim", async () => {
  const { TAU_CASES, buildTauCircuit } = await import("../lib/quantum/tau-family.ts")
  const activeSource = buildTauCircuit(TAU_CASES[0]).qasm
  const params = { activeFile: "timed.qasm", activeSource }
  const selection = runDeterministicCopilotTurn({
    ...params, prompt: "Explain line 7 of timed.qasm and how the selection affects the circuit.",
  })
  assert.match(selection.replyText, /cannot reliably attribute/)
  assert.equal(selection.toolCalls[0].output.mappedOperations, null)
  const audit = chip(buildWorkbenchContextSnapshot(params), "explain-optimize-default")
  const turn = runDeterministicCopilotTurn({ ...params, prompt: audit.prompt })
  assert.match(turn.replyText, /Optimization is unavailable/)
  assert.doesNotMatch(turn.replyText, /identity|Post-Optimization|already minimal/)
  assert.equal(turn.patch, null)
})

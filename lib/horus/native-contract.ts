import { hasUnpairedSurrogate, jcsCanonicalize, parseJsonStrict } from "../osiris/jcs.ts"
import type { CompileResult } from "../quantum/engine.ts"
import { compileForReview, circuitPlan, workbenchArtifacts } from "./native-routing.ts"
import { NOISE_OPTIONS, sweepGrid } from "../quantum/assist-noise.ts"
import { adaptiveMap, logicalSweep, sweepArtifacts, type ExperimentOptions, type LogicalSweep, type NoisyPreset } from "./native-experiments.ts"
import { DISTANCE_POINTS, distanceArtifacts, distanceSweep, type DistanceSweep } from "./native-distance.ts"
import { REFINE_SHOTS, refineBudget, refinementArtifacts, refinementSweep, type Refinement } from "./native-refinement.ts"
import { privateText } from "../terminal-lab/research.ts"

export type NativeMode = "compile" | "simulate" | "verify" | "sweep" | "adaptive" | "noisy" | "distance" | "refine"
export type NativeRequest = ExperimentOptions & { source: string; mode: NativeMode; shots: number; seed: number }
export type StatevectorStats = {
  replayed: boolean
  checkedOutcomes: number
  resets: { step: number; qubit: number; firedShots: number }[]
  conditions: { step: number; firedShots: number }[]
}
export type NativeResult = {
  noiseKey?: NoisyPreset
  refinement?: Refinement
  distance?: DistanceSweep
  sweep?: LogicalSweep
  engine: "stim" | "statevector" | null
  dynamic: boolean
  workbenchIR: boolean
  stats: StatevectorStats | null
  mode: NativeMode
  qubits: number
  operations: number
  shots: number
  seed: number
  counts: Record<string, number> | null
  slots: number[]
  support: { randomBits: number; checkedOutcomes: number } | null
  skipReason: string | null
  sourceSha256: string
  receiptSha256: string
  files: Record<string, string>
}

export function validNativeRequest(input: Record<string, unknown>): input is NativeRequest {
  const {source, mode, shots, seed, noiseKey, logical} = input
  const noisy = noiseKey === "heron" || noiseKey === "qccd"
  const family = mode === "distance" || mode === "refine"
  if (!noisy && ("noiseKey" in input || family || mode === "noisy")) return false
  if (mode === "sweep") {
    if (!noisy || !object(logical) || Object.keys(logical).length !== 2 ||
        typeof logical.slot !== "number" || !Number.isInteger(logical.slot) || logical.slot < 0 || logical.slot > 65535 ||
        (logical.expected !== 0 && logical.expected !== 1)) return false
  } else if ("logical" in input || (noisy && mode !== "simulate" && mode !== "verify" && mode !== "noisy" && !family)) return false
  return Object.keys(input).length === 4 + Number(noisy) + Number(mode === "sweep") && typeof source === "string" &&
    (family ? source === "" : !!source.trim()) &&
    !hasUnpairedSurrogate(source) && new TextEncoder().encode(source).length <= 65536 && !privateText.test(source) &&
    (mode === "compile" || mode === "simulate" || mode === "verify" || mode === "sweep" || mode === "adaptive" || mode === "noisy" || family) &&
    typeof shots === "number" && Number.isInteger(shots) && (mode === "refine" ? REFINE_SHOTS.some(n => n === shots) : shots > 0 && shots <= 4096) &&
    typeof seed === "number" && Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff
}

// Share this decision between the API and receipt verifier. Noise changes the
// simulator, not the target instruction set of the exported logical circuit.
export function executionPlan(ir: CompileResult, input: NativeRequest) {
  const plan = circuitPlan(ir)
  const adaptive = input.mode === "adaptive"
  const grid = input.mode === "sweep" ? sweepGrid(input.noiseKey!, input.seed) : null
  if (grid) {
    const bit = input.logical!.slot
    if (!ir.gates.some(g => g.op === "measure" && !g.condition &&
        ((g.flatClbit ?? g.qubits[0]) === bit || g.extraFlatClbits?.includes(bit)))) {
      throw new RangeError("Choose a logical slot measured on every shot.")
    }
  }
  if (input.noiseKey && !plan.slots.length) throw new RangeError("Add a measurement to run with noise.")
  const sampling = !adaptive && input.mode !== "compile" && plan.slots.length > 0
  if (input.mode === "noisy" && plan.simulator !== "stim") {
    throw new RangeError("Noisy Stim requires a static Clifford circuit. Use Simulate with noise to run statevector.")
  }
  // The single-circuit sweep retains the before-readout trajectory observable.
  const engine = sampling ? (grid ? "statevector" : plan.simulator) : null
  return {
    ...plan, workbenchIR: !adaptive && plan.workbenchIR, adaptive, engine, grid,
    shots: sampling ? input.shots * (grid?.length ?? 1) : 0,
    skipReason: !sampling && !adaptive && input.mode !== "compile" ? "Add a measurement to collect samples." : null,
  }
}

function assert(ok: unknown): asserts ok {
  if (!ok) throw Error("The native compiler result failed verification.")
}

async function digest(data: string | Uint8Array<ArrayBuffer>) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(hash, n => n.toString(16).padStart(2, "0")).join("")
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function verifyStats(ir: CompileResult, result: Omit<NativeResult, "receiptSha256">, distinct: number) {
  const { stats, mode, shots, files } = result
  const verify = mode === "verify"
  assert(object(stats) && stats.replayed === verify && stats.checkedOutcomes === (verify ? distinct : 0))
  assert(Array.isArray(stats.conditions) && Array.isArray(stats.resets))
  const valid = (n: number) => Number.isInteger(n) && n >= 0 && n <= shots
  let c = 0, r = 0
  ir.gates.forEach((gate, step) => {
    let fired = shots
    if (gate.condition) {
      const entry = stats.conditions[c++]
      assert(entry?.step === step && valid(entry.firedShots))
      fired = entry.firedShots
    }
    if (gate.op === "reset") {
      const entry = stats.resets[r++]
      assert(entry?.step === step && entry.qubit === gate.qubits[0] && entry.firedShots === fired)
    }
  })
  assert(c === stats.conditions.length && r === stats.resets.length)
  assert(files["statevector.json"] === jcsCanonicalize(stats))
}

// Recreate the noisy instructions independently of Rust before accepting
// any counts. The accompanying QIR is the noiseless logical computation.
function expectedNoisyStim(ir: CompileResult, model: NoisyPreset) {
  const cfg = NOISE_OPTIONS[model].config
  const names: Record<string, string> = { sdg:"S_DAG", sx:"SQRT_X" }
  return ir.gates.map(({ op, qubits }) => {
    const targets = qubits.join(" ")
    if (op === "measure") return "M(" + cfg.readoutError + ") " + targets + "\n"
    const p = qubits.length === 1 ? cfg.depolarizing1Q : cfg.depolarizing2Q / 2
    return (names[op] ?? op.toUpperCase()) + " " + targets + "\nDEPOLARIZE1(" + p + ") " + targets + "\n"
  }).join("")
}

// A family experiment has no source buffer. Its provenance starts at the
// complete set of generated Stim programs and the decoder specification.
export function distanceResult(input: NativeRequest, failures: number[]) {
  assert(validNativeRequest(input) && input.mode === "distance" && input.noiseKey)
  const distance = distanceSweep(input.noiseKey,input.seed,input.shots,failures)
  return {
    mode:input.mode, noiseKey:input.noiseKey, seed:input.seed, shots:input.shots*DISTANCE_POINTS,
    distance, files:distanceArtifacts(distance), sourceSha256:"", engine:"stim" as const,
    slots:[], counts:null, stats:null, support:null, skipReason:null,
    dynamic:false, workbenchIR:false, qubits:17, operations:0,
  }
}

export function refinementResult(input: NativeRequest, pilot: number[], fresh: number[]) {
  assert(validNativeRequest(input) && input.mode === "refine" && input.noiseKey)
  const refinement = refinementSweep(input.noiseKey, input.seed, input.shots, pilot, fresh)
  return {
    mode: input.mode, noiseKey: input.noiseKey, seed: input.seed, shots: refineBudget(input.shots).total,
    refinement, files: refinementArtifacts(refinement), sourceSha256: "", engine: "stim" as const,
    slots: [], counts: null, stats: null, support: null, skipReason: null,
    dynamic: false, workbenchIR: false, qubits: 17, operations: 0,
  }
}

function reconstructFamily(input: NativeRequest, result: Omit<NativeResult,"receiptSha256">) {
  if (input.mode === "refine") {
    const study = result.refinement
    assert(study && Array.isArray(study.pilot?.points) && study.pilot.points.length === DISTANCE_POINTS &&
      Array.isArray(study.pairs) && study.pairs.length === 3)
    const fresh = study.pairs.flatMap(pair => {
      assert(Array.isArray(pair.points) && pair.points.length === 6)
      return pair.points.flatMap(r => [r.low.failures, r.high.failures])
    })
    return refinementResult(input, study.pilot.points.map(p => p.failures), fresh)
  }
  const points = result.distance?.points
  assert(Array.isArray(points) && points.length === DISTANCE_POINTS)
  return distanceResult(input,points.map(p=>p.failures))
}

async function distanceReceipt(input: NativeRequest, result: Omit<NativeResult,"receiptSha256">) {
  const expected = reconstructFamily(input, result)
  const { files, ...metadata } = result
  const { files: generated, ...reviewed } = expected
  assert(jcsCanonicalize(metadata) === jcsCanonicalize(reviewed))
  assert(Object.keys(files).every(k=>k === "receipt.json" || Object.hasOwn(generated,k)))
  const artifacts: Record<string,string> = {}
  for (const [name,content] of Object.entries(generated)) {
    assert(content === files[name])
    artifacts[name] = await digest(content)
  }
  const experiment = input.mode === "refine" ? {
    schema: "qal.native.v5", mode: "refine", experiment: "qal.adaptive-memory.v1",
    pilotShots: refineBudget(input.shots).pilot, points: DISTANCE_POINTS + 36,
    confidence: "holm-36-fisher-directional/1", alpha: 0.05,
  } : { schema: "qal.native.v4", mode: "distance", experiment: "qal.repetition.v1", points: DISTANCE_POINTS }
  const record = {
    ...experiment, tier:"[SIM]", hardware:false,
    compiler:"horus-compiler 0.1.0", engine:"stim", stim:"stim-rs 0.1.0",
    noise:{preset:input.noiseKey,channel:"workbench-pauli-readout/1"},
    requestedShots:input.shots, shots:expected.shots, seed:input.seed, artifacts,
    decoder:"unit-cost space-time Viterbi v1",
  }
  return {record, sha256:await digest(jcsCanonicalize(record))}
}

// Both sides derive the route from the submitted source. The server can reuse
// its validated compilation. The browser always recomputes the expected plan.
export async function nativeReceipt(input: NativeRequest, result: Omit<NativeResult, "receiptSha256">,
  ir = input.mode === "distance" || input.mode === "refine" ? null : compileForReview(input.source)) {
  if (input.mode === "distance" || input.mode === "refine") return distanceReceipt(input,result)
  assert(result.distance === undefined && result.refinement === undefined)
  const { files, counts, slots, shots, support, mode, qubits, operations, skipReason, engine, dynamic, workbenchIR } = result
  assert(validNativeRequest(input) && ir?.ok && !ir.schedule && mode === input.mode && result.seed === input.seed && object(files))
  assert(qubits === ir.numQubits && qubits > 0 && qubits <= 256 &&
    operations === ir.gates.length && operations > 0 && operations <= 8192)
  assert(result.sourceSha256 === await digest(input.source) && result.sourceSha256 === ir.sourceSha256)
  const plan = executionPlan(ir, input)
  assert(dynamic === plan.dynamic && workbenchIR === plan.workbenchIR && Array.isArray(slots) &&
    JSON.stringify(plan.slots) === JSON.stringify(slots))
  const needsShots = plan.shots > 0
  assert(engine === plan.engine && shots === plan.shots && result.noiseKey === input.noiseKey)
  assert(mode === "sweep" || result.sweep === undefined)
  const manifest = parseJsonStrict(files["manifest.json"])
  assert(object(manifest) && manifest.sourceSha256 === result.sourceSha256 && manifest.operations === operations &&
    manifest.qubits === qubits && Array.isArray(manifest.results) && files["circuit.qasm"] === ir.openqasm3 &&
    manifest.qasmSha256 === await digest(files["circuit.qasm"]))
  const names = ["circuit.qasm", "manifest.json"]
  const noisyStim = engine === "stim" && !!input.noiseKey
  const emitted = !plan.adaptive && plan.simulator === "stim"
  if (workbenchIR) {
    const expected = workbenchArtifacts(ir)
    assert(files["manifest.json"] === expected["manifest.json"] && files["circuit.ir.json"] === expected["circuit.ir.json"])
    names.push("circuit.ir.json")
  } else if (plan.adaptive) {
    const map = adaptiveMap(ir)
    assert(files["circuit.ir.json"] === workbenchArtifacts(ir)["circuit.ir.json"])
    names.push("circuit.ir.json")
    assert(manifest.profile === "QIR 2.0 adaptive_profile" && manifest.tier === "[DRY-RUN]" &&
      object(manifest.stim) && manifest.stim.status === "skipped" && manifest.language === ir.language)
    assert(jcsCanonicalize(map) === jcsCanonicalize({results: manifest.results, outputs: manifest.outputs,
      resets: manifest.resets, branches: manifest.branches}))
    assert(files["circuit.ll"].includes('"qir_profiles"="adaptive_profile"'))
    names.push("circuit.ll", "circuit.bc")
  } else {
    assert(manifest.profile === "QIR 2.0 base_profile" && object(manifest.stim))
    assert(emitted ? manifest.stim.status === "emitted" :
      manifest.stim.status === "skipped" && typeof manifest.stim.reason === "string" && !!manifest.stim.reason)
    const measured = ir.gates.filter(g => g.op === "measure")
    assert(manifest.results.length === measured.length && manifest.results.every((r, i) => object(r) &&
      r.index === i && r.qubit === measured[i].qubits[0] && r.flatClbit === (measured[i].flatClbit ?? measured[i].qubits[0])))
    names.push("circuit.ll", "circuit.bc")
    if (emitted) names.push("circuit.stim")
    if (noisyStim) {
      assert(manifest.stim.noise === input.noiseKey)
      assert(files["circuit.stim"] === expectedNoisyStim(ir,input.noiseKey!))
    }
  }
  assert(skipReason === plan.skipReason)
  if (engine !== "statevector") assert(result.stats === null)
  if (engine !== "stim" || mode !== "verify" || noisyStim) assert(support === null)
  if (mode === "sweep") {
    const sweep = result.sweep
    assert(sweep && Array.isArray(sweep.points) && sweep.points.length === plan.grid?.length &&
      counts === null && result.stats === null && input.logical && input.noiseKey)
    // Recompute shot denominators, model ratios, seeds, Wilson intervals
    // and table bytes before the browser offers any sweep downloads.
    const expected = logicalSweep(input.noiseKey, input.seed, input.shots, input.logical,
      sweep.points.map(p => p.failures), sweep.points.map(p => p.preReadoutFailures))
    assert(jcsCanonicalize(sweep) === jcsCanonicalize(expected))
    for (const [key, contents] of Object.entries(sweepArtifacts(expected))) {
      assert(files[key] === contents)
      names.push(key)
    }
  } else if (needsShots) {
    assert(object(counts))
    const rows = Object.entries(counts)
    assert(rows.every(([key,n]) => key.length === slots.length && /^[01]+$/.test(key) && Number.isInteger(n) && n > 0))
    assert(rows.reduce((n,[,v]) => n+v, 0) === shots && files["counts.json"] === jcsCanonicalize(counts))
    names.push("counts.json")
    if (engine === "statevector") {
      verifyStats(ir, result, rows.length)
      names.push("statevector.json")
    } else if (mode === "verify" && !noisyStim) {
      assert(object(support) && support.checkedOutcomes === rows.length && Number.isInteger(support.randomBits) &&
        support.randomBits >= 0 && support.randomBits <= slots.length && rows.length <= 2 ** support.randomBits)
    }
  } else assert(counts === null)
  assert(Object.keys(files).every(name => name === "receipt.json" || names.includes(name)))
  const artifacts: Record<string, string> = {}
  for (const name of names) {
    const data = files[name]
    assert(typeof data === "string" && data.length > 0)
    if (name === "circuit.bc") {
      const bytes = atob(data)
      assert(bytes.startsWith("BC\xc0\xde"))
      artifacts[name] = await digest(Uint8Array.from(bytes, c => c.charCodeAt(0)))
    } else artifacts[name] = await digest(data)
  }
  // Preserve the original Stim receipt bytes. New backends carry the exact
  // execution method, with no LLVM, Rust or Stim claims on Workbench-only IR.
  const backend = noisyStim ? {
    schema:"qal.native.v4", engine, dynamic, simulator:"stim-rs 0.1.0",
    noise:{preset:input.noiseKey, nominal:NOISE_OPTIONS[input.noiseKey!].config, channel:"workbench-pauli-readout/1"},
    verification:mode === "verify" ? "seeded-stim-count-replay" : null,
  } : input.noiseKey || plan.adaptive ? {
    schema: "qal.native.v3", engine, dynamic,
    simulator: engine ? "qal-assist-statevector/1.1" : null,
    noise: input.noiseKey ? { preset: input.noiseKey, nominal: NOISE_OPTIONS[input.noiseKey].config,
      channel: "workbench-pauli-readout/1" } : null,
    sweep: result.sweep ? { logical: result.sweep.logical, points: result.sweep.points.length,
      shotsPerPoint: result.sweep.shotsPerPoint, axis: result.sweep.axis } : null,
    verification: plan.adaptive ? "llvm-verify-and-bitcode-roundtrip" :
      result.stats?.replayed ? "seeded-replay-and-norm" : null,
  } : workbenchIR || engine === "statevector" ? {
    schema: "qal.native.v2", engine, dynamic,
    simulator: engine ? "qal-assist-statevector/1.0" : null,
    verification: result.stats?.replayed ? "seeded-replay-and-norm" : null,
  } : { schema: "qal.native.v1" }
  const record = {
    ...backend, tier: needsShots ? "[SIM]" : "[DRY-RUN]", hardware: false, mode,
    compiler: workbenchIR ? "qal-workbench/1" : "horus-compiler 0.1.0",
    profile: manifest.profile, llvm: workbenchIR ? null : 19, stim: emitted ? "stim-rs 0.1.0" : null,
    sourceSha256: result.sourceSha256, qasmSha256: manifest.qasmSha256, artifacts, slots, qubits, operations,
    requestedShots: input.shots, shots, seed: input.seed, skipReason, support,
  }
  return { record, sha256: await digest(jcsCanonicalize(record)) }
}

export async function validateNativeResult(input: NativeRequest, raw: unknown) {
  assert(object(raw))
  const result = raw as NativeResult
  const { receiptSha256, ...partial } = result
  const receipt = await nativeReceipt(input, partial)
  assert(receipt.sha256 === receiptSha256 && jcsCanonicalize(receipt) === result.files["receipt.json"])
  return result
}

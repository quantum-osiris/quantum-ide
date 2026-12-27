import { lowerCircuit, runDistance, runRefinement } from "../../tools/horus-compiler/worker.ts"
import { StorageError } from "../neon/database.ts"
import { horusBody, horusError, horusJson, record, requireHorusOrigin } from "../neon/horus-access.ts"
import { jcsCanonicalize } from "../osiris/jcs.ts"
import type { CompileResult } from "../quantum/engine.ts"
import { checkStatevectorBudget, runStatevector } from "../quantum/assist-statevector.ts"
import { NOISE_OPTIONS } from "../quantum/assist-noise.ts"
import { adaptiveMap, logicalSweep, sweepArtifacts, type LogicalSweep } from "./native-experiments.ts"
import { compileForReview, workbenchArtifacts } from "./native-routing.ts"
import { checkCliffordOutcomes } from "../quantum/tableau.ts"
import { refineBudget, refinementPlan } from "./native-refinement.ts"
import { DISTANCE_POINTS, distancePrograms } from "./native-distance.ts"
import { distanceResult, refinementResult, executionPlan, nativeReceipt, validNativeRequest, type NativeRequest, type NativeResult, type StatevectorStats } from "./native-contract.ts"

type Access = { canChat: boolean; reserve(shots: number): Promise<boolean> }
const unavailable = () => new StorageError("NATIVE_COMPILER_UNAVAILABLE")
const tooLarge = () => new StorageError("CIRCUIT_TOO_LARGE", 413)

// A closed protocol. No shell, user-selected path, command line, environment
// secrets, arbitrary LLVM, or external simulator endpoint crosses this boundary.
async function invoke(ir: CompileResult, shots: number, seed: number, signal: AbortSignal, adaptive: boolean,
  noise?: NativeRequest["noiseKey"], replay = false) {
  const data = await lowerCircuit(ir, shots, seed, signal, adaptive, noise, replay).catch(error => {
    throw error instanceof RangeError ? tooLarge() : unavailable()
  })
  if (!record(data)) throw unavailable()
  if (typeof data.error === "string") throw new StorageError(data.error.slice(0, 240), 422)
  if (data.replayed !== replay || !record(data.manifest) || !record(data.manifest.stim) || typeof data.llvmIr !== "string" ||
      typeof data.bitcodeHex !== "string" || !/^4243c0de(?:[0-9a-f]{2})+$/.test(data.bitcodeHex) ||
      !(data.stim === null || typeof data.stim === "string") ||
      !(data.counts === null || record(data.counts))) throw unavailable()
  return { manifest: data.manifest, llvm: data.llvmIr, bc: Buffer.from(data.bitcodeHex, "hex").toString("base64"),
    stim: data.stim, counts: data.counts as NativeResult["counts"] }
}

function checkedSamples(data: unknown, programs: ReturnType<typeof distancePrograms>, shots: number) {
  if (!record(data) || !Array.isArray(data.points) || data.points.length !== programs.length) throw unavailable()
  return data.points.map((point,i) => {
    const expected = programs[i]
    if (!record(point) || point.distance !== expected.distance || point.p !== expected.p ||
        point.stim !== expected.stim || point.seed !== expected.seed || typeof point.failures !== "number" ||
        !Number.isInteger(point.failures) || point.failures < 0 || point.failures > shots) throw unavailable()
    return point.failures as number
  })
}

async function runMemory(input: NativeRequest, signal: AbortSignal, access?: Access): Promise<NativeResult> {
  const { seed, shots, noiseKey } = input
  if (!noiseKey) throw new StorageError("INVALID_REQUEST",400)
  const refine = input.mode === "refine"
  const budget = refine ? refineBudget(shots) : { pilot: shots, total: shots * DISTANCE_POINTS }
  // The allocation is invariant to pilot outcomes, including zero crossings.
  if (access && !await access.reserve(budget.total)) throw new StorageError("QUOTA_EXCEEDED",429)
  signal.throwIfAborted()
  const data = await runDistance(noiseKey, budget.pilot, seed, signal).catch(() => { throw unavailable() })
  signal.throwIfAborted()
  const failures = checkedSamples(data, distancePrograms(noiseKey, seed), budget.pilot)
  const fresh: number[] = []
  if (refine) {
    const plan = refinementPlan(noiseKey, seed, shots, failures)
    // Bound memory and honor cancellation between adjacent-distance pairs.
    for (const pair of plan.pairs) {
      signal.throwIfAborted()
      const settings = pair.settings.map(({distance,pMicro,seed}) => ({ distance, pMicro, seed }))
      const batch = await runRefinement(noiseKey, shots, settings, signal).catch(() => { throw unavailable() })
      signal.throwIfAborted()
      fresh.push(...checkedSamples(batch, pair.settings, shots))
    }
  }
  const partial = refine ? refinementResult(input, failures, fresh) : distanceResult(input, failures)
  const receipt = await nativeReceipt(input,partial)
  signal.throwIfAborted()
  return { ...partial, files:{...partial.files,"receipt.json":jcsCanonicalize(receipt)}, receiptSha256:receipt.sha256 }
}

let active = 0

export async function compileNative(input: NativeRequest, signal: AbortSignal, access?: Access): Promise<NativeResult> {
  if (!validNativeRequest(input)) throw new StorageError("INVALID_REQUEST", 400)
  if (active >= 4) throw new StorageError("NATIVE_BUSY", 429)
  active++
  try {
    signal.throwIfAborted()
    if (input.mode === "distance" || input.mode === "refine") return await runMemory(input,signal,access)
    const ir = compileForReview(input.source)
    if (!ir) throw tooLarge()
    if (!ir.ok) {
      const d = ir.diagnostics.find(d => d.severity === "error")
      throw new StorageError(d ? ("Line " + d.line + " · " + d.message).slice(0, 240) : "Invalid circuit.", 422)
    }
    if (!ir.gates.length || ir.schedule) {
      throw new StorageError("Provide a circuit with operations and no explicit timing schedule.", 422)
    }
    if (Buffer.byteLength(JSON.stringify(ir)) > 4 * 1024 * 1024) throw tooLarge()
    const { mode, seed, noiseKey, logical } = input
    const noise = noiseKey ? NOISE_OPTIONS[noiseKey].config : undefined
    let plan
    try {
      plan = executionPlan(ir, input)
      if (plan.slots.length > 256 || plan.slots.some(bit => !Number.isInteger(bit) || bit < 0 || bit > 65535)) {
        throw new RangeError("Use at most 256 measured slots with indices from 0 to 65535.")
      }
      if (plan.adaptive) adaptiveMap(ir)
      if (plan.engine === "statevector") {
        checkStatevectorBudget(ir, input.shots, mode === "verify", noise, plan.grid?.length)
      }
    } catch (error) {
      if (error instanceof RangeError) throw new StorageError(error.message, 422)
      throw error
    }
    const { slots, dynamic, workbenchIR, simulator, shots, engine, grid, adaptive } = plan
    signal.throwIfAborted()
    if (access && !await access.reserve(shots)) throw new StorageError("QUOTA_EXCEEDED", 429)
    signal.throwIfAborted()

    // Select the format before execution. A failed native invocation must
    // never switch engines, hide a failure or reserve a second set of shots.
    const files: Record<string, string> = { "circuit.qasm": ir.openqasm3 }
    let counts: NativeResult["counts"] = null
    let stats: StatevectorStats | null = null
    let sweep: LogicalSweep | undefined
    if (workbenchIR) {
      Object.assign(files, workbenchArtifacts(ir))
    } else {
      const stimPreset = engine === "stim" ? noiseKey : undefined
      const data = await invoke(ir, engine === "stim" ? shots : 0, seed, signal, adaptive, stimPreset,
        !!stimPreset && mode === "verify")
      if ((data.stim !== null) !== (!adaptive && simulator === "stim") || (data.counts !== null) !== (engine === "stim")) {
        throw unavailable()
      }
      if (adaptive) files["circuit.ir.json"] = workbenchArtifacts(ir)["circuit.ir.json"]
      files["circuit.ll"] = data.llvm
      files["circuit.bc"] = data.bc
      files["manifest.json"] = jcsCanonicalize(data.manifest)
      if (data.stim !== null) files["circuit.stim"] = data.stim
      counts = data.counts
    }
    if (grid && logical && noiseKey) {
      // Reserve once for the complete sweep. Bound memory to one histogram
      // and keep the same decoded slot and expected value at every point.
      const offset = slots.indexOf(logical.slot)
      const failures: number[] = [], beforeReadout: number[] = []
      for (const point of grid) {
        const run = await runStatevector(ir, slots, input.shots, point.seed, false, signal, point.noise, logical)
        if (run.preReadoutFailures === undefined) throw unavailable()
        beforeReadout.push(run.preReadoutFailures)
        let n = 0
        for (const [bits, count] of Object.entries(run.counts)) {
          if (bits[offset] !== String(logical.expected)) n += count
        }
        failures.push(n)
      }
      sweep = logicalSweep(noiseKey, seed, input.shots, logical, failures, beforeReadout)
      Object.assign(files, sweepArtifacts(sweep))
    } else if (engine === "statevector") {
      const sampled = await runStatevector(ir, slots, shots, seed, mode === "verify", signal, noise)
      counts = sampled.counts
      stats = sampled.stats
      files["statevector.json"] = jcsCanonicalize(stats)
    }
    signal.throwIfAborted()
    const support = engine === "stim" && !noiseKey && mode === "verify" && counts ? checkCliffordOutcomes(ir, Object.keys(counts)) : null
    if (counts) files["counts.json"] = jcsCanonicalize(counts)
    const partial = {
      mode, engine, dynamic, workbenchIR, stats, qubits: ir.numQubits, operations: ir.gates.length,
      shots, seed, counts, slots, support, sourceSha256: ir.sourceSha256, files,
      skipReason: plan.skipReason, ...(noiseKey && { noiseKey }), ...(sweep && { sweep }),
    }
    const receipt = await nativeReceipt(input, partial, ir)
    files["receipt.json"] = jcsCanonicalize(receipt)
    const result = { ...partial, receiptSha256: receipt.sha256 }
    if (Buffer.byteLength(JSON.stringify(result)) > 4 * 1024 * 1024) throw tooLarge()
    return result
  } finally {
    active--
  }
}

export async function compilerRequest(req: Request, authorize: (req: Request) => Promise<Access>) {
  try {
    requireHorusOrigin(req)
    if (req.method !== "POST" || new URL(req.url).search) throw new StorageError("INVALID_REQUEST", 400)
    const body = await horusBody(req, 160 * 1024)
    if (!validNativeRequest(body)) throw new StorageError("INVALID_REQUEST", 400)
    const access = await authorize(req)
    if (!access.canChat) throw new StorageError("FORBIDDEN", 403)
    return horusJson(await compileNative(body, AbortSignal.any([req.signal, AbortSignal.timeout(20_000)]), access))
  } catch (error) {
    return horusError(error instanceof StorageError ? error : unavailable())
  }
}

import { lowerCircuit } from "../../tools/horus-compiler/worker.ts"
import { StorageError } from "../neon/database.ts"
import { horusBody, horusError, horusJson, record, requireHorusOrigin } from "../neon/horus-access.ts"
import { jcsCanonicalize } from "../osiris/jcs.ts"
import type { CompileResult } from "../quantum/engine.ts"
import { checkStatevectorBudget, runStatevector } from "../quantum/assist-statevector.ts"
import { compileForReview, circuitPlan, workbenchArtifacts } from "./native-routing.ts"
import { checkCliffordOutcomes } from "../quantum/tableau.ts"
import { nativeReceipt, validNativeRequest, type NativeRequest, type NativeResult, type StatevectorStats } from "./native-contract.ts"

type Access = { canChat: boolean; reserve(shots: number): Promise<boolean> }
const unavailable = () => new StorageError("NATIVE_COMPILER_UNAVAILABLE")
const tooLarge = () => new StorageError("CIRCUIT_TOO_LARGE", 413)

// A closed protocol. No shell, user-selected path, command line, environment
// secrets, arbitrary LLVM, or external simulator endpoint crosses this boundary.
async function invoke(ir: CompileResult, shots: number, seed: number, signal: AbortSignal) {
  const data = await lowerCircuit(ir, shots, seed, signal).catch(error => {
    throw error instanceof RangeError ? tooLarge() : unavailable()
  })
  if (!record(data)) throw unavailable()
  if (typeof data.error === "string") throw new StorageError(data.error.slice(0, 240), 422)
  if (!record(data.manifest) || !record(data.manifest.stim) || typeof data.llvmIr !== "string" ||
      typeof data.bitcodeHex !== "string" || !/^4243c0de(?:[0-9a-f]{2})+$/.test(data.bitcodeHex) ||
      !(data.stim === null || typeof data.stim === "string") ||
      !(data.counts === null || record(data.counts))) throw unavailable()
  return { manifest: data.manifest, llvm: data.llvmIr, bc: Buffer.from(data.bitcodeHex, "hex").toString("base64"),
    stim: data.stim, counts: data.counts as NativeResult["counts"] }
}

let active = 0

export async function compileNative(input: NativeRequest, signal: AbortSignal, access?: Access): Promise<NativeResult> {
  if (!validNativeRequest(input)) throw new StorageError("INVALID_REQUEST", 400)
  if (active >= 4) throw new StorageError("NATIVE_BUSY", 429)
  active++
  try {
    signal.throwIfAborted()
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
    const { mode, seed } = input
    const { slots, dynamic, workbenchIR, simulator } = circuitPlan(ir)
    if (slots.length > 256 || slots.some(bit => !Number.isInteger(bit) || bit < 0 || bit > 65535)) {
      throw new StorageError("Use at most 256 measured slots with indices from 0 to 65535.", 422)
    }
    const shots = mode !== "compile" && slots.length ? input.shots : 0
    const engine = shots ? simulator : null
    if (engine === "statevector") {
      try {
        checkStatevectorBudget(ir, shots, mode === "verify")
      } catch (error) {
        if (error instanceof RangeError) throw new StorageError(error.message, 422)
        throw error
      }
    }
    signal.throwIfAborted()
    if (access && !await access.reserve(shots)) throw new StorageError("QUOTA_EXCEEDED", 429)
    signal.throwIfAborted()

    // Select the format before execution. A failed native invocation must
    // never switch engines, hide a failure or reserve a second set of shots.
    const files: Record<string, string> = { "circuit.qasm": ir.openqasm3 }
    let counts: NativeResult["counts"] = null
    let stats: StatevectorStats | null = null
    if (workbenchIR) {
      Object.assign(files, workbenchArtifacts(ir))
    } else {
      const data = await invoke(ir, engine === "stim" ? shots : 0, seed, signal)
      if ((data.stim !== null) !== (simulator === "stim") || (data.counts !== null) !== (engine === "stim")) {
        throw unavailable()
      }
      files["circuit.ll"] = data.llvm
      files["circuit.bc"] = data.bc
      files["manifest.json"] = jcsCanonicalize(data.manifest)
      if (data.stim !== null) files["circuit.stim"] = data.stim
      counts = data.counts
    }
    if (engine === "statevector") {
      const sampled = await runStatevector(ir, slots, shots, seed, mode === "verify", signal)
      counts = sampled.counts
      stats = sampled.stats
      files["statevector.json"] = jcsCanonicalize(stats)
    }
    signal.throwIfAborted()
    const support = engine === "stim" && mode === "verify" && counts ? checkCliffordOutcomes(ir, Object.keys(counts)) : null
    if (counts) files["counts.json"] = jcsCanonicalize(counts)
    const partial = {
      mode, engine, dynamic, workbenchIR, stats, qubits: ir.numQubits, operations: ir.gates.length,
      shots, seed, counts, slots, support, sourceSha256: ir.sourceSha256, files,
      skipReason: mode !== "compile" && !slots.length ? "Add a measurement to collect samples." : null,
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

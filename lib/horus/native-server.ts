import { lowerCircuit } from "../../tools/horus-compiler/worker.ts"
import { StorageError } from "../neon/database.ts"
import { horusBody, horusError, horusJson, record, requireHorusOrigin } from "../neon/horus-access.ts"
import { jcsCanonicalize } from "../osiris/jcs.ts"
import { compileLocalSource, type CompileResult } from "../quantum/engine.ts"
import { checkCliffordOutcomes } from "../quantum/tableau.ts"
import { nativeReceipt, validNativeRequest, type NativeRequest, type NativeResult } from "./native-contract.ts"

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
    stim: data.stim, reason: data.manifest.stim.reason, counts: data.counts as NativeResult["counts"] }
}

const stimOps = new Set(["h", "x", "y", "z", "s", "sdg", "sx", "cx", "cz", "swap", "measure"])
let active = 0

export async function compileNative(input: NativeRequest, signal: AbortSignal, access?: Access): Promise<NativeResult> {
  if (!validNativeRequest(input)) throw new StorageError("INVALID_REQUEST", 400)
  if (active >= 4) throw new StorageError("NATIVE_BUSY", 429)
  active++
  try {
    signal.throwIfAborted()
    const ir = compileLocalSource(input.source, { onGenomeCall({ first, count }) {
      if (first + count > 8192) throw tooLarge()
    } })
    if (!ir.ok) {
      const d = ir.diagnostics.find(d => d.severity === "error")
      throw new StorageError(d ? ("Line " + d.line + " · " + d.message).slice(0, 240) : "Invalid circuit.", 422)
    }
    if (ir.gates.length > 8192) throw tooLarge()
    const { mode, seed } = input
    const measured = ir.gates.filter(g => g.op === "measure")
    const slots = measured.map(g => g.flatClbit ?? g.qubits[0]).sort((a,b) => b-a)
    const eligible = mode !== "compile" && slots.length > 0 && !ir.schedule && !ir.hasClassicalFeedForward &&
      !ir.metrics.hasMidCircuitMeasurement && ir.gates.every(g => stimOps.has(g.op) && !g.extraFlatClbits && !g.condition)
    const shots = eligible ? input.shots : 0
    if (access && !await access.reserve(shots)) throw new StorageError("QUOTA_EXCEEDED", 429)
    const { manifest, llvm, bc, stim, reason, counts } = await invoke(ir, shots, seed, signal)
    signal.throwIfAborted()
    if ((shots > 0) !== (counts !== null) || (stim === null && typeof reason !== "string") ||
        !Array.isArray(manifest.results) || manifest.results.length !== measured.length ||
        !manifest.results.every((r, i) => record(r) && r.qubit === measured[i].qubits[0] &&
          r.flatClbit === (measured[i].flatClbit ?? measured[i].qubits[0]))) throw unavailable()
    const support = mode === "verify" && counts ? checkCliffordOutcomes(ir, Object.keys(counts)) : null
    const files: Record<string, string> = {
      "circuit.ll": llvm, "circuit.bc": bc, "circuit.qasm": ir.openqasm3, "manifest.json": jcsCanonicalize(manifest),
    }
    if (stim !== null) files["circuit.stim"] = stim
    if (counts) files["counts.json"] = jcsCanonicalize(counts)
    const partial = {
      mode, qubits: ir.numQubits, operations: ir.gates.length, shots, seed, counts, slots, support,
      skipReason: typeof reason === "string" ? reason : mode !== "compile" && !slots.length
        ? "Add a final measurement to collect samples." : null,
      sourceSha256: ir.sourceSha256, files,
    }
    const receipt = await nativeReceipt(input, partial)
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

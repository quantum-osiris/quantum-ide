import { hasUnpairedSurrogate, jcsCanonicalize, parseJsonStrict } from "../osiris/jcs.ts"
import { privateText } from "../terminal-lab/research.ts"

export type NativeMode = "compile" | "simulate" | "verify"
export type NativeRequest = { source: string; mode: NativeMode; shots: number; seed: number }
export type NativeResult = {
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
  const {source, mode, shots, seed} = input
  return Object.keys(input).length === 4 && typeof source === "string" && !!source.trim() &&
    !hasUnpairedSurrogate(source) && new TextEncoder().encode(source).length <= 65536 && !privateText.test(source) &&
    (mode === "compile" || mode === "simulate" || mode === "verify") &&
    typeof shots === "number" && Number.isInteger(shots) && shots > 0 && shots <= 4096 &&
    typeof seed === "number" && Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff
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

// Reconstruct the entire claim on both sides of the wire. Hash raw LLVM bytes,
// never the base64 transport spelling. Only the named artifacts are downloadable.
export async function nativeReceipt(input: NativeRequest, result: Omit<NativeResult, "receiptSha256">) {
  const { files, counts, slots, shots, support, mode, qubits, operations, skipReason } = result
  assert(mode === input.mode && result.seed === input.seed && object(files))
  assert(Number.isInteger(qubits) && qubits > 0 && qubits <= 256 &&
    Number.isInteger(operations) && operations > 0 && operations <= 8192)
  assert(result.sourceSha256 === await digest(input.source))
  const manifest = parseJsonStrict(files["manifest.json"])
  assert(object(manifest) && manifest.profile === "QIR 2.0 base_profile" &&
    manifest.sourceSha256 === result.sourceSha256 && manifest.operations === operations &&
    manifest.qubits === qubits && Array.isArray(manifest.results) && object(manifest.stim) &&
    manifest.qasmSha256 === await digest(files["circuit.qasm"]))
  const ordered = manifest.results.map((r, i) => {
    assert(object(r) && r.index === i && typeof r.flatClbit === "number" && Number.isInteger(r.flatClbit) &&
      r.flatClbit >= 0 && r.flatClbit < qubits)
    return r.flatClbit
  }).sort((a,b) => b-a)
  assert(Array.isArray(slots) && new Set(ordered).size === ordered.length && JSON.stringify(ordered) === JSON.stringify(slots))
  const emitted = manifest.stim.status === "emitted"
  assert(emitted || (manifest.stim.status === "skipped" && typeof manifest.stim.reason === "string" && !!manifest.stim.reason))
  const needsShots = emitted && mode !== "compile" && slots.length > 0
  assert(shots === (needsShots ? input.shots : 0))
  assert(skipReason === (!emitted ? manifest.stim.reason : mode !== "compile" && slots.length === 0
    ? "Add a final measurement to collect samples." : null))
  if (needsShots) {
    assert(object(counts))
    const rows = Object.entries(counts)
    assert(rows.every(([key,n]) => key.length === slots.length && /^[01]+$/.test(key) && Number.isInteger(n) && n > 0))
    assert(rows.reduce((n,[,v]) => n+v, 0) === shots && files["counts.json"] === jcsCanonicalize(counts))
    if (mode === "verify") {
      assert(object(support) && support.checkedOutcomes === rows.length && Number.isInteger(support.randomBits) &&
        support.randomBits >= 0 && support.randomBits <= slots.length && rows.length <= 2 ** support.randomBits)
    } else assert(support === null)
  } else assert(counts === null && support === null)
  const names = ["circuit.ll", "circuit.bc", "circuit.qasm", "manifest.json"]
  if (emitted) names.push("circuit.stim")
  if (needsShots) names.push("counts.json")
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
  const record = {
    schema: "qal.native.v1", tier: needsShots ? "[SIM]" : "[DRY-RUN]", hardware: false, mode,
    compiler: "horus-compiler 0.1.0", profile: manifest.profile, llvm: 19, stim: emitted ? "stim-rs 0.1.0" : null,
    sourceSha256: result.sourceSha256, qasmSha256: manifest.qasmSha256, artifacts, slots, qubits, operations,
    requestedShots: input.shots, shots, seed: input.seed, skipReason, support,
  }
  return { record, sha256: await digest(jcsCanonicalize(record)) }
}

export async function validateNativeResult(input: NativeRequest, raw: unknown) {
  assert(object(raw))
  const result = raw as NativeResult
  const receipt = await nativeReceipt(input, result)
  assert(receipt.sha256 === result.receiptSha256 && jcsCanonicalize(receipt) === result.files["receipt.json"])
  return result
}

/** CPU count receipts. The digest protects integrity, never provider identity. */
import { jcsCanonicalize, jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"
import { prepareCircuit, type Frozen, type IR } from "./circuit.ts"
import { sha256Hex } from "../quantum/engine.ts"
import { cpuOq2 } from "./oq2.ts"

export type ProviderResult = {
  providerJobId: string
  device: "cpu"
  shots: number
  counts: Record<string, number>
  runtimeSeconds: number | null
  costUsd: number
  tag: string
  submittedSha256: string
}

type Job = {
  jobId: string
  providerJobId: string
  workspaceId: string
  credentialVersion: string
  shots: number
  tag: string
  estimatedCostUsd: number
  createdAt: string
}
type Meta = Job & { result: ProviderResult }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const digest = /^[0-9a-f]{64}$/
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/
const resultKeys = ["providerJobId","device","shots","counts","runtimeSeconds","costUsd","tag","submittedSha256"]
const version = "osiris.evidence-receipt.bluequbit.v1"
const error = "Inconsistent BlueQubit CPU evidence."

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) &&
    [Object.prototype,null].includes(Object.getPrototypeOf(v))
}

function time(v: unknown) {
  if (typeof v !== "string" || !timestamp.test(v) || !Number.isFinite(Date.parse(v))) return false
  // ECMAScript normalizes some impossible dates such as February 31.
  const day = v.slice(0, 10)
  return !v.startsWith("0000-") && Number(v.slice(11,13)) < 24 &&
    new Date(day + "T00:00:00Z").toISOString().slice(0,10) === day
}

// Independent sparse transition model. Never call the IDE simulator or use its
// sampled histogram as the truth source. Wire zero is the least significant bit.
function ideal(ir: IR) {
  const size = 2 ** ir.qubits
  let re = new Float64Array(size)
  let im = new Float64Array(size)
  re[0] = 1
  for (const {op, qubits, params} of ir.ops) {
    const nextR = new Float64Array(size)
    const nextI = new Float64Array(size)
    const [a,b,c] = qubits.map(q => 1 << q)
    const theta = params[0] ?? 0
    const cos = Math.cos(theta/2), sin = Math.sin(theta/2), h = Math.SQRT1_2
    for (let i=0; i<size; i++) {
      if (!re[i] && !im[i]) continue
      const emit = (k:number, r=1, j=0) => {
        nextR[k] += r*re[i] - j*im[i]
        nextI[k] += r*im[i] + j*re[i]
      }
      const phase = (angle:number) => emit(i,Math.cos(angle),Math.sin(angle))
      const high = (i & a) !== 0
      const sign = high ? -1 : 1
      switch (op) {
        case "x": emit(i^a); break
        case "y": emit(i^a,0,sign); break
        case "z": emit(i,sign); break
        case "h": emit(i,sign*h); emit(i^a,h); break
        case "sx": emit(i,0.5,0.5); emit(i^a,0.5,-0.5); break
        case "s": case "sdg": emit(i, high ? 0 : 1, high ? (op === "s" ? 1 : -1) : 0); break
        case "t": case "tdg": phase(high ? (op === "t" ? 1 : -1)*Math.PI/4 : 0); break
        case "p": phase(high ? theta : 0); break
        case "rx": emit(i,cos); emit(i^a,0,-sin); break
        case "ry": emit(i,cos); emit(i^a,sign*sin); break
        case "rz": phase(-sign*theta/2); break
        case "cx": emit(high ? i^b : i); break
        case "cz": emit(i,high && (i & b) ? -1 : 1); break
        case "swap": emit(high === Boolean(i & b) ? i : i^a^b); break
        case "ccx": emit(high && (i & b) ? i^c : i); break
        case "rzz": phase((high === Boolean(i & b) ? -1 : 1)*theta/2); break
        default: throw new Error(error)
      }
    }
    re = nextR
    im = nextI
  }
  const p = Array.from(re, (x,k) => x*x + im[k]*im[k])
  if (!(Math.abs(p.reduce((a,b)=>a+b,0)-1) < 1e-10)) throw new Error(error)
  return p
}

function compare(ir: IR, r: ProviderResult) {
  const settings = { method:"independent-statevector-hoeffding-v1", alpha:0.001, maxQubits:8, maxOps:512, zeroTolerance:1e-24 }
  if (ir.qubits > settings.maxQubits || ir.ops.length > settings.maxOps) {
    return {...settings, agreement:"INCONCLUSIVE", reason:"outside-oracle-limits"}
  }
  const probabilities = ideal(ir)
  let forbidden = 0, maxError = 0, support = 0
  for (const [index,p] of probabilities.entries()) {
    const observed = r.counts[index.toString(2).padStart(ir.qubits,"0")] ?? 0
    if (p < settings.zeroTolerance) forbidden += observed
    else support++
    maxError = Math.max(maxError, Math.abs(observed/r.shots - p))
  }
  // With two supported outcomes the deviations are identical. Use one
  // two-sided bound (the specified 3q smoke test), otherwise Bonferroni.
  const tests = support <= 2 ? 1 : support
  const tolerance = Math.sqrt(Math.log(2*tests/settings.alpha)/(2*r.shots))
  const agreement = forbidden || maxError > tolerance ? "FAIL" : tolerance >= 1 ? "INCONCLUSIVE" : "PASS"
  const stable = (x: number) => Number(x.toFixed(12))
  return { ...settings, agreement, support, forbidden, maxError:stable(maxError), tolerance:stable(tolerance) }
}

function construct(snapshot: Frozen, job: Job, r: ProviderResult, exportedAt: string) {
  if (![job.jobId, job.workspaceId, job.credentialVersion].every(v=>typeof v==="string" && uuid.test(v)) ||
      !time(job.createdAt) || !time(exportedAt) ||
      typeof job.providerJobId !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(job.providerJobId) ||
      job.tag !== job.jobId || job.estimatedCostUsd !== 0 ||
      !Number.isSafeInteger(job.shots) || job.shots < 1 || job.shots > 4096) throw new Error(error)
  const frozen = prepareCircuit(snapshot.source)
  if (jcsCanonicalize(snapshot) !== jcsCanonicalize(frozen)) throw new Error(error)
  if (!isRecord(r) || Object.keys(r).length !== resultKeys.length || !resultKeys.every(k=>Object.hasOwn(r,k)) ||
      r.device !== "cpu" || r.costUsd !== 0 || r.providerJobId !== job.providerJobId ||
      r.tag !== job.tag || r.shots !== job.shots || !isRecord(r.counts) ||
      typeof r.submittedSha256 !== "string" || !digest.test(r.submittedSha256) ||
      (r.runtimeSeconds !== null && (!Number.isFinite(r.runtimeSeconds) || r.runtimeSeconds < 0))) throw new Error(error)
  let observedShots = 0
  for (const [bits,n] of Object.entries(r.counts)) {
    if (bits.length !== frozen.ir.qubits || !/^[01]+$/.test(bits) ||
        !Number.isSafeInteger(n) || n < 0 || n > job.shots) throw new Error(error)
    observedShots += n
  }
  if (observedShots !== job.shots) throw new Error(error)
  const result = { ...r, counts:{...r.counts} }
  const check = compare(frozen.ir, result)
  const countsSha256 = jcsSha256Hex(result.counts)
  // The versioned OQ2 representation carries a fixed profile marker. Rebuild
  // it to identify the Neon worker without changing historical Qiskit records.
  const neon = sha256Hex(cpuOq2(frozen.ir)) === r.submittedSha256
  const preimage = {
    schema_version:version, canonicalization:"RFC-8785-JCS", evidence_class:"SIMULATED", hardware:false,
    provider:"bluequbit", providerVerified:false, status:"COMPLETED_REPORTED", exportedAt,
    verification:"OFFLINE_INTEGRITY_ONLY", scientific_validity:"NOT_ESTABLISHED_BY_RECEIPT",
    compiler:"quantum-ide/engine.ts@9db25899e139e70faa9a77d548a070963b9fc3ea",
    workerProfile:neon
      ? {adapter:"qal-neon-oq2-v1",device:"cpu",maxShots:4096,maxQubits:12,maxOps:2000}
      : {bluequbit:"0.20.0b1",qiskit:"2.6.3",device:"cpu",maxShots:4096,maxQubits:12,maxOps:2000},
    submittedFormat:neon ? "cirq-oq2-utf8" : "qiskit-qasm2-utf8", measurementMode:"BITSTRING_COUNTS", bitOrder:"c[n-1]..c[0]",
    frozen, job, result, observedShots,
    // Input is the complete provider count map. No pooling, renormalization, top-K selection or bit reversal.
    rawCountsSha256:countsSha256, normalizedCountsSha256:countsSha256, resultSha256:jcsSha256Hex(result),
    check, agreement:check.agreement,
  }
  return {...preimage, receipt_sha256:jcsSha256Hex(preimage)}
}

export function makeReceipt(frozen: Frozen, meta: Meta) {
  const {jobId,providerJobId,workspaceId,credentialVersion,shots,tag,estimatedCostUsd,createdAt,result} = meta
  return construct(frozen, {jobId,providerJobId,workspaceId,credentialVersion,shots,tag,estimatedCostUsd,createdAt}, result, new Date().toISOString())
}

/** Recompile and validate the entire object, including redundant digests and the scientific check. */
export function verifyReceipt(value: unknown): boolean {
  try {
    if (!isRecord(value) || value.schema_version !== version || typeof value.exportedAt !== "string" || !isRecord(value.job)) return false
    const {jobId,providerJobId,workspaceId,credentialVersion,shots,tag,estimatedCostUsd,createdAt} = value.job as Job
    const expected = construct(value.frozen as Frozen, {jobId,providerJobId,workspaceId,credentialVersion,shots,tag,estimatedCostUsd,createdAt},
      value.result as ProviderResult, value.exportedAt)
    return jcsCanonicalize(value) === jcsCanonicalize(expected)
  } catch {
    return false
  }
}

/** Parse untrusted imports before verifying. Strict JSON rejects duplicate count keys. */
export function verifyReceiptText(raw: string): boolean {
  try {
    return verifyReceipt(parseJsonStrict(raw, {maxBytes:1_048_576, maxDepth:20}))
  } catch {
    return false
  }
}

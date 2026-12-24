/**
 * Local OpenQASM peaked-circuit analyzer & reproducible evidence exporter.
 *
 * Strictly honors MAX_QUBITS = 12 in the TypeScript browser engine; larger circuits
 * refuse cleanly and direct the operator to local HORUS Python solvers (product / stabilizer / MPS).
 */

import { jcsCanonicalize, jcsSha256Hex } from "../osiris/jcs.ts"
import { MAX_QUBITS, compileSource, sha256Hex, simulateSource } from "./engine.ts"
import { INTEGRITY_IS_NOT_VALIDITY } from "./evidence-taxonomy.ts"

export const SAMPLE_PEAKED_QASM = `OPENQASM 3.0;
include "stdgates.inc";
qubit[4] q;
bit[4] c;
rx(0.785398163397) q[0];
rx(0.785398163397) q[1];
rx(0.785398163397) q[2];
rx(0.785398163397) q[3];
cx q[0], q[1];
cx q[2], q[3];
rz(0.314159265359) q[0];
rz(-0.314159265359) q[0];
cx q[0], q[1];
cx q[2], q[3];
rx(-0.735398163397) q[0];
rx(-0.735398163397) q[1];
rx(-0.735398163397) q[2];
rx(-0.735398163397) q[3];
x q[1];
x q[3];
c[0] = measure q[0];
c[1] = measure q[1];
c[2] = measure q[2];
c[3] = measure q[3];
`

export interface PeakedCandidate {
  bitstring: string
  counts: number
  probability: number
}

export interface PeakedAnalysisResult {
  status: "SOLVED_LOCAL" | "INVALID_CIRCUIT" | "EXCEEDS_BROWSER_QUBIT_LIMIT"
  tier: "IDEAL SIM" | "UNAVAILABLE"
  hardware: false
  nQubits: number
  shots: number
  seed: number
  sourceSha256: string
  peakBitstring: string | null
  peakProbability: number | null
  secondProbability: number | null
  peakMargin: number | null
  shannonEntropyBits: number | null
  candidates: PeakedCandidate[]
  counts: Record<string, number>
  diagnostics: string[]
  fallbackHint?: string
  evidenceExport: {
    schema: "horus.qide.peaked-evidence.v1"
    tier: "IDEAL SIM" | "UNAVAILABLE"
    hardware: false
    integrityNotice: string
    evidenceSha256: string
    canonicalJson: string
  }
}

export function analyzePeakedQasmLocal(
  qasmSource: string,
  opts?: { shots?: number; seed?: number },
): PeakedAnalysisResult {
  const shots = Math.max(1, Math.min(65_536, Math.floor(opts?.shots ?? 1024)))
  const seed = (opts?.seed ?? 420) >>> 0
  const sourceSha256 = sha256Hex(qasmSource)
  const compiled = compileSource(qasmSource)

  if (!compiled.ok) {
    const diags = compiled.diagnostics.map((d) => `line ${d.line}:${d.column}: ${d.message}`)
    const payload = {
      schema: "horus.qide.peaked-evidence.v1" as const,
      status: "INVALID_CIRCUIT" as const,
      tier: "UNAVAILABLE" as const,
      hardware: false as const,
      sourceSha256,
      diagnostics: diags,
    }
    return {
      status: "INVALID_CIRCUIT",
      tier: "UNAVAILABLE",
      hardware: false,
      nQubits: compiled.numQubits,
      shots,
      seed,
      sourceSha256,
      peakBitstring: null,
      peakProbability: null,
      secondProbability: null,
      peakMargin: null,
      shannonEntropyBits: null,
      candidates: [],
      counts: {},
      diagnostics: diags,
      evidenceExport: {
        schema: "horus.qide.peaked-evidence.v1",
        tier: "UNAVAILABLE",
        hardware: false,
        integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
        evidenceSha256: jcsSha256Hex(payload),
        canonicalJson: jcsCanonicalize(payload),
      },
    }
  }

  if (compiled.numQubits > MAX_QUBITS) {
    const payload = {
      schema: "horus.qide.peaked-evidence.v1" as const,
      status: "EXCEEDS_BROWSER_QUBIT_LIMIT" as const,
      tier: "UNAVAILABLE" as const,
      hardware: false as const,
      nQubits: compiled.numQubits,
      browserMaxQubits: MAX_QUBITS,
      sourceSha256,
    }
    return {
      status: "EXCEEDS_BROWSER_QUBIT_LIMIT",
      tier: "UNAVAILABLE",
      hardware: false,
      nQubits: compiled.numQubits,
      shots,
      seed,
      sourceSha256,
      peakBitstring: null,
      peakProbability: null,
      secondProbability: null,
      peakMargin: null,
      shannonEntropyBits: null,
      candidates: [],
      counts: {},
      diagnostics: [`Circuit uses ${compiled.numQubits} qubits; browser engine ceiling is ${MAX_QUBITS}.`],
      fallbackHint:
        "Use local HORUS Python peaked_solver (product_lightcone / clifford_stabilizer / mps_aer) instead of simulating >12q in browser.",
      evidenceExport: {
        schema: "horus.qide.peaked-evidence.v1",
        tier: "UNAVAILABLE",
        hardware: false,
        integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
        evidenceSha256: jcsSha256Hex(payload),
        canonicalJson: jcsCanonicalize(payload),
      },
    }
  }

  const sim = simulateSource(qasmSource, { shots, seed })
  if (!sim.ok) {
    const errMsg =
      sim.compile.diagnostics.map((d) => d.message).join("; ") ||
      sim.scientificNote ||
      "Simulation rejected"
    const payload = {
      schema: "horus.qide.peaked-evidence.v1" as const,
      status: "INVALID_CIRCUIT" as const,
      tier: "UNAVAILABLE" as const,
      hardware: false as const,
      sourceSha256,
      error: errMsg,
    }
    return {
      status: "INVALID_CIRCUIT",
      tier: "UNAVAILABLE",
      hardware: false,
      nQubits: compiled.numQubits,
      shots,
      seed,
      sourceSha256,
      peakBitstring: null,
      peakProbability: null,
      secondProbability: null,
      peakMargin: null,
      shannonEntropyBits: null,
      candidates: [],
      counts: {},
      diagnostics: [errMsg],
      evidenceExport: {
        schema: "horus.qide.peaked-evidence.v1",
        tier: "UNAVAILABLE",
        hardware: false,
        integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
        evidenceSha256: jcsSha256Hex(payload),
        canonicalJson: jcsCanonicalize(payload),
      },
    }
  }

  const total = Object.values(sim.counts).reduce((a, b) => a + b, 0) || 1
  const candidates: PeakedCandidate[] = Object.entries(sim.counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([bitstring, counts]) => ({
      bitstring,
      counts,
      probability: counts / total,
    }))

  const p1 = candidates[0]?.probability ?? 0
  const p2 = candidates[1]?.probability ?? 0
  const body = {
    schema: "horus.qide.peaked-evidence.v1" as const,
    status: "SOLVED_LOCAL" as const,
    tier: "IDEAL SIM" as const,
    hardware: false as const,
    nQubits: compiled.numQubits,
    shots: sim.shots,
    seed: sim.seed,
    sourceSha256,
    openqasm3Sha256: sha256Hex(compiled.openqasm3),
    peakBitstring: candidates[0]?.bitstring ?? null,
    peakProbability: p1,
    secondProbability: p2,
    counts: sim.counts,
  }

  return {
    status: "SOLVED_LOCAL",
    tier: "IDEAL SIM",
    hardware: false,
    nQubits: compiled.numQubits,
    shots: sim.shots,
    seed: sim.seed,
    sourceSha256,
    peakBitstring: body.peakBitstring,
    peakProbability: p1,
    secondProbability: p2,
    peakMargin: Math.max(0, p1 - p2),
    shannonEntropyBits: sim.shannonEntropyBits,
    candidates,
    counts: sim.counts,
    diagnostics: [],
    evidenceExport: {
      schema: "horus.qide.peaked-evidence.v1",
      tier: "IDEAL SIM",
      hardware: false,
      integrityNotice: INTEGRITY_IS_NOT_VALIDITY,
      evidenceSha256: jcsSha256Hex(body),
      canonicalJson: jcsCanonicalize(body),
    },
  }
}

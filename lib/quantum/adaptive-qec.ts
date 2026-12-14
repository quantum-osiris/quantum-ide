/**
 * "DNA-Lang Adaptive QEC" starter circuit, its matched control, and a measured demonstration.
 *
 * What it is: a 3-qubit bit-flip repetition code (data q0..q2, syndrome ancillas q3..q4) with an injected X
 * error on q1, syndrome extraction, and *coherent* syndrome-dependent correction: Toffoli gates apply X to a
 * data qubit only for its syndrome pattern (11 → q1, 10 → q0, 01 → q2). The compiler has no classical
 * feed-forward, so the correction is controlled by the ancillas quantumly; no new syntax is used.
 * The decoder then un-encodes and undoes the logical preparation, so a successful correction leaves every
 * data qubit in |0⟩ and the ancillas holding the syndrome.
 *
 * Why it is the optimisation showcase: each parity check is written as a self-contained gene in the H·CZ·H
 * form (equivalent to CX d→a). Composing two checks on the same ancilla leaves adjacent H·H pairs, which the
 * cancel-inverses pass removes and the commute-schedule pass re-packs. The redundancy comes from gene
 * composition, not from padding: each gene is correct on its own.
 *
 * The matched control is the same organism without the `inject_error` genome call.
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import { simulateSource } from "./engine.ts"

export const ADAPTIVE_QEC_ID = "dnalang-adaptive-qec-5q"
export const ADAPTIVE_QEC_FILENAME = "adaptive_qec.dna"
export const ADAPTIVE_QEC_TITLE = "DNA-Lang Adaptive QEC"
export const INJECT_ERROR_CALL = "    inject_error() @ [1];\n"

export const ADAPTIVE_QEC_SOURCE = `// DNA-Lang Adaptive QEC: bit-flip repetition code with syndrome-dependent (Toffoli) correction.
// Data qubits q0..q2, syndrome ancillas q3 (checks q0,q1) and q4 (checks q1,q2).
organism AdaptiveQEC {
  gene prepare(theta) on d {
    fold(theta) d;
  }
  gene encode() on d0, d1, d2 {
    bond d0, d1;
    bond d0, d2;
  }
  gene inject_error() on d {
    flip d;
  }
  // One parity check as a self-contained H-CZ-H gadget (equivalent to CX d -> a).
  gene zcheck() on d, a {
    helix a;
    cz d, a;
    helix a;
  }
  // Syndrome 11: the middle data qubit flipped.
  gene correct_middle() on a0, a1, t {
    toffoli a0, a1, t;
  }
  // Syndrome (s=1, n=0): flip t only when s is set and n is clear.
  gene correct_edge() on s, n, t {
    flip n;
    toffoli s, n, t;
    flip n;
  }
  gene decode(theta) on d0, d1, d2 {
    bond d0, d2;
    bond d0, d1;
    fold(-theta) d0;
  }
  gene readout() on d0, d1, d2, a0, a1 {
    cleave d0 -> m0;
    cleave d1 -> m1;
    cleave d2 -> m2;
    cleave a0 -> s0;
    cleave a1 -> s1;
  }
  genome {
    prepare(pi/3) @ [0];
    encode() @ [0, 1, 2];
${INJECT_ERROR_CALL}    zcheck() @ [0, 3];
    zcheck() @ [1, 3];
    zcheck() @ [1, 4];
    zcheck() @ [2, 4];
    correct_middle() @ [3, 4, 1];
    correct_edge() @ [3, 4, 0];
    correct_edge() @ [4, 3, 2];
    decode(pi/3) @ [0, 1, 2];
    readout() @ [0, 1, 2, 3, 4];
  }
}
`

/** The matched control: identical organism, no injected error. */
export const ADAPTIVE_QEC_CONTROL_SOURCE = ADAPTIVE_QEC_SOURCE.replace(INJECT_ERROR_CALL, "")

export interface AdaptiveQecArm {
  label: string
  shots: number
  counts: Record<string, number>
  /** Share of shots in which all three data qubits read 0 (the logical state was recovered). */
  dataRecoveredShare: number
  /** Most frequent syndrome (a1 a0), read from bitstring positions q4 q3. */
  dominantSyndrome: string
  receiptSha256: string | null
}

export interface AdaptiveQecDemo {
  ok: boolean
  seed: number
  arms: AdaptiveQecArm[]
  error?: string
}

export type AdaptiveQecFaultTarget = "none" | "x_q0" | "x_q1" | "x_q2" | "z_q1"

export const ADAPTIVE_QEC_FAULT_OPTIONS: ReadonlyArray<{
  id: AdaptiveQecFaultTarget
  shortLabel: string
  armLabel: string
  expectedSyndrome: string
  op: "none" | "x" | "z"
  qubits: number[]
  note: string
}> = [
  {
    id: "none",
    shortLabel: "None",
    armLabel: "injected fault: none (baseline)",
    expectedSyndrome: "00",
    op: "none",
    qubits: [],
    note: "Zero fault injected: syndrome 00 and 100% logical recovery.",
  },
  {
    id: "x_q0",
    shortLabel: "X on q0",
    armLabel: "injected X on q0",
    expectedSyndrome: "01",
    op: "x",
    qubits: [0],
    note: "Edge bit-flip on q0 triggers syndrome 01 (s1=0, s0=1) and correct_edge() @ [3, 4, 0] recovers 100%.",
  },
  {
    id: "x_q1",
    shortLabel: "X on q1",
    armLabel: "injected X on q1",
    expectedSyndrome: "11",
    op: "x",
    qubits: [1],
    note: "Middle bit-flip on q1 flips both Z0Z1 and Z1Z2 checks (syndrome 11); correct_middle() @ [3, 4, 1] recovers 100%.",
  },
  {
    id: "x_q2",
    shortLabel: "X on q2",
    armLabel: "injected X on q2",
    expectedSyndrome: "10",
    op: "x",
    qubits: [2],
    note: "Edge bit-flip on q2 triggers syndrome 10 (s1=1, s0=0) and correct_edge() @ [4, 3, 2] recovers 100%.",
  },
  {
    id: "z_q1",
    shortLabel: "Z on q1",
    armLabel: "injected Z on q1 (unprotected phase fault)",
    expectedSyndrome: "00",
    op: "z",
    qubits: [1],
    note: "Negative control: Z phase error commutes with Z-parity checks (syndrome 00) and corrupts the pi/3 superposition (d_Z = 1).",
  },
]

function arm(label: string, source: string, shots: number, seed: number): AdaptiveQecArm | string {
  const sim = simulateSource(source, { shots, seed, noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 } })
  if (!sim.ok) return sim.compile.diagnostics.map((d) => d.message).join("; ") || "simulation rejected"
  let recovered = 0
  const syndromes: Record<string, number> = {}
  for (const [bits, count] of Object.entries(sim.counts)) {
    // Bitstrings are q4 q3 q2 q1 q0.
    if (bits.slice(2) === "000") recovered += count
    const s = bits.slice(0, 2)
    syndromes[s] = (syndromes[s] ?? 0) + count
  }
  const dominantSyndrome = Object.entries(syndromes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "??"
  return {
    label,
    shots: sim.shots,
    counts: sim.counts,
    dataRecoveredShare: recovered / sim.shots,
    dominantSyndrome,
    receiptSha256: sim.receipt?.receipt_sha256 ?? null,
  }
}

/** Ideal (noiseless) runs of both arms with the same seed and shots. Every number is MEASURED by the engine. */
export function runAdaptiveQecDemo(shots = 1024, seed = 42): AdaptiveQecDemo {
  const injected = arm("injected X on q1", ADAPTIVE_QEC_SOURCE, shots, seed)
  const control = arm("control (no injected error)", ADAPTIVE_QEC_CONTROL_SOURCE, shots, seed)
  if (typeof injected === "string" || typeof control === "string") {
    return { ok: false, seed, arms: [], error: typeof injected === "string" ? injected : (control as string) }
  }
  return { ok: true, seed, arms: [injected, control] }
}

/** Build an AdaptiveQEC DNA-Lang buffer matching the chosen fault target while keeping comments/structure intact. */
export function buildAdaptiveQecSourceForFault(faultTarget: AdaptiveQecFaultTarget): string {
  if (faultTarget === "x_q1") return ADAPTIVE_QEC_SOURCE
  if (faultTarget === "none") return ADAPTIVE_QEC_CONTROL_SOURCE
  if (faultTarget === "x_q0") return ADAPTIVE_QEC_SOURCE.replace(INJECT_ERROR_CALL, "    inject_error() @ [0];\n")
  if (faultTarget === "x_q2") return ADAPTIVE_QEC_SOURCE.replace(INJECT_ERROR_CALL, "    inject_error() @ [2];\n")
  // z_q1: switch inject_error body from `flip d;` to `zflip d;` on q1
  return ADAPTIVE_QEC_SOURCE.replace("  gene inject_error() on d {\n    flip d;\n  }", "  gene inject_error() on d {\n    zflip d;\n  }")
}

/** Interactive fault-target comparison against matched no-fault control (all values MEASURED by simulateSource). */
export function runAdaptiveQecFaultComparison(
  faultTarget: AdaptiveQecFaultTarget,
  shots = 1024,
  seed = 42,
): AdaptiveQecDemo & { faultTarget: AdaptiveQecFaultTarget; faultNote: string } {
  const meta = ADAPTIVE_QEC_FAULT_OPTIONS.find((o) => o.id === faultTarget) ?? ADAPTIVE_QEC_FAULT_OPTIONS[2]
  const treatmentSource = buildAdaptiveQecSourceForFault(meta.id)
  const injected = arm(meta.armLabel, treatmentSource, shots, seed)
  const control = arm("control (no injected error)", ADAPTIVE_QEC_CONTROL_SOURCE, shots, seed)
  if (typeof injected === "string" || typeof control === "string") {
    return {
      ok: false,
      seed,
      faultTarget: meta.id,
      faultNote: meta.note,
      arms: [],
      error: typeof injected === "string" ? injected : (control as string),
    }
  }
  return {
    ok: true,
    seed,
    faultTarget: meta.id,
    faultNote: meta.note,
    arms: [injected, control],
  }
}

// ── Phase 2 Comprehensive Scientific & Negative-Control Validation Suite ──────

export interface AdaptiveQecCaseResult {
  id: string
  category:
    | "no-error-control"
    | "single-x-correctable"
    | "logical-state-preservation"
    | "weight-2-x-negative-control"
    | "phase-z-negative-control"
    | "noisy-regime"
  description: string
  thetaExpr: string
  injectedOp: "none" | "x" | "z"
  injectedQubits: number[]
  expectedSyndrome: string
  observedSyndrome: string
  expectedRecoveryBehavior: "RECOVERED" | "LOGICAL_FAILURE_EXPECTED" | "NOISY_DEGRADED"
  dataRecoveredShare: number
  passedValidation: boolean
  shots: number
  seed: number
  receiptSha256: string | null
}

export interface AdaptiveQecValidationSuiteReport {
  ok: boolean
  codeParameters: {
    name: string
    dataQubits: number
    ancillaQubits: number
    totalQubits: number
    bitFlipDistance: number
    phaseFlipDistance: number
    correctsSingleBitFlip: boolean
    correctsPhaseFlip: boolean
    decodingMechanism: string
  }
  cases: AdaptiveQecCaseResult[]
}

/**
 * Build a parameterized DNA-Lang Adaptive QEC organism with configurable initial angle `thetaExpr`
 * and optional injected X or Z errors on specified data qubits `0..2`.
 */
export function buildAdaptiveQecVariant(params: {
  thetaExpr?: string
  errorOp?: "none" | "x" | "z"
  errorQubits?: number[]
}): string {
  const theta = params.thetaExpr ?? "pi/3"
  const op = params.errorOp ?? "x"
  const targets = params.errorQubits ?? []
  const dnaGate = op === "z" ? "zflip" : "flip"
  const errorCalls =
    op === "none" || targets.length === 0
      ? ""
      : targets.map((q) => `    inject_error() @ [${q}];\n`).join("")

  return `organism AdaptiveQECVariant {
  gene prepare(theta) on d {
    fold(theta) d;
  }
  gene encode() on d0, d1, d2 {
    bond d0, d1;
    bond d0, d2;
  }
  gene inject_error() on d {
    ${dnaGate} d;
  }
  gene zcheck() on d, a {
    helix a;
    cz d, a;
    helix a;
  }
  gene correct_middle() on a0, a1, t {
    toffoli a0, a1, t;
  }
  gene correct_edge() on s, n, t {
    flip n;
    toffoli s, n, t;
    flip n;
  }
  gene decode(theta) on d0, d1, d2 {
    bond d0, d2;
    bond d0, d1;
    fold(-theta) d0;
  }
  gene readout() on d0, d1, d2, a0, a1 {
    cleave d0 -> m0;
    cleave d1 -> m1;
    cleave d2 -> m2;
    cleave a0 -> s0;
    cleave a1 -> s1;
  }
  genome {
    prepare(${theta}) @ [0];
    encode() @ [0, 1, 2];
${errorCalls}    zcheck() @ [0, 3];
    zcheck() @ [1, 3];
    zcheck() @ [1, 4];
    zcheck() @ [2, 4];
    correct_middle() @ [3, 4, 1];
    correct_edge() @ [3, 4, 0];
    correct_edge() @ [4, 3, 2];
    decode(${theta}) @ [0, 1, 2];
    readout() @ [0, 1, 2, 3, 4];
  }
}
`
}

export function runAdaptiveQecValidationSuite(
  shots = 512,
  seed = 42,
): AdaptiveQecValidationSuiteReport {
  const cases: AdaptiveQecCaseResult[] = []

  function evaluateCase(spec: {
    id: string
    category: AdaptiveQecCaseResult["category"]
    description: string
    thetaExpr: string
    injectedOp: "none" | "x" | "z"
    injectedQubits: number[]
    expectedSyndrome: string
    expectedRecoveryBehavior: AdaptiveQecCaseResult["expectedRecoveryBehavior"]
    noise?: { depolarizing1Q: number; depolarizing2Q: number; readoutError: number }
    predicate: (recoveredShare: number, dominantSyndrome: string) => boolean
  }): void {
    const src = buildAdaptiveQecVariant({
      thetaExpr: spec.thetaExpr,
      errorOp: spec.injectedOp,
      errorQubits: spec.injectedQubits,
    })
    const sim = simulateSource(src, {
      shots,
      seed,
      noise: spec.noise ?? { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
    })
    let recovered = 0
    const syndromes: Record<string, number> = {}
    for (const [bits, count] of Object.entries(sim.counts)) {
      if (bits.slice(2) === "000") recovered += count
      const s = bits.slice(0, 2)
      syndromes[s] = (syndromes[s] ?? 0) + count
    }
    const dominantSyndrome =
      Object.entries(syndromes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "??"
    const recoveredShare = Number((recovered / sim.shots).toFixed(6))
    const passed = sim.ok && spec.predicate(recoveredShare, dominantSyndrome)

    cases.push({
      id: spec.id,
      category: spec.category,
      description: spec.description,
      thetaExpr: spec.thetaExpr,
      injectedOp: spec.injectedOp,
      injectedQubits: spec.injectedQubits,
      expectedSyndrome: spec.expectedSyndrome,
      observedSyndrome: dominantSyndrome,
      expectedRecoveryBehavior: spec.expectedRecoveryBehavior,
      dataRecoveredShare: recoveredShare,
      passedValidation: passed,
      shots: sim.shots,
      seed,
      receiptSha256: sim.receipt?.receipt_sha256 ?? null,
    })
  }

  // 1. No-error control
  evaluateCase({
    id: "control-no-error",
    category: "no-error-control",
    description: "No injected error on arbitrary superposition (theta=pi/3): syndrome 00, 100% recovery",
    thetaExpr: "pi/3",
    injectedOp: "none",
    injectedQubits: [],
    expectedSyndrome: "00",
    expectedRecoveryBehavior: "RECOVERED",
    predicate: (rec, syn) => rec === 1 && syn === "00",
  })

  // 2. All 3 single-qubit X-error locations (q0, q1, q2)
  for (const [q, expectedSyn] of [
    [0, "01"],
    [1, "11"],
    [2, "10"],
  ] as const) {
    evaluateCase({
      id: `single-x-q${q}`,
      category: "single-x-correctable",
      description: `Single bit-flip X error on q${q} triggers unique syndrome ${expectedSyn} and recovers 100%`,
      thetaExpr: "pi/3",
      injectedOp: "x",
      injectedQubits: [q],
      expectedSyndrome: expectedSyn,
      expectedRecoveryBehavior: "RECOVERED",
      predicate: (rec, syn) => rec === 1 && syn === expectedSyn,
    })
  }

  // 3. Logical state preservation across |0_L⟩ (0), |1_L⟩ (pi), |+_L⟩ (pi/2), |-_L⟩ (-pi/2) with X error on q1
  for (const [label, theta] of [
    ["logical-0", "0"],
    ["logical-1", "pi"],
    ["logical-plus", "pi/2"],
    ["logical-minus", "-pi/2"],
  ] as const) {
    evaluateCase({
      id: `state-${label}-x-q1`,
      category: "logical-state-preservation",
      description: `Logical state ${label} (theta=${theta}) with X error on q1 recovers to |000⟩ after un-encoding`,
      thetaExpr: theta,
      injectedOp: "x",
      injectedQubits: [1],
      expectedSyndrome: "11",
      expectedRecoveryBehavior: "RECOVERED",
      predicate: (rec, syn) => rec === 1 && syn === "11",
    })
  }

  // 4. Negative controls: weight-2 bit-flip errors exceed d_X=3 correction radius (t=1) and cause logical failure
  for (const [pair, aliasedSyndrome] of [
    [[0, 1], "10"],
    [[1, 2], "01"],
    [[0, 2], "11"],
  ] as const) {
    evaluateCase({
      id: `neg-weight2-x-q${pair[0]}q${pair[1]}`,
      category: "weight-2-x-negative-control",
      description: `Weight-2 X error on (q${pair[0]}, q${pair[1]}) aliases to syndrome ${aliasedSyndrome} and causes logical bit-flip failure (0% recovery on |0_L⟩)`,
      thetaExpr: "0",
      injectedOp: "x",
      injectedQubits: [...pair],
      expectedSyndrome: aliasedSyndrome,
      expectedRecoveryBehavior: "LOGICAL_FAILURE_EXPECTED",
      predicate: (rec, syn) => rec === 0 && syn === aliasedSyndrome,
    })
  }

  // 5. Negative control: single phase-flip (Z) error on |+_L⟩ (theta=pi/2) is invisible to Z-parity checks (syndrome 00) and flips |+_L⟩ -> |-_L⟩
  evaluateCase({
    id: "neg-phase-z-q1",
    category: "phase-z-negative-control",
    description: "Single Z phase error on q1 for |+_L⟩ produces trivial syndrome 00 and 0% recovery (proving 3Q bit-flip code does not protect against Z errors)",
    thetaExpr: "pi/2",
    injectedOp: "z",
    injectedQubits: [1],
    expectedSyndrome: "00",
    expectedRecoveryBehavior: "LOGICAL_FAILURE_EXPECTED",
    predicate: (rec, syn) => rec === 0 && syn === "00",
  })

  // 6. Noisy regimes (QCCD vs Heavy-Hex)
  evaluateCase({
    id: "noisy-qccd-x-q1",
    category: "noisy-regime",
    description: "QCCD Trapped-Ion noise regime (p1=1e-4, p2=1.5e-3, ro=2e-3) with X error on q1",
    thetaExpr: "pi/3",
    injectedOp: "x",
    injectedQubits: [1],
    expectedSyndrome: "11",
    expectedRecoveryBehavior: "NOISY_DEGRADED",
    noise: { depolarizing1Q: 0.0001, depolarizing2Q: 0.0015, readoutError: 0.002 },
    predicate: (rec, syn) => rec > 0.85 && rec < 1.0 && syn === "11",
  })

  evaluateCase({
    id: "noisy-heron-x-q1",
    category: "noisy-regime",
    description: "Heavy-Hex superconducting noise regime (p1=5e-4, p2=6e-3, ro=1.2e-2) with X error on q1",
    thetaExpr: "pi/3",
    injectedOp: "x",
    injectedQubits: [1],
    expectedSyndrome: "11",
    expectedRecoveryBehavior: "NOISY_DEGRADED",
    noise: { depolarizing1Q: 0.0005, depolarizing2Q: 0.006, readoutError: 0.012 },
    predicate: (rec, syn) => rec > 0.65 && rec < 1.0 && syn === "11",
  })

  return {
    ok: cases.every((c) => c.passedValidation),
    codeParameters: {
      name: "[[3, 1, d_X=3 / d_Z=1]] Coherent Bit-Flip Repetition Code",
      dataQubits: 3,
      ancillaQubits: 2,
      totalQubits: 5,
      bitFlipDistance: 3,
      phaseFlipDistance: 1,
      correctsSingleBitFlip: true,
      correctsPhaseFlip: false,
      decodingMechanism: "Coherent ancilla-controlled Toffoli feedback (no mid-circuit measurement feed-forward)",
    },
    cases,
  }
}

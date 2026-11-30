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
  label: "injected X on q1" | "control (no injected error)"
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

function arm(label: AdaptiveQecArm["label"], source: string, shots: number, seed: number): AdaptiveQecArm | string {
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

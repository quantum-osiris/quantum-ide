/**
 * Every price, error rate and model parameter shown by the Decision Matrix lives here, with a unit, a
 * source note, and the evidence label it carries in the UI. Components must not hardcode any of these.
 *
 * NOTE: the hardware error rates and prices below are the repository's illustrative
 * presets, carried over unchanged. Override them interactively in the Calibration drawer or replace each
 * with a cited vendor calibration snapshot or price sheet (and update `asOf`) when quoting live hardware.
 *
 * Erasable TypeScript, no imports, so `node --test` can load it.
 */

export type AssumptionLabel = "MODELED" | "ESTIMATED"

export interface Assumption {
  value: number
  unit: string
  label: AssumptionLabel
  source: string
}

const REPO_PRESET_NOTE =
  "Repository simulator preset (NOISE_OPTIONS in components/workbench/osiris-ide-workbench.tsx and SIMULATOR_NOISE_PROFILES in lib/osiris/benchmarks.ts). Illustrative; not a vendor calibration snapshot."
const REPO_PRICE_NOTE =
  "Repository preset (HARDWARE_SPECS in lib/osiris/benchmarks.ts / TARGET_SPECS in lib/osiris/providers/quantinuum.ts). Illustrative; not a vendor quote."

export const BACKEND_ASSUMPTIONS = {
  /** Date these values were recorded in this file. It is not a vendor publication date. */
  asOf: "2026-11-30",
  ownerReview:
    "Illustrative repository preset (recorded 2026-11-30) — use Calibration Override to enter a cited vendor snapshot or custom p1/p2/pm/pricing.",

  statevector: {
    displayName: "Statevector (ideal)",
    topology: "No connectivity constraint (classical simulation)",
    compiler: "dna-lang-ts compileSource (no transpilation)",
    usdPerShot: { value: 0, unit: "USD/shot", label: "MODELED", source: "Runs locally in the browser; no metered service is involved." } as Assumption,
  },

  heron_r2_heavy_hex: {
    displayName: "IBM Heron r2 (heavy-hex)",
    topology: "Heavy-hex lattice patch: 3 rows × 9 columns + bridge qubits (32 qubits). A generic heavy-hex model, not the device coupling map.",
    compiler: "dna-lang-ts compileSource + lib/quantum/routing.ts greedy SWAP-insertion estimate (not the IBM/Qiskit transpiler)",
    coupling: { rows: 3, cols: 9 },
    p1: { value: 0.001, unit: "error/1Q gate", label: "ESTIMATED", source: REPO_PRESET_NOTE } as Assumption,
    p2: { value: 0.006, unit: "error/2Q gate", label: "ESTIMATED", source: REPO_PRESET_NOTE } as Assumption,
    pm: { value: 0.012, unit: "error/measurement", label: "ESTIMATED", source: REPO_PRESET_NOTE } as Assumption,
    usdPer1kShots: { value: 0.32, unit: "USD/1,000 shots", label: "ESTIMATED", source: REPO_PRICE_NOTE } as Assumption,
    /** Native two-qubit gates per logical operation (basis with one native 2Q entangler, e.g. CZ). */
    decomposition: {
      cx: { value: 1, unit: "native 2Q", label: "MODELED", source: "One CNOT = one native entangler plus single-qubit gates." } as Assumption,
      cz: { value: 1, unit: "native 2Q", label: "MODELED", source: "CZ is native or one entangler plus single-qubit gates." } as Assumption,
      rzz: { value: 2, unit: "native 2Q", label: "MODELED", source: "RZZ(θ) = CX · RZ(θ) · CX (textbook identity)." } as Assumption,
      swap: { value: 3, unit: "native 2Q", label: "MODELED", source: "SWAP = 3 CNOT (textbook identity)." } as Assumption,
      ccx: { value: 6, unit: "native 2Q", label: "MODELED", source: "Toffoli = 6 CNOT (Nielsen & Chuang, Fig. 4.9)." } as Assumption,
    },
  },

  qccd_all_to_all: {
    displayName: "QCCD trapped-ion (all-to-all)",
    topology: "All-to-all connectivity assumed (QCCD transport not modeled)",
    compiler: "dna-lang-ts compileSource + gate decomposition only (no routing; not TKET)",
    p1: { value: 0.0003, unit: "error/1Q gate", label: "ESTIMATED", source: REPO_PRESET_NOTE } as Assumption,
    p2: { value: 0.0015, unit: "error/2Q gate", label: "ESTIMATED", source: REPO_PRESET_NOTE } as Assumption,
    pm: { value: 0.003, unit: "error/measurement", label: "ESTIMATED", source: REPO_PRESET_NOTE } as Assumption,
    usdPerHqc: { value: 10, unit: "USD/HQC", label: "ESTIMATED", source: REPO_PRICE_NOTE } as Assumption,
    hqc: {
      formula: "HQC = 5 + C·(N1q + 10·N2q + 5·Nm) / 5000",
      source:
        "Quantinuum H-Series HQC formula as implemented in lib/osiris/providers/quantinuum.ts (estimateQuantinuumHqc). C = shots.",
    },
    decomposition: {
      cx: { value: 1, unit: "native 2Q", label: "MODELED", source: "One CNOT = one native ZZ entangler plus single-qubit gates." } as Assumption,
      cz: { value: 1, unit: "native 2Q", label: "MODELED", source: "One native ZZ entangler plus single-qubit gates." } as Assumption,
      rzz: { value: 1, unit: "native 2Q", label: "MODELED", source: "Parameterised ZZ is assumed native." } as Assumption,
      swap: {
        value: 3,
        unit: "native 2Q",
        label: "MODELED",
        source: "Conservative: SWAP = 3 entanglers. A QCCD device may instead relabel or transport ions at zero gate cost; that is not modeled.",
      } as Assumption,
      ccx: { value: 6, unit: "native 2Q", label: "MODELED", source: "Toffoli = 6 CNOT (Nielsen & Chuang, Fig. 4.9); no native 3Q gate assumed." } as Assumption,
    },
  },

  /** Surface-code memory heuristic. It describes the error model, not the circuit in the editor. */
  surfaceCode: {
    formula: "p_L ≈ A · (p2 / p_th)^((d+1)/2)",
    A: {
      value: 0.03,
      unit: "dimensionless",
      label: "MODELED",
      source: "Fowler, Mariantoni, Martinis, Cleland, Phys. Rev. A 86, 032324 (2012), empirical fit P_L ≅ 0.03 (p/p_th)^d_e.",
    } as Assumption,
    pTh: { value: 0.0057, unit: "error/step", label: "MODELED", source: "Same paper: circuit-level threshold p_th ≅ 0.57%." } as Assumption,
    d: { value: 3, unit: "code distance", label: "MODELED", source: "Chosen for display (smallest distance that corrects one error); d_e = (d+1)/2 for odd d." } as Assumption,
  },
} as const

export type BackendId = "statevector" | "heron_r2_heavy_hex" | "qccd_all_to_all"
export const BACKEND_IDS: readonly BackendId[] = ["statevector", "heron_r2_heavy_hex", "qccd_all_to_all"]

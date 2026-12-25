// Static catalog for the IDE workbench: starter circuits, simulator noise presets
// and labels. Kept out of osiris-ide-workbench.tsx so the component holds behaviour only.
import { BACKEND_ASSUMPTIONS } from "@/lib/config/backend-assumptions"
import {
  ADAPTIVE_QEC_FILENAME,
  ADAPTIVE_QEC_ID,
  ADAPTIVE_QEC_SOURCE,
  ADAPTIVE_QEC_TITLE,
} from "@/lib/quantum/adaptive-qec"
import {
  ADAPTIVE_QEC_DYNAMIC_FILENAME,
  ADAPTIVE_QEC_DYNAMIC_ID,
  ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
  ADAPTIVE_QEC_DYNAMIC_TITLE,
  LAFLAMME_513_DNA_SOURCE,
  LAFLAMME_513_FILENAME,
  LAFLAMME_513_ID,
  LAFLAMME_513_TITLE,
} from "@/lib/quantum/laflamme-513"
import { QUANTUM_TEMPLATES, type NoiseConfig } from "@/lib/quantum/engine"

export interface StarterCircuitFile {
  id: string
  filename: string
  title: string
  subtitle: string
  qubits: number
  language: "dna-lang" | "openqasm"
  source: string
}

export const BLUEQUBIT_EXAMPLE: StarterCircuitFile = {
  id: "bluequbit-check",
  filename: "bluequbit_check.dna",
  title: "BlueQubit bit order",
  subtitle: "3 qubits · Expect 001 and 111 · 4,096 shots",
  qubits: 3,
  language: "dna-lang",
  source: `organism BlueQubitCheck {
  gene check() on a, b, c {
    flip a;
    helix b;
    bond b, c;
    cleave a -> ca;
    cleave b -> cb;
    cleave c -> cc;
  }
  genome {
    check() @ [0, 1, 2];
  }
}`,
}

export const STARTER_CIRCUITS: StarterCircuitFile[] = [
  {
    id: ADAPTIVE_QEC_ID,
    filename: ADAPTIVE_QEC_FILENAME,
    title: ADAPTIVE_QEC_TITLE,
    subtitle: "5Q repetition QEC w/ Toffoli correction & pass search",
    qubits: 5,
    language: "dna-lang",
    source: ADAPTIVE_QEC_SOURCE,
  },
  {
    id: "h2-qccd-qec-5q",
    filename: "h2_qccd_qec_starter.qasm",
    title: "5Q Repetition Syndrome Check (All-to-All)",
    subtitle: "3 data qubits + 2 parity ancillas",
    qubits: 5,
    language: "openqasm",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[5] q;",
      "bit[5] c;",
      "// 3 data qubits q[0..2] + 2 syndrome ancillas q[3..4] (all-to-all connectivity)",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "x q[1];",
      "cx q[0], q[3];",
      "cx q[1], q[3];",
      "cx q[1], q[4];",
      "cx q[2], q[4];",
      "measure q -> c;",
    ].join("\n"),
  },
  {
    id: "bell-2q",
    filename: "bell_state.dna",
    title: "Bell State 2Q",
    subtitle: "Maximally entangled |Φ+⟩ pair",
    qubits: 2,
    language: "dna-lang",
    source: QUANTUM_TEMPLATES[0].source,
  },
  {
    id: "ghz-4q",
    filename: "ghz_4q.dna",
    title: "GHZ 4Q",
    subtitle: "4-qubit log-depth entanglement",
    qubits: 4,
    language: "dna-lang",
    source: QUANTUM_TEMPLATES[1].source,
  },
  {
    id: "bitflip-3q-qec",
    filename: "bitflip_qec.qasm",
    title: "Bit-Flip QEC",
    subtitle: "5Q syndrome + Toffoli recovery",
    qubits: 5,
    language: "openqasm",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[5] q;",
      "bit[5] c;",
      "// 3-qubit bit-flip QEC: data q[0..2], syndrome ancillas q[3..4] (Z0*Z1, Z1*Z2)",
      "h q[0];",
      "cx q[0], q[1];",
      "cx q[0], q[2];",
      "cx q[0], q[3];",
      "cx q[1], q[3];",
      "cx q[1], q[4];",
      "cx q[2], q[4];",
      "ccx q[3], q[4], q[1];",
      "x q[4];",
      "ccx q[3], q[4], q[0];",
      "x q[4];",
      "x q[3];",
      "ccx q[3], q[4], q[2];",
      "x q[3];",
      "measure q -> c;",
    ].join("\n"),
  },
  {
    id: "vqe-h2-2q",
    filename: "vqe_h2.qasm",
    title: "VQE H2",
    subtitle: "2-qubit H2 variational ansatz",
    qubits: 2,
    language: "openqasm",
    source: [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[2] q;",
      "bit[2] c;",
      "x q[0];",
      "ry(0.38) q[0];",
      "cx q[0], q[1];",
      "rz(-0.22) q[1];",
      "cx q[0], q[1];",
      "measure q -> c;",
    ].join("\n"),
  },
  {
    id: "steane-7q",
    filename: "steane_qec.dna",
    title: "Steane [[7,1,3]]",
    subtitle: "7-qubit CSS logical state",
    qubits: 7,
    language: "dna-lang",
    source: QUANTUM_TEMPLATES.find((t) => t.id === "steane-7q")?.source ?? QUANTUM_TEMPLATES[0].source,
  },
  {
    id: LAFLAMME_513_ID,
    filename: LAFLAMME_513_FILENAME,
    title: LAFLAMME_513_TITLE,
    subtitle: "6Q cyclic XZZXI + 15-branch feed-forward",
    qubits: 6,
    language: "dna-lang",
    source: LAFLAMME_513_DNA_SOURCE,
  },
  {
    id: ADAPTIVE_QEC_DYNAMIC_ID,
    filename: ADAPTIVE_QEC_DYNAMIC_FILENAME,
    title: ADAPTIVE_QEC_DYNAMIC_TITLE,
    subtitle: "5Q mid-circuit syndrome + classical if (8 2Q)",
    qubits: 5,
    language: "openqasm",
    source: ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
  },
  BLUEQUBIT_EXAMPLE,
]

const HERON_A = BACKEND_ASSUMPTIONS.heron_r2_heavy_hex
const QCCD_A = BACKEND_ASSUMPTIONS.qccd_all_to_all

export const NOISE_OPTIONS: Record<"ideal" | "heron" | "qccd", { label: string; config: NoiseConfig }> = {
  ideal: { label: "Statevector (Ideal)", config: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 } },
  heron: {
    label: "Heron r2 Noise",
    config: { depolarizing1Q: HERON_A.p1.value, depolarizing2Q: HERON_A.p2.value, readoutError: HERON_A.pm.value },
  },
  qccd: {
    label: "QCCD Trapped-Ion (offline model)",
    config: { depolarizing1Q: QCCD_A.p1.value, depolarizing2Q: QCCD_A.p2.value, readoutError: QCCD_A.pm.value },
  },
}

export interface CloudProjectItem {
  id: string
  name: string
  language: "dnalang" | "openqasm3"
  sourceCode: string
  updatedAt: string
  workspaceId: string
  revision?: number
}

/** The Run/Compile buttons execute the bundled TypeScript engine in this browser tab, not osiris-cli. */
export const BROWSER_ENGINE_LABEL = "[in-browser TypeScript engine — osiris-cli did not run]"

export const WORKER_NOISE: Record<"ideal" | "heron" | "qccd", "ideal" | "heron_r2" | "qccd"> = {
  ideal: "ideal",
  heron: "heron_r2",
  qccd: "qccd",
}

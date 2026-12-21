// Closed fixture family for dna::}{::lang 0.5. The QASM is a deterministic
// rendering of the pinned dnalang-core 4069d445 fixtures, never a schedule.
// catalog.csv SHA-256 9ff5f1b7922723df1edd63d3c099a60ec52ce1a53ab5e3cba4fd40a3656efb51
export type TauArm = "bell" | "echo" | "odd" | "zero" | "ones" | "ramA" | "ramB" | "excA" | "excB" | "angle"

export interface TauCase {
  readonly id: string
  readonly arm: TauArm
  readonly waitNs: number
  readonly basis: string
  readonly angle: number // degrees on wire a
}

export interface TauCircuit extends TauCase {
  dna: string
  qasm: string
  probabilities: Record<string, number> // ideal, c1c0 order
}

const core = ["XX", "YY", "ZZ", "XY", "YX"]
const equalAxes = ["XX", "YY", "ZZ"]
const families: [TauArm, string[]][] = [
  ["bell", ["XX", "XY", "XZ", "YX", "YY", "YZ", "ZX", "ZY", "ZZ"]],
  ["echo", core], ["odd", core], ["zero", equalAxes], ["ones", equalAxes],
  ["ramA", ["XZ", "YZ"]], ["ramB", ["ZX", "ZY"]], ["excA", ["ZZ"]], ["excB", ["ZZ"]],
]

// Preserve exact emitted decimals across JavaScript engines. The Python
// compiler evaluates the angle expression in integer millidegrees first.
const angleLiterals = new Map<number, string>([
  [-90, "-1.5707963267948968"], [-51.843, "-0.9048310441114202"],
  [30, "0.5235987755982988"], [45, "0.7853981633974484"],
  [51.843, "0.9048310441114202"], [60, "1.0471975511965976"],
  [75, "1.3089969389957472"], [90, "1.5707963267948968"],
])

function makeCatalog(): readonly TauCase[] {
  const items: TauCase[] = []
  for (let waitNs = 0; waitNs <= 138000; waitNs += 2875) {
    const add = (arm: TauArm, basis: string, angle = 0) => {
      const suffix = angle === 0 ? "" : `_${angle > 0 ? "p" : "m"}${Math.round(Math.abs(angle) * 1000)}`
      const id = `tau_${arm}_${String(waitNs).padStart(6, "0")}_${basis}${suffix}`
      items.push(Object.freeze({ id, arm, waitNs, basis, angle }))
    }
    for (const [arm, bases] of families) for (const basis of bases) add(arm, basis)
    if ([0, 23000, 46000, 92000, 138000].includes(waitNs)) {
      for (const angle of angleLiterals.keys()) for (const basis of core) add("angle", basis, angle)
    }
  }
  return Object.freeze(items)
}

export const TAU_CASES = makeCatalog()
const byId = new Map(TAU_CASES.map((item) => [item.id, item] as const))

// Compute Pauli moments independently of the renderer. Waits are the identity
// in this ideal model. Neither relaxation nor a physical revival is assumed.
function ideal({ arm, basis, angle }: TauCase): Record<string, number> {
  const [x, y] = basis
  let a = 0
  let b = 0
  let ab = 0
  if (arm === "bell" || arm === "odd" || arm === "echo" || arm === "angle") {
    const theta = angle * (Math.PI / 180)
    if (basis === "XX") ab = Math.cos(theta)
    if (basis === "YY") ab = -Math.cos(theta)
    if (basis === "ZZ") ab = 1
    if (basis === "XY" || basis === "YX") ab = Math.sin(theta)
    if (arm === "odd" && y !== "X") ab = -ab
  } else {
    if (x === (arm === "ramA" ? "X" : "Z")) a = arm === "ones" || arm === "excA" ? -1 : 1
    if (y === (arm === "ramB" ? "X" : "Z")) b = arm === "ones" || arm === "excB" ? -1 : 1
    ab = a * b
  }
  return {
    "00": (1 + a + b + ab) / 4,
    "01": (1 - a + b - ab) / 4,
    "10": (1 + a - b - ab) / 4,
    "11": (1 - a - b + ab) / 4,
  }
}

export function buildTauCircuit(input: TauCase): TauCircuit {
  const item = byId.get(input.id)
  if (!item || item.arm !== input.arm || item.waitNs !== input.waitNs ||
      item.basis !== input.basis || item.angle !== input.angle) {
    throw new RangeError("Unknown or inconsistent τ circuit selection")
  }
  const { id, arm, waitNs, basis, angle } = item
  const dna: string[] = []
  const qasm = ["OPENQASM 3.0;", 'include "stdgates.inc";', "qubit[2] q;", "bit[2] c;"]
  const both = (source: string, ...ops: string[]) => {
    dna.push("    " + source + ";")
    for (const op of ops) qasm.push(op + ";")
  }
  const barrier = () => both("barrier a, b", "barrier q[0], q[1]")
  const h = (i: number) => both(`helix ${"ab"[i]}`, `h q[${i}]`)
  const idle = (half: boolean) => {
    if (!waitNs) return
    const delay = `delay[${half ? waitNs / 2 : waitNs}ns]`
    both(half ? "wait(T/2) a, b" : "wait(T) a, b", delay + " q[0]", delay + " q[1]")
  }
  if (arm === "bell" || arm === "odd" || arm === "echo" || arm === "angle") {
    h(0)
    both("bond a, b", "cx q[0], q[1]")
    if (arm === "angle") {
      both(`twist(${Math.round(angle * 1000)}*pi()/180000) a`, `rz(${angleLiterals.get(angle)}) q[0]`)
    }
  }
  if (arm === "ramA" || arm === "ramB") h(arm === "ramA" ? 0 : 1)
  if (arm === "ones" || arm === "excA") both("x a", "x q[0]")
  if (arm === "ones" || arm === "excB" || arm === "odd") both("x b", "x q[1]")
  barrier()
  idle(arm === "echo")
  if (arm === "echo") {
    barrier()
    both("echo(X) a, b", "x q[0]", "x q[1]")
    barrier()
    idle(true)
  }
  barrier()
  for (let i = 0; i < 2; i++) {
    if (basis[i] === "Y") both(`twist(-pi()/2) ${"ab"[i]}`, `rz(-1.5707963267948966) q[${i}]`)
    if (basis[i] !== "Z") h(i)
  }
  barrier()
  both("cleave a -> ca", "c[0] = measure q[0]")
  both("cleave b -> cb", "c[1] = measure q[1]")
  qasm.push("barrier q[0], q[1];")
  const source = [
    "lang dna 0.5;", `organism ${id} {`, `  gene probe(${waitNs ? "T: duration" : ""}) on a, b {`,
    ...dna, "  }", `  genome { probe(${waitNs ? waitNs + "ns" : ""}) @ [0, 1]; }`, "}", "",
  ].join("\n")
  return { ...item, dna: source, qasm: qasm.join("\n") + "\n", probabilities: ideal(item) }
}

/** A name alone is insufficient. Match the complete input, allowing only line endings. */
export function matchTauSource(dna: string): TauCircuit | null {
  if (dna.length > 1024) return null
  const normalized = dna.replace(/\r\n/g, "\n")
  const name = /^lang dna 0\.5;\norganism (tau_[A-Za-z0-9_]+) \{\n/.exec(normalized)?.[1]
  const item = name && byId.get(name)
  if (!item) return null
  const fixture = buildTauCircuit(item)
  return (normalized.endsWith("\n") ? normalized : normalized + "\n") === fixture.dna ? fixture : null
}

/** Rebuild the selected fixture from the local catalog. Never take code from a URL. */
export function tauEditorFile(params: URLSearchParams) {
  if (params.has("project") || params.has("template") ||
      params.getAll("tau").length !== 1 || params.getAll("format").length !== 1) return null
  const item = byId.get(params.get("tau") ?? "")
  const format = params.get("format")
  if (!item || (format !== "dna" && format !== "qasm")) return null
  const source = buildTauCircuit(item)[format]
  return {
    id: item.id, filename: item.id + "." + format, title: item.id, subtitle: "τ-phase · local simulation",
    qubits: 2, language: format === "dna" ? "dna-lang" as const : "openqasm" as const, source,
  }
}

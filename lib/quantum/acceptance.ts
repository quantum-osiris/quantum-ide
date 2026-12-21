// Three public two-wire exercises. This deliberately narrow reader never
// evaluates supplied expressions or asks the IDE compiler to grade itself.
export type Exercise = "bell_zz" | "positive_xy" | "idle_10ns"
export const EXERCISES: readonly { id: Exercise; title: string; goal: string }[] = [
  { id: "bell_zz", title: "Bell pair", goal: "Prepare a Bell pair with a controlling b. Reverse the bond to see the readout change." },
  { id: "positive_xy", title: "Phase sign", goal: "Rotate a by +90° and read X on a and Y on b. The opposite sign reverses the parity." },
  { id: "idle_10ns", title: "Exact wait", goal: "Wait exactly 10 ns on both wires. Try 0.01us as an equivalent duration. A 20 ns wait gives the same ideal probabilities." },
]

export function exerciseSource(id: Exercise, altered = false): string {
  const timed = id === "idle_10ns"
  const phase = id === "positive_xy"
  const ns = altered ? 20 : 10
  const name = phase ? `tau_angle_000000_XY_${altered ? "m" : "p"}90000` : `tau_bell_0000${timed ? ns : "00"}_ZZ`
  const body = [
    "helix a;", id === "bell_zz" && altered ? "bond b, a;" : "bond a, b;",
    ...(phase ? [`twist(${altered ? "-" : ""}90000*pi()/180000) a;`] : []),
    "barrier a, b;", ...(timed ? ["wait(T) a, b;"] : []), "barrier a, b;",
    ...(phase ? ["helix a;", "twist(-pi()/2) b;", "helix b;"] : []),
    "barrier a, b;", "cleave a -> ca;", "cleave b -> cb;",
  ]
  return [
    "lang dna 0.5;", `organism ${name} {`, `  gene probe(${timed ? "T: duration" : ""}) on a, b {`,
    ...body.map(s => "    " + s), "  }", `  genome { probe(${timed ? ns + "ns" : ""}) @ [0, 1]; }`, "}", "",
  ].join("\n")
}

type Op =
  | { gate: "helix" | "bond"; wire: number }
  | { gate: "twist"; wire: number; angle: number }
  | { gate: "wait" | "barrier" | "readA" | "readB" }

// Move the decimal point in a string so even tiny deviations from 10 ns fail.
function inNanoseconds(literal: string): string {
  const match = /^(\d+)(?:\.(\d+))?(ns|us|ms|s)$/.exec(literal)
  if (!match) throw new Error("Use a decimal duration with ns, us, ms or s.")
  const shift = ["ns", "us", "ms", "s"].indexOf(match[3]) * 3
  const frac = match[2] ?? ""
  const whole = (match[1] + frac.padEnd(shift, "0").slice(0, shift)).replace(/^0+(?=\d)/, "")
  const rest = frac.slice(shift).replace(/0+$/, "")
  return rest ? whole + "." + rest : whole
}

function parse(source: string) {
  if (typeof source !== "string" || source.length > 4096 || /[^\t\r\n -~]/.test(source)) {
    throw new Error("Use up to 4,096 ASCII characters.")
  }
  const tokens = source.match(/->|[A-Za-z_][A-Za-z_0-9]*|\d+(?:\.\d+)?(?:ns|us|ms|s)?|\S/g) ?? []
  let cursor = 0
  function take(...expected: string[]) {
    for (const token of expected) {
      if (tokens[cursor++] !== token) throw new Error(`Expected “${token}” at token ${cursor}.`)
    }
  }
  function wire() {
    const w = tokens[cursor++]
    if (w !== "a" && w !== "b") throw new Error("Use wire a or b.")
    return w === "a" ? 0 : 1
  }
  take("lang", "dna", "0.5", ";", "organism")
  if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(tokens[cursor++] ?? "")) throw new Error("Missing organism name.")
  take("{", "gene", "probe", "(")
  const timed = tokens[cursor] === "T"
  if (timed) take("T", ":", "duration")
  take(")", "on", "a", ",", "b", "{")
  const ops: Op[] = []
  while (tokens[cursor] !== "}") {
    const gate = tokens[cursor++]
    if (gate === "helix") {
      ops.push({ gate, wire: wire() })
    } else if (gate === "bond") {
      const control = wire()
      take(",")
      if (wire() === control) throw new Error("A bond needs two distinct wires.")
      ops.push({ gate, wire: control })
    } else if (gate === "barrier" || gate === "wait") {
      if (gate === "wait") {
        if (!timed) throw new Error("A wait requires a duration parameter.")
        take("(", "T", ")")
      }
      take("a", ",", "b")
      ops.push({ gate })
    } else if (gate === "twist") {
      take("(")
      const sign = tokens[cursor] === "-" ? -1 : 1
      if (sign < 0) take("-")
      const multiplier = tokens[cursor] !== "pi"
      const n = multiplier ? tokens[cursor++] : "1"
      if (multiplier) take("*")
      take("pi", "(", ")", "/")
      const d = tokens[cursor++]
      if (!/^[0-9]{1,9}$/.test(n) || !/^[1-9][0-9]{0,8}$/.test(d)) throw new Error("Use a signed integer multiple of pi() over a positive integer.")
      take(")")
      ops.push({ gate, wire: wire(), angle: sign * Number(n) * Math.PI / Number(d) })
    } else if (gate === "cleave") {
      const w = wire()
      take("->", w === 0 ? "ca" : "cb")
      ops.push({ gate: w === 0 ? "readA" : "readB" })
    } else {
      throw new Error("Unknown or incomplete statement in the two-wire exercise.")
    }
    take(";")
    if (ops.length > 11) throw new Error("Too many operations for this exercise.")
  }
  take("}", "genome", "{", "probe", "(")
  const wait = timed ? inNanoseconds(tokens[cursor++]) : null
  take(")", "@", "[", "0", ",", "1", "]", ";", "}", "}")
  if (cursor !== tokens.length) throw new Error("Trailing content after the organism.")
  return { ops, wait }
}

const H: Op = { gate: "helix", wire: 0 }
const CX: Op = { gate: "bond", wire: 0 }
const B: Op = { gate: "barrier" }
const end: Op[] = [B, { gate: "readA" }, { gate: "readB" }]
const targets: Record<Exercise, Op[]> = {
  bell_zz: [H, CX, B, B, ...end],
  idle_10ns: [H, CX, B, { gate: "wait" }, B, ...end],
  positive_xy: [
    H, CX, { gate: "twist", wire: 0, angle: Math.PI / 2 }, B, B,
    H, { gate: "twist", wire: 1, angle: -Math.PI / 2 }, { gate: "helix", wire: 1 }, ...end,
  ],
}

// Ideal unitary action on |00>. This is called only after terminal readout
// order has been checked. Durations are checked separately from probabilities.
function ideal(ops: Op[]) {
  const re = [1, 0, 0, 0]
  const im = [0, 0, 0, 0]
  for (const op of ops) {
    if (op.gate === "bond") {
      const mask = 1 << op.wire
      for (const v of [re, im]) [v[mask], v[3]] = [v[3], v[mask]]
    } else if (op.gate === "helix") {
      const mask = 1 << op.wire
      for (const k of [0, 3 ^ mask]) {
        for (const v of [re, im]) {
          const u = v[k], w = v[k | mask]
          v[k] = (u + w) * Math.SQRT1_2
          v[k | mask] = (u - w) * Math.SQRT1_2
        }
      }
    } else if (op.gate === "twist") {
      for (let i = 0; i < 4; i++) {
        const phase = (i & (1 << op.wire) ? 1 : -1) * op.angle / 2
        const c = Math.cos(phase), s = Math.sin(phase)
        const real = re[i]
        re[i] = c * real - s * im[i]
        im[i] = s * real + c * im[i]
      }
    }
  }
  return re.map((v, i) => v * v + im[i] * im[i])
}

export interface ExerciseResult {
  accepted: boolean
  reason: string
  probabilities?: number[]
  tv?: number
  wait?: string | null
}

export function checkExercise(id: Exercise, source: string): ExerciseResult {
  try {
    if (!EXERCISES.some(row => row.id === id)) throw new Error("Unknown exercise.")
    const { ops, wait } = parse(source)
    const target = targets[id]
    if (ops.length !== target.length) throw new Error(`Expected ${target.length} statements including barriers and readout.`)
    let reason = ""
    for (const [i, expected] of target.entries()) {
      const actual = ops[i]
      if (actual.gate !== expected.gate) throw new Error(`Statement ${i + 1} must be ${expected.gate}.`)
      if ("wire" in actual && "wire" in expected && actual.wire !== expected.wire) {
        reason ||= actual.gate === "bond" ? "The control must be a and the target must be b." : `Wrong wire at statement ${i + 1}.`
      }
      if (actual.gate === "twist" && expected.gate === "twist" && Math.abs(actual.angle - expected.angle) > 1e-12) {
        reason ||= `Expected a ${expected.angle > 0 ? "+90" : "−90"}° rotation at statement ${i + 1}.`
      }
    }
    if (wait !== (id === "idle_10ns" ? "10" : null)) {
      reason ||= id === "idle_10ns" ? "Both wires must wait exactly 10 ns." : "Remove the unused duration parameter."
    }
    const probabilities = ideal(ops)
    const tv = probabilities.reduce((sum, p, i) => sum + Math.abs(p - (i === 0 || i === 3 ? 0.5 : 0)), 0) / 2
    if (!(tv <= 1e-12)) reason ||= "The ideal distribution differs from the reference."
    return { accepted: !reason, reason: reason || "The ordered operations, parameters and ideal probabilities match.", probabilities, tv, wait }
  } catch (error) {
    return { accepted: false, reason: error instanceof Error ? error.message : "Invalid exercise input." }
  }
}

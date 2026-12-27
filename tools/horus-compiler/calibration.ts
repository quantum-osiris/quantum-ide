import type { CompileResult } from "../../lib/quantum/engine.ts"

type Clock = { nowMs?: number; maxAgeMs?: number }
type Circuit = Pick<CompileResult, "ok" | "numQubits" | "gates" | "schedule">
type Wire = { id: number; t1Us: number; t2Us: number; singleQubitNs: number; readoutNs: number }
type Link = { op: "cx" | "cz" | "rzz" | "swap"; from: number; to: number; durationNs: number; error: number }
type Crosstalk = { first: [number, number]; second: [number, number]; penalty: number }
type Pulse = {
  gate: "x" | "sx"; qubit: number; port: string; frame: string; frequencyHz: number; phaseRad: number
  dtPs: number; granularity: number; samples: [number, number][]
}
export type CalibrationSnapshot = {
  schema: "horus.calibration.v1"; target: string; measuredAt: string; evidence: "[FIXTURE]" | "[ASSERTED]"
  qubits: Wire[]; links: Link[]; crosstalk: Crosstalk[]; pulse?: Pulse
}

export const exampleCalibration: CalibrationSnapshot = {
  schema: "horus.calibration.v1", target: "synthetic-four", measuredAt: "2026-01-01T00:00:00Z", evidence: "[FIXTURE]",
  qubits: [0, 1, 2, 3].map(id => ({ id, t1Us: 120, t2Us: 90, singleQubitNs: 8, readoutNs: 540 })),
  links: [
    { op: "cx", from: 0, to: 1, durationNs: 240, error: 0.003 },
    { op: "cx", from: 2, to: 3, durationNs: 280, error: 0.004 },
  ],
  crosstalk: [{ first: [0, 1], second: [2, 3], penalty: 0.08 }],
  pulse: {
    gate: "x", qubit: 0, port: "d0", frame: "drive0", frequencyHz: 5_100_000_000, phaseRad: 0,
    dtPs: 1000, granularity: 4, samples: [[0, 0], [0.1, 0.01], [0.4, 0.02], [0.7, 0], [0.7, 0], [0.4, -0.02], [0.1, -0.01], [0, 0]],
  },
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}
function shape(value: unknown, keys: string): asserts value is Record<string, unknown> {
  const fields = keys.split(" ")
  check(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k)), "Unexpected calibration fields")
}
function positive(n: unknown, max: number): n is number {
  return typeof n === "number" && n > 0 && n <= max
}
const ticks = (n: unknown) => positive(n, 1_000_000_000) && Number.isInteger(n)
const probability = (n: unknown) => typeof n === "number" && n >= 0 && n < 1
const edge = (a: number, b: number) => Math.min(a, b) + ":" + Math.max(a, b)
const twoQ = new Set(["cx", "cz", "rzz", "swap"])
const oneQ = new Set(["h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx", "rx", "ry", "rz", "p", "measure"])
const reserved = new Set(("waveform port frame cal defcal OPENQASM include defcalgrammar def gate extern box let break continue if else " +
  "end return for while in switch case default input output const readonly mutable qreg qubit creg bool bit int uint float angle " +
  "complex array void duration stretch gphase inv pow ctrl negctrl durationof delay reset measure barrier im true false pragma " +
  "pi tau euler play capture newframe horus_wave x sx").split(" "))
const identifier = (name: unknown) => typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) && !reserved.has(name)

function validatePulse(p: unknown, wires: Map<number, Wire>) {
  shape(p, "gate qubit port frame frequencyHz phaseRad dtPs granularity samples")
  check((p.gate === "x" || p.gate === "sx") && typeof p.qubit === "number" && wires.has(p.qubit), "Unknown drive calibration")
  check(identifier(p.port) && identifier(p.frame) && p.port !== p.frame, "Invalid OpenPulse port or frame")
  check(positive(p.frequencyHz, 1e12) && Number.isFinite(p.phaseRad), "Invalid frame frequency or phase")
  check(Array.isArray(p.samples) && p.samples.length > 0 && p.samples.length <= 4096 &&
    typeof p.granularity === "number" && ticks(p.granularity) && p.samples.length % p.granularity === 0 &&
    typeof p.dtPs === "number" && ticks(p.dtPs) &&
    p.samples.length * p.dtPs === wires.get(p.qubit)!.singleQubitNs * 1000, "Drive samples do not match the target timing grid")
  let nonzero = false
  for (const iq of p.samples) {
    check(Array.isArray(iq) && iq.length === 2 && Number.isFinite(iq[0]) && Number.isFinite(iq[1])
      && Math.hypot(iq[0], iq[1]) <= 1, "Invalid normalized IQ sample")
    if (iq[0] || iq[1]) nonzero = true
  }
  check(nonzero, "Empty drive waveform")
}

function validate(snapshot: unknown, { nowMs = Date.now(), maxAgeMs = 3_600_000 }: Clock): asserts snapshot is CalibrationSnapshot {
  const pulse = !!snapshot && typeof snapshot === "object" && Object.hasOwn(snapshot, "pulse")
  shape(snapshot, "schema target measuredAt evidence qubits links crosstalk" + (pulse ? " pulse" : ""))
  check(snapshot.schema === "horus.calibration.v1" &&
    (snapshot.evidence === "[FIXTURE]" || snapshot.evidence === "[ASSERTED]") &&
    typeof snapshot.target === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(snapshot.target), "Invalid target or evidence")
  const stamp = snapshot.measuredAt
  check(typeof stamp === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(stamp) &&
    Number.isFinite(Date.parse(stamp)) && new Date(stamp).toISOString() === (stamp.includes(".") ? stamp : stamp.replace("Z", ".000Z")), "Invalid calibration timestamp")
  const age = nowMs - Date.parse(stamp)
  check(Number.isSafeInteger(nowMs) && ticks(maxAgeMs) && age >= 0 && age <= maxAgeMs, "Stale or future calibration")
  check(Array.isArray(snapshot.qubits) && snapshot.qubits.length >= 1 && snapshot.qubits.length <= 8, "Expected 1–8 physical qubits")
  const wires = new Map<number, Wire>()
  for (const q of snapshot.qubits) {
    shape(q, "id t1Us t2Us singleQubitNs readoutNs")
    check(typeof q.id === "number" && Number.isInteger(q.id) && q.id >= 0 && q.id <= 65535 && !wires.has(q.id) &&
      positive(q.t1Us, 1e12) && positive(q.t2Us, 2 * q.t1Us) && ticks(q.singleQubitNs) && ticks(q.readoutNs), "Invalid qubit timing or coherence")
    wires.set(q.id, q as Wire)
  }
  check(Array.isArray(snapshot.links) && snapshot.links.length <= 224, "Invalid link list")
  const gates = new Set<string>(), edges = new Set<string>()
  for (const link of snapshot.links) {
    shape(link, "op from to durationNs error")
    const { op, from, to } = link
    check(typeof op === "string" && twoQ.has(op) && typeof from === "number" && typeof to === "number" &&
      wires.has(from) && wires.has(to) && from !== to && ticks(link.durationNs) && probability(link.error), "Invalid native link")
    const key = op + ":" + from + ":" + to
    check(!gates.has(key), "Duplicate native link")
    gates.add(key)
    edges.add(edge(from, to))
  }
  check(Array.isArray(snapshot.crosstalk) && snapshot.crosstalk.length <= 210, "Invalid crosstalk list")
  const pairs = new Set<string>()
  for (const pair of snapshot.crosstalk) {
    shape(pair, "first second penalty")
    const { first, second } = pair
    check(Array.isArray(first) && Array.isArray(second) && first.length === 2 && second.length === 2 &&
      new Set([...first, ...second]).size === 4 && [...first, ...second].every(q => wires.has(q)) &&
      probability(pair.penalty), "Invalid crosstalk pair")
    const a = edge(first[0], first[1]), b = edge(second[0], second[1])
    const key = [a, b].sort().join("|")
    check(edges.has(a) && edges.has(b) && !pairs.has(key), "Unknown or duplicate crosstalk edges")
    pairs.add(key)
  }
  if (pulse) validatePulse(snapshot.pulse, wires)
}

type Step = { index: number; op: string; physical: number[]; startNs: number; durationNs: number }
type Candidate = {
  mapping: number[]; strategy: "asap" | "avoid-overlap"; schedule: Step[]; durationNs: number
  score: number; components: { twoQubit: number; coherence: number; crosstalk: number }
}

/** Exhaustive injection search over a calibrated subgraph. No invented links, routing SWAPs or hardware calls. */
export function placeWithCalibration(circuit: Circuit, snapshot: unknown, clock: Clock = {}) {
  validate(snapshot, clock)
  check(circuit?.ok === true && !circuit.schedule && Number.isInteger(circuit.numQubits) && circuit.numQubits >= 1 &&
    circuit.numQubits <= Math.min(6, snapshot.qubits.length) && Array.isArray(circuit.gates) &&
    circuit.gates.length > 0 && circuit.gates.length <= 96, "Expected a static circuit of 1–6 qubits and 1–96 gates")
  const measured = new Set<number>()
  for (const gate of circuit.gates) {
    const arity = twoQ.has(gate.op) ? 2 : oneQ.has(gate.op) ? 1 : 0
    check(arity && !gate.condition && Array.isArray(gate.qubits) && gate.qubits.length === arity &&
      new Set(gate.qubits).size === arity && gate.qubits.every(q => Number.isInteger(q) && q >= 0 &&
        q < circuit.numQubits && !measured.has(q)), "Unsupported gate, condition or wire reuse after measurement")
    if (gate.op === "measure") measured.add(gate.qubits[0])
  }
  const wires = new Map(snapshot.qubits.map(q => [q.id, q]))
  const links = new Map(snapshot.links.map(l => [l.op + ":" + l.from + ":" + l.to, l]))
  const penalties = new Map<string, Map<string, number>>()
  for (const { first, second, penalty } of snapshot.crosstalk) {
    const a = edge(...first), b = edge(...second)
    if (penalty === 0) continue
    for (const [x, y] of [[a, b], [b, a]]) {
      if (!penalties.has(x)) penalties.set(x, new Map())
      penalties.get(x)!.set(y, -Math.log1p(-penalty))
    }
  }
  const ids = [...wires.keys()].sort((a, b) => a - b)
  let mappings = 0
  function evaluate(mapping: number[], avoid: boolean): Candidate | undefined {
    const ready = mapping.map(() => 0)
    const measurement = new Map<number, number>()
    const schedule: Step[] = []
    const pulses: { edge: string; start: number; end: number }[] = []
    let twoQubit = 0, crosstalk = 0
    for (const [index, { op, qubits }] of circuit.gates.entries()) {
      const physical = qubits.map(q => mapping[q])
      const [a, b] = physical
      const wire = wires.get(a)!
      let startNs = Math.max(...qubits.map(q => ready[q]))
      let durationNs = wire.singleQubitNs
      if (op === "measure") {
        measurement.set(qubits[0], startNs)
        durationNs = wire.readoutNs
      } else if (physical.length === 2) {
        const link = links.get(op + ":" + a + ":" + b)
        if (!link) return
        twoQubit -= Math.log1p(-link.error)
        durationNs = link.durationNs
        const e = edge(a, b)
        const neighbors = penalties.get(e)
        if (neighbors) {
          for (const previous of pulses) {
            const weight = neighbors.get(previous.edge)
            if (!weight) continue
            if (avoid) startNs = Math.max(startNs, previous.end)
            else {
              const overlap = Math.min(startNs + durationNs, previous.end) - Math.max(startNs, previous.start)
              if (overlap > 0) crosstalk += weight * overlap / Math.min(durationNs, previous.end - previous.start)
            }
          }
          pulses.push({ edge: e, start: startNs, end: startNs + durationNs })
        }
      }
      schedule.push({ index, op, physical, startNs, durationNs })
      for (const q of qubits) ready[q] = startNs + durationNs
    }
    const durationNs = Math.max(...ready)
    // Average fidelity of independent amplitude and phase damping until readout.
    const coherence = mapping.reduce((sum, id, q) => {
      const { t1Us, t2Us } = wires.get(id)!
      const t = (measurement.get(q) ?? durationNs) / 1000
      return sum - Math.log((3 + 2 * Math.exp(-t / t2Us) + Math.exp(-t / t1Us)) / 6)
    }, 0)
    return { mapping: [...mapping], strategy: avoid ? "avoid-overlap" : "asap", schedule, durationNs,
      score: twoQubit + coherence + crosstalk, components: { twoQubit, coherence, crosstalk } }
  }
  function search(mapping: number[]): Candidate | undefined {
    if (mapping.length === circuit.numQubits) {
      const fast = evaluate(mapping, false)
      if (!fast) return
      mappings++
      if (!fast.components.crosstalk) return fast
      const quiet = evaluate(mapping, true)!
      return quiet.score < fast.score ? quiet : fast
    }
    let best: Candidate | undefined
    for (const id of ids) {
      if (mapping.includes(id)) continue
      const next = search([...mapping, id])
      if (next && (!best || next.score < best.score ||
        (next.score === best.score && next.durationNs < best.durationNs))) best = next
    }
    return best
  }
  const result = search([])
  check(result, "No direct native placement for this circuit")
  return { ...result, mappings, evidence: snapshot.evidence, target: snapshot.target, measuredAt: snapshot.measuredAt, hardware: false }
}

function real(n: number) {
  return Number.isInteger(n) && Math.abs(n) < 1e21 ? n + ".0" : String(n)
}

export function emitDefcal(snapshot: unknown, clock: Clock = {}): string {
  validate(snapshot, clock)
  const p = snapshot.pulse
  check(p, "No target drive calibration")
  const samples = p.samples.map(([i, q]) => "    " + real(i) + (q < 0 ? " - " : " + ") + real(Math.abs(q)) + "im")
  return [
    "OPENQASM 3.1;", 'include "stdgates.inc";', 'defcalgrammar "openpulse";',
    "// " + snapshot.evidence + " " + snapshot.target + " " + snapshot.measuredAt + " hardware=false",
    "// Port dt = " + p.dtPs + " ps, granularity = " + p.granularity + " samples",
    "cal {", "  port " + p.port + ";",
    "  frame " + p.frame + " = newframe(" + p.port + ", " + real(p.frequencyHz) + ", " + real(p.phaseRad) + ");", "}",
    "defcal " + p.gate + " $" + p.qubit + " {",
    "  waveform horus_wave = {", samples.join(",\n"), "  };", "  play(" + p.frame + ", horus_wave);", "}", "",
  ].join("\n")
}

/** Update only after validating a complete replacement. Recheck the clock on every operation. */
export class CalibrationStore {
  #current?: CalibrationSnapshot
  update(value: unknown, clock: Clock = {}) {
    validate(value, clock)
    const previous = this.#current
    check(!previous || (previous.target === value.target && previous.evidence === value.evidence &&
      Date.parse(previous.measuredAt) < Date.parse(value.measuredAt)), "Expected newer calibration for the same target and evidence tier")
    this.#current = structuredClone(value)
  }
  place(circuit: Circuit, clock: Clock = {}) { return placeWithCalibration(circuit, this.#current, clock) }
  defcal(clock: Clock = {}) { return emitDefcal(this.#current, clock) }
}

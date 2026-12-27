import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { compileSource } from "../lib/quantum/engine.ts"
import { CalibrationStore, emitDefcal, exampleCalibration, placeWithCalibration } from "../tools/horus-compiler/calibration.ts"

const snapshot = () => structuredClone(exampleCalibration)
const clock = { nowMs: Date.parse(exampleCalibration.measuredAt) }
const bell = compileSource(readFileSync(new URL("../tools/horus-compiler/bell.dna", import.meta.url), "utf8"))
const simultaneous = compileSource('OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[4] q;\ncx q[0],q[1];\ncx q[2],q[3];')
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, a + " differs from " + b)
const place = (snap, circuit = bell) => placeWithCalibration(circuit, snap, clock)

test("the shared DNA compiler binds to directed native links and independent measured lifetimes", () => {
  const s = snapshot()
  const result = place(s)
  assert.equal(result.evidence, "[FIXTURE]")
  assert.equal(result.hardware, false)
  assert.equal(result.mappings, 2)
  assert.deepEqual(result.mapping, [0, 1])
  assert.deepEqual(result.schedule.map(x => [x.op, x.startNs, x.durationNs]), [
    ["h", 0, 8], ["cx", 8, 240], ["measure", 248, 540], ["measure", 248, 540],
  ])
  assert.equal(result.durationNs, 788)
  close(result.components.twoQubit, -Math.log(1 - 0.003))
  close(result.components.coherence, -2 * Math.log((3 + 2 * Math.exp(-0.248 / 90) + Math.exp(-0.248 / 120)) / 6))
  close(result.score, result.components.coherence + result.components.twoQubit)
  s.links.reverse()
  s.qubits.reverse()
  assert.deepEqual(place(s), result)
  s.links[1] = { ...s.links[1], from: 1, to: 0 }
  assert.deepEqual(place(s).mapping, [1, 0])
  s.links[1].error = 0.2
  assert.deepEqual(place(s).mapping, [2, 3])
})

test("either T1 or T2 alone can change placement, and ties use physical ID order", () => {
  for (const field of ["t1Us", "t2Us"]) {
    const s = snapshot()
    s.links[1].durationNs = s.links[0].durationNs
    s.links[1].error = s.links[0].error
    assert.deepEqual(place(s).mapping, [0, 1])
    s.qubits[0][field] = 50
    assert.deepEqual(place(s).mapping, [2, 3])
  }
})

test("overlapping two-qubit pulses incur an explicit overlap penalty or serialize when safer", () => {
  const s = snapshot()
  const quiet = place(s, simultaneous)
  assert.equal(quiet.strategy, "avoid-overlap")
  assert.equal(quiet.durationNs, 520)
  assert.equal(quiet.components.crosstalk, 0)
  assert.equal(quiet.schedule[1].startNs, quiet.schedule[0].durationNs)
  s.crosstalk[0].penalty = 1e-6
  const fast = place(s, simultaneous)
  assert.equal(fast.strategy, "asap")
  assert.equal(fast.durationNs, 280)
  close(fast.components.crosstalk, -Math.log(1 - 1e-6))
  assert.ok(fast.score < quiet.score)
  s.links[1].durationNs = 240
  const offset = compileSource('OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[4] q;\nx q[0];\ncx q[0],q[1];\ncx q[2],q[3];')
  close(place(s, offset).components.crosstalk, -(232 / 240) * Math.log(1 - 1e-6))
  s.crosstalk = []
  assert.equal(place(s, offset).components.crosstalk, 0)
})

test("a fresh snapshot replaces placement and pulse together, and cannot be mutated after acceptance", () => {
  const store = new CalibrationStore()
  const s = snapshot()
  store.update(s, clock)
  s.links[0].error = 0.6
  s.pulse.frequencyHz = 4_000_000_000
  assert.deepEqual(store.place(bell, clock).mapping, [0, 1])
  assert.throws(() => store.update(s, clock), /newer/)
  const next = { nowMs: clock.nowMs + 10_000, maxAgeMs: 5000 }
  assert.throws(() => store.place(bell, next), /Stale/)
  assert.throws(() => store.defcal(next), /Stale/)
  s.measuredAt = new Date(next.nowMs).toISOString()
  assert.throws(() => store.update(s, clock), /future/)
  for (const bad of [{ target: "other" }, { evidence: "[ASSERTED]" }, { qubits: [] }]) {
    assert.throws(() => store.update({ ...s, ...bad }, next))
  }
  assert.match(store.defcal(clock), /5100000000\.0/)
  store.update(s, next)
  assert.deepEqual(store.place(bell, next).mapping, [2, 3])
  assert.match(store.defcal(next), /4000000000\.0/)
  assert.throws(() => store.update(snapshot(), { nowMs: next.nowMs }), /newer/)
})

test("reject stale, impossible, non-finite, unknown or ambiguous inputs rather than inferring topology", () => {
  for (const change of [
    s => { s.qubits[0].t1Us = 0 }, s => { s.qubits[0].t2Us = 241 }, s => { s.qubits[0].id = 1 },
    s => { s.qubits[1].readoutNs = Infinity }, s => { s.links[0].error = NaN }, s => { s.links[1].error = 1 },
    s => { s.links[0].from = 99 }, s => { s.links[0].durationNs = -1 }, s => { s.links.push(s.links[1]) },
    s => { s.crosstalk[0].penalty = -0.2 }, s => { s.crosstalk[0].first = [0, 2] },
    s => { s.crosstalk.push({ first: [3, 2], second: [1, 0], penalty: 0 }) },
    s => { s.measuredAt = "2026-02-31T12:00:00Z" }, s => { s.evidence = "[QPU]" }, s => { s.hardware = true },
  ]) {
    const s = snapshot()
    change(s)
    assert.throws(() => place(s))
  }
  assert.throws(() => placeWithCalibration(bell, snapshot(), { nowMs: clock.nowMs + 3_600_001 }), /Stale/)
  for (const invalid of [
    { ok: false }, { numQubits: 7 }, { gates: [] }, { gates: Array(97).fill(bell.gates[0]) },
    { gates: [{ op: "ccx", qubits: [0, 1, 2] }] }, { gates: [{ op: "cx", qubits: [0, 0] }] },
    { gates: [{ ...bell.gates[0], condition: {} }] }, { gates: [...bell.gates, bell.gates[0]] },
    { schedule: { events: [] } },
  ]) assert.throws(() => place(snapshot(), { ...bell, ...invalid }))
  assert.throws(() => place({ ...snapshot(), links: [], crosstalk: [] }), /No direct/)
})

test("OpenQASM 3.1 defcal records target identifiers and complex samples without invoking the gate", () => {
  const s = snapshot()
  const source = emitDefcal(s, clock)
  assert.match(source, /^OPENQASM 3\.1;\ninclude "stdgates.inc";\ndefcalgrammar "openpulse";/)
  assert.match(source, /\[FIXTURE\].*hardware=false/)
  assert.match(source, /port d0;\n  frame drive0 = newframe\(d0, 5100000000\.0, 0\.0\);/)
  assert.match(source, /defcal x \$0 \{/)
  assert.equal(source.match(/im\b/g).length, 8)
  assert.match(source, /0\.4 - 0\.02im/)
  assert.match(source, /play\(drive0, horus_wave\);/)
  assert.doesNotMatch(source, /^x \$0;/m)
  Object.assign(s.pulse, { gate: "sx", qubit: 1, port: "d1", frame: "drive1", phaseRad: -0.5 })
  const varied = emitDefcal(s, clock)
  assert.match(varied, /defcal sx \$1 \{/)
  assert.match(varied, /newframe\(d1, 5100000000\.0, -0\.5\)/)
})

test("fail closed on malformed pulse envelopes, timing grids, names and drive channels", () => {
  const s = snapshot()
  delete s.pulse
  assert.throws(() => emitDefcal(s, clock), /No target/)
  for (const change of [
    { gate: "cx" }, { qubit: 9 }, { dtPs: 500 }, { granularity: 3 }, { frequencyHz: -1 }, { phaseRad: NaN },
    { port: "d0; play(w, p)" }, { frame: "port" }, { port: "drive0" }, { samples: [] },
    { samples: Array(8).fill([1, 0.5]) }, { samples: Array(8).fill([0, 0]) }, { samples: Array(8).fill([0, NaN]) },
  ]) {
    const modified = snapshot()
    Object.assign(modified.pulse, change)
    assert.throws(() => emitDefcal(modified, clock))
  }
})

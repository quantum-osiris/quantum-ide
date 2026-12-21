import assert from "node:assert/strict"
import test from "node:test"
import { IDS, analyze } from "../lib/calibration/analysis.ts"

const ids = ["probe_q0", "probe_q1", "probe_q2", "probe_q3", "echo_null", "echo_pi"]
const expected = ["0001", "0010", "0100", "1000"]
const ideal = { nullDark: 0, piDark: 0.75, liftPP: 75, nullStay: 1, piMatch: 1 }

function panel() {
  return {
    probe_q0: { "0001": 1000 },
    probe_q1: { "0010": 1000 },
    probe_q2: { "0100": 1000 },
    probe_q3: { "1000": 1000 },
    echo_null: { "1111": 1000 },
    echo_pi: { "0000": 250, "0101": 250, "1010": 250, "1111": 250 },
  }
}

function permutations(values) {
  if (!values.length) return [[]]
  return values.flatMap(i => permutations(values.filter(j => j !== i)).map(rest => [i, ...rest]))
}

test("four independent probes recover all 24 raw permutations without changing any counts", () => {
  assert.deepEqual(IDS, ids)
  assert.ok(Object.isFrozen(IDS))
  const orders = permutations([0, 1, 2, 3])
  assert.equal(orders.length, 24)
  for (const order of orders) {
    const encode = word => order.map(i => word[i]).join("")
    const counts = panel()
    for (const id of ids) {
      counts[id] = Object.freeze(Object.fromEntries(Object.entries(counts[id]).map(([w, n]) => [encode(w), n])))
    }
    const result = analyze(Object.freeze(counts))
    assert.deepEqual(result.mapping, [0, 1, 2, 3].map(i => order.indexOf(i)))
    assert.deepEqual(result.probes, expected.map((word, i) => ({
      id: ids[i], expected: word, word: encode(word), hits: 1000, pass: true,
    })))
    assert.deepEqual(result.mapped, ideal)
    const preservesPairs = ["0101", "1010"].includes(encode("0101"))
    assert.deepEqual(result.raw, preservesPairs ? ideal : { ...ideal, piDark: 0.25, liftPP: 25, piMatch: 0.5 })
  }
})

test("threshold includes 900 hits and a worse mapped result stays visible", () => {
  const counts = panel()
  counts.probe_q0 = { "0010": 900, "0001": 100 }
  counts.probe_q1 = { "0001": 1000 }
  const result = analyze(counts)
  assert.deepEqual(result.mapping, [0, 1, 3, 2])
  assert.equal(result.probes[0].hits, 900)
  assert.deepEqual(result.raw, ideal)
  assert.deepEqual(result.mapped, { ...ideal, piDark: 0.25, liftPP: 25, piMatch: 0.5 })
})

test("weak, ambiguous and non-single-bit probes withhold a mapping even with ideal echoes", () => {
  for (const probe_q0 of [{ "0001": 899, "0000": 101 }, { "0001": 500, "0010": 500 }, { "0000": 1000 }, { "1010": 1000 }]) {
    const result = analyze({ ...panel(), probe_q0 })
    assert.equal(result.probes[0].pass, false)
    assert.equal(result.mapping, null)
    assert.equal(result.mapped, null)
    assert.deepEqual(result.raw, ideal)
  }
})

test("two passing probes pointing to the same raw position withhold a mapping", () => {
  const counts = panel()
  counts.probe_q0 = counts.probe_q1
  const result = analyze(counts)
  assert.ok(result.probes.every(probe => probe.pass))
  assert.equal(result.mapping, null)
  assert.equal(result.mapped, null)
})

test("off-diagonal words stay in the denominator and negative lifts retain their sign", () => {
  const counts = panel()
  counts.echo_null = { "1111": 15, "0000": 101, "0101": 65, "1010": 77, "0110": 742 }
  counts.echo_pi = { "0000": 20, "1111": 10, "0001": 970, "0010": 0 }
  const result = analyze(Object.assign(Object.create(null), counts))
  assert.deepEqual(result.raw, { nullDark: 0.243, piDark: 0.02, liftPP: -22.3, nullStay: 0.015, piMatch: 0.03 })
  assert.deepEqual(result.mapped, result.raw)
})

test("reject missing, extra or invalid circuits and non-data entries", () => {
  const missing = panel()
  delete missing.echo_pi
  for (const counts of [null, [], {}, missing, { ...missing, wrong: {} }, { ...panel(), extra: {} }, Object.create(panel())]) {
    assert.throws(() => analyze(counts))
  }
  const bad = panel()
  let called = false
  Object.defineProperty(bad, "probe_q0", { get() { called = true } })
  assert.throws(() => analyze(bad))
  assert.equal(called, false)
})

test("every histogram must contain exactly 1000 shots in valid four-bit bins", () => {
  const invalid = [
    null, [], {}, "0000", Object.create({ "0000": 1000 }),
    { "0000": 999 }, { "0000": 1001 }, { "0000": 1000, "1000": 1 },
    { "0000": "1000" }, { "0000": -1, "0010": 1001 }, { "0000": 0.5, "0001": 999.5 },
    { "0000": Infinity }, { "0000": NaN }, { "0000": true }, { "0000": Number.MAX_SAFE_INTEGER + 1 },
    { "0000": 1000, [Symbol("extra")]: 0 }, Object.defineProperty({ "0000": 1000 }, "0010", { value: 0 }),
    ...["000", "00000", "0x01", "0002", "0000\n", "__proto__", "toString"].map(w => ({ [w]: 1000 })),
  ]
  for (const id of ids) {
    for (const row of invalid) assert.throws(() => analyze({ ...panel(), [id]: row }))
  }
})

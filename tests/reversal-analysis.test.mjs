import assert from "node:assert/strict"
import test from "node:test"
import { IDS, analyze } from "../lib/reversal/analysis.ts"

const words = ["0001", "0010", "0100", "1000"]
const reverse = word => [...word].reverse().join("")
const ideal = { nullDark: 0, piDark: 0.75, liftPP: 75, nullStay: 1, piMatch: 1 }
const panel = (side, flipped) => Object.fromEntries(words.map((word, i) => [
  side + "_q" + i, { [flipped ? reverse(word) : word]: 1000 },
]))

function counts(before = false, after = false) {
  return {
    ...panel("pre", before),
    b1_pi: { "0000": 250, "0101": 250, "1010": 250, "1111": 250 },
    b1_null: { "1111": 1000 },
    b2_null: { "1111": 1000 },
    b2_pi: { "0000": 250, "0101": 250, "1010": 250, "1111": 250 },
    ...panel("post", after),
  }
}

test("frozen two-block order and all eight declared versus reversed contrasts", () => {
  assert.ok(Object.isFrozen(IDS))
  assert.deepEqual(IDS, Object.keys(counts()))
  for (const flipped of [false, true]) {
    const data = Object.assign(Object.create(null), counts(flipped, flipped))
    for (const row of Object.values(data)) Object.freeze(row)
    const r = analyze(Object.freeze(data))
    assert.equal(r.direction, flipped ? "reversed" : "declared")
    assert.deepEqual(r.tests, IDS.filter(id => id.includes("_q")).map((id, i) => ({
      id, declared: words[i % 4], reversed: reverse(words[i % 4]),
      declaredHits: flipped ? 0 : 1000, reversedHits: flipped ? 1000 : 0, gapPP: flipped ? 100 : -100,
    })))
    assert.deepEqual(r.pre, r.post)
    assert.equal(r.status, "agree")
    assert.deepEqual(r.mapping, flipped ? [3, 2, 1, 0] : [0, 1, 2, 3])
    assert.deepEqual(r.driftPP, [0, 0, 0, 0])
    assert.deepEqual(r.blocks, [ideal, ideal])
    assert.deepEqual(r.mean, { nullDark: 0, piDark: 0.75, liftPP: 75 })
    assert.equal(r.orderGapPP, 0)
  }
})

test("direction needs eight simultaneous gaps beyond 10.75 pp and cannot bypass 90% calibration", () => {
  assert.equal(Math.ceil(10000 * Math.sqrt(2 * Math.log(320) / 1000)) / 100, 10.75)
  for (const flipped of [true, false]) {
    for (const id of IDS.filter(id => id.includes("_q"))) {
      const declared = words[Number(id.at(-1))]
      const [favored, other] = flipped ? [reverse(declared), declared] : [declared, reverse(declared)]
      for (const gap of [0, 107, 108, 109]) {
        const data = counts(flipped, flipped)
        data[id] = { [favored]: 400 + gap, [other]: 400, "1111": 200 - gap }
        const r = analyze(data)
        assert.equal(r.direction, gap < 108 ? "inconclusive" : (flipped ? "reversed" : "declared"))
        assert.equal(r.mapping, null)
        assert.equal(r.status, "inconclusive")
        assert.deepEqual(r.blocks, [ideal, ideal])
      }
    }
  }
})

test("conflicting strong panels retain signed drift and withhold both direction and assignment", () => {
  const data = counts(true, false)
  data.post_q2 = { "0100": 901, "0010": 99 }
  const r = analyze(data)
  assert.equal(r.direction, "inconclusive")
  assert.equal(r.status, "disagree")
  assert.equal(r.mapping, null)
  assert.deepEqual(r.driftPP, [-100, -100, -90.1, -100])
})

test("unequal and negative changes keep the phase sign, full reversal and exact integer aggregation", () => {
  const data = counts()
  data.b1_null = { "0000": 403, "1111": 597 }
  data.b1_pi = { "0101": 97, "1010": 17, "1001": 886 }
  data.b2_null = { "0101": 50, "1111": 947, "0011": 3 }
  data.b2_pi = { "1010": 633, "0000": 101, "1111": 154, "0110": 112 }
  const expected = [
    { nullDark: 0.403, piDark: 0.114, liftPP: -28.9, nullStay: 0.597, piMatch: 0.114 },
    { nullDark: 0.05, piDark: 0.734, liftPP: 68.4, nullStay: 0.947, piMatch: 0.888 },
  ]
  const reversed = Object.fromEntries(Object.entries(data).reverse().map(([id, row]) => [
    id, Object.fromEntries(Object.entries(row).map(([word, n]) => [reverse(word), n])),
  ]))
  for (const h of [data, reversed]) {
    const r = analyze(h)
    assert.deepEqual(r.blocks, expected)
    assert.deepEqual(r.mean, { nullDark: 0.2265, piDark: 0.424, liftPP: 19.75 })
    assert.equal(r.orderGapPP, -97.3)
  }
})

test("reject malformed inventory, inherited or accessor entries and unequal shot counts on any job", () => {
  for (const bad of [null, [], {}, Object.create(counts()), { ...counts(), extra: {} }])
    assert.throws(() => analyze(bad))
  for (const id of IDS) {
    const data = counts()
    delete data[id]
    assert.throws(() => analyze(data))
    assert.throws(() => analyze({ ...data, [Symbol(id)]: {} }))
    for (const bad of [null, [], Object.create({ "0001": 1000 }), { "0001": 999 }, { "0001": 1001 },
      { "0001": "1000" }, { "0011": 0.5, "1111": 999.5 }, { "1111": 1001, "1000": -1 },
      { "00000": 1000 }, { "0001": 1000, [Symbol()]: 0 }])
      assert.throws(() => analyze({ ...data, [id]: bad }))
    let called = false
    const getter = { enumerable: true, get() { called = true } }
    assert.throws(() => analyze(Object.defineProperty(counts(), id, getter)))
    assert.throws(() => analyze({ ...data, [id]: Object.defineProperty({}, "1111", getter) }))
    assert.equal(called, false)
  }
})

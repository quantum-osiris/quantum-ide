import assert from "node:assert/strict"
import test from "node:test"
import { IDS, analyze } from "../lib/echo/analysis.ts"

const words = ["0001", "0010", "0100", "1000"]
const ideal = { nullDark: 0, piDark: 0.75, liftPP: 75, nullStay: 1, piMatch: 1 }
const identity = [0, 1, 2, 3]

function probes(side, order) {
  return Object.fromEntries(words.map((word, i) => [
    `${side}_q${i}`, { [order.map(k => word[k]).join("")]: 1000 },
  ]))
}

function counts(before = identity, after = identity) {
  return {
    ...probes("pre", before),
    echo_null: { "1111": 1000 },
    echo_pi: { "0000": 250, "0101": 250, "1010": 250, "1111": 250 },
    ...probes("post", after),
  }
}

function permutations(values) {
  if (values.length === 0) return [[]]
  return values.flatMap(i => permutations(values.filter(j => j !== i)).map(rest => [i, ...rest]))
}

test("the frozen ten settings keep the planned echo order and both four-probe panels", () => {
  assert.deepEqual(IDS, Object.keys(counts()))
  assert.ok(Object.isFrozen(IDS))
  const data = Object.assign(Object.create(null), counts())
  for (const h of Object.values(data)) Object.freeze(h)
  const result = analyze(Object.freeze(data))
  const probes = words.map((word, i) => ({ id: `probe_q${i}`, expected: word, word, hits: 1000, pass: true }))
  assert.deepEqual(result.pre, { probes, mapping: identity })
  assert.deepEqual(result.post, result.pre)
  assert.deepEqual(result.driftPP, [0, 0, 0, 0])
  assert.deepEqual(result.raw, ideal)
  assert.deepEqual(result.mapped, ideal)
})

test("only 24 of 576 independently passing panel combinations agree, irrespective of echo quality", () => {
  const orders = permutations(identity)
  assert.equal(orders.length, 24)
  const inverse = order => identity.map(i => order.indexOf(i))
  let accepted = 0
  for (const first of orders) {
    for (const last of orders) {
      const r = analyze(counts(first, last))
      assert.deepEqual(r.pre.mapping, inverse(first))
      assert.deepEqual(r.post.mapping, inverse(last))
      assert.deepEqual(r.raw, ideal)
      if (first === last) {
        accepted++
        assert.equal(r.status, "agree")
        assert.deepEqual(r.mapping, inverse(first))
        const preservesPairs = ["0101", "1010"].includes(r.mapping.map(i => "0101"[i]).join(""))
        assert.deepEqual(r.mapped, preservesPairs ? ideal : { ...ideal, piDark: 0.25, piMatch: 0.5, liftPP: 25 })
      } else {
        assert.equal(r.status, "disagree")
        assert.equal(r.mapping, null)
        assert.equal(r.mapped, null)
      }
    }
  }
  assert.equal(accepted, 24)
})

test("weak, duplicate and non-single-bit modes on either side withhold mapping without pooling", () => {
  for (const side of ["pre", "post"]) {
    for (const row of [
      { "0001": 899, "0000": 101 }, { "0100": 1000 }, { "1010": 1000 }, { "0001": 500, "0100": 500 },
    ]) {
      const r = analyze({ ...counts(), [side + "_q0"]: row })
      assert.equal(r[side].mapping, null)
      assert.equal(r.status, "inconclusive")
      assert.equal(r.mapping, null)
      assert.equal(r.mapped, null)
      assert.deepEqual(r.raw, ideal)
    }
  }
})

test("the threshold includes 900 hits and drift follows the original word when the mode switches", () => {
  const input = counts()
  input.pre_q0 = { "0001": 900, "0000": 100 }
  input.post_q1 = { "0010": 921, "1111": 79 }
  assert.equal(analyze(input).status, "agree")
  assert.deepEqual(analyze(input).driftPP, [10, -7.9, 0, 0])
  input.post_q2 = { "1000": 945, "0100": 55 }
  input.post_q3 = { "0100": 1000 }
  const r = analyze(input)
  assert.equal(r.status, "disagree")
  assert.deepEqual(r.driftPP, [10, -7.9, -94.5, -100])
})

test("null and pi are scored by id regardless of object order, with negative differences retained", () => {
  const input = counts()
  input.echo_null = { "1111": 100, "0000": 413, "0011": 487 }
  input.echo_pi = { "1010": 20, "0101": 40, "1111": 10, "0110": 930 }
  const result = analyze(Object.fromEntries(Object.entries(input).reverse()))
  assert.deepEqual(result.raw, { nullDark: 0.413, piDark: 0.06, liftPP: -35.3, nullStay: 0.1, piMatch: 0.07 })
})

test("validate all ten count maps, reject inherited keys and avoid invoking accessors", () => {
  for (const bad of [null, {}, [], Object.create(counts()), { ...counts(), extra: {} }])
    assert.throws(() => analyze(bad))
  for (const id of IDS) {
    const missing = counts()
    delete missing[id]
    assert.throws(() => analyze(missing))
    assert.throws(() => analyze({ ...missing, [Symbol(id)]: {} }))
    for (const row of [
      null, { "1111": 999 }, { "0000": 1001 }, { "1111": "1000" }, { "1111": 999.5, "0110": 0.5 },
      { "111": 1000 }, { "0000": -1, "1000": 1001 }, { "0000": 1000, [Symbol()]: 0 },
    ]) assert.throws(() => analyze({ ...missing, [id]: row }))
    let called = false
    const getter = { enumerable: true, get() { called = true } }
    assert.throws(() => analyze(Object.defineProperty(counts(), id, getter)))
    assert.throws(() => analyze({ ...missing, [id]: Object.defineProperty({}, "0001", getter) }))
    assert.equal(called, false)
  }
})

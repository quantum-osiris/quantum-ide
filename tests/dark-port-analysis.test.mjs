import assert from "node:assert/strict"
import test from "node:test"
import { IDS, analyze } from "../lib/dark-port/analysis.ts"

const ids = [
  "wire", "open",
  "scan_0", "scan_1", "scan_2", "scan_3", "scan_4", "scan_5",
  "x_coherent", "mix_0", "mix_1", "mix_2", "mix_3",
  "game_00", "game_01", "game_02", "game_10", "game_11", "game_12", "game_20", "game_21", "game_22",
]
const bitword = i => i.toString(2).padStart(4, "0")
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} ≠ ${expected}`)

// Exact endpoint and parity fixtures. Round each intermediate matched bin
// to a whole shot, then put the residual into the original port.
function panel(shots = 1000) {
  const counts = { wire: { "1011": shots }, open: { "0000": shots } }
  for (let k = 0; k <= 5; k++) {
    const m = Math.round(shots * Math.sin(k * Math.PI / 10) ** 2 / 4)
    counts["scan_" + k] = { "0000": m, "0101": m, "1010": m, "1111": shots - 3 * m }
  }
  counts.x_coherent = { ...counts.scan_5 }
  for (let mask = 0; mask < 4; mask++) {
    counts["mix_" + mask] = Object.fromEntries([0, 5, 10, 15].map(w => [bitword(w ^ mask), shots / 4]))
  }
  for (const id of ids.slice(-9)) counts[id] = { "0000": shots }
  counts.game_22 = { "0001": shots }
  return counts
}

test("the full ordered panel has the predicted transport, coherence and game scores", () => {
  assert.deepEqual(IDS, ids)
  assert.ok(Object.isFrozen(IDS))
  const counts = panel()
  const before = structuredClone(counts)
  const result = analyze(counts, 1000)
  assert.deepEqual(counts, before)
  assert.deepEqual(result.checks, { wire: true, open: true, endpoints: true })
  assert.equal(result.wire, 1)
  assert.equal(result.open, 1)
  assert.equal(result.scan.length, 6)
  result.scan.forEach(({ pair, split, stay, equal }, k) => {
    const ideal = 0.75 * Math.sin(k * Math.PI / 10) ** 2
    assert.ok(Math.abs(pair - ideal) <= 1.5 / 1000)
    assert.equal(split, 0)
    assert.equal(equal, 1)
    close(stay, 1 - pair)
  })
  assert.equal(result.xEqual, 1)
  assert.equal(result.mixedEqual, 0.25)
  assert.equal(result.fidelityLower, 1)
  assert.deepEqual(result.game, Array(9).fill(1))
  assert.equal(result.win, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
})

test("all 144 square outcomes agree with direct four-bit parity equations", () => {
  const masks = [5, 6, 7, 9, 10, 11, 13, 14, 15]
  const counts = panel()
  for (let w = 0; w < 16; w++) {
    for (const id of ids.slice(-9)) counts[id] = { [bitword(w)]: 1000 }
    const { game, win } = analyze(counts, 1000)
    const expected = masks.map((mask, i) => {
      const odd = bitword(w & mask).replaceAll("0", "").length % 2
      return Number(odd === (i === 8 ? 1 : 0))
    })
    assert.deepEqual(game, expected)
    if (w === 0) assert.equal(win, 8 / 9)
  }
})

test("one-sided simultaneous bounds use the shot weights and retain every loss", () => {
  for (const shots of [4, 1000, 32768]) {
    const counts = panel(shots)
    counts.x_coherent = { "1111": 3 * shots / 4, "0001": shots / 4 }
    counts.game_02 = { "0000": shots / 4, "0100": 3 * shots / 4 }
    const r = analyze(counts, shots)
    close(r.fidelityLower, 0.75)
    close(r.win, 8.25 / 9)
    close(r.fidelityLower95, Math.max(0, 0.75 - Math.sqrt(-Math.log(0.025) / shots)))
    close(r.winLower95, Math.max(0, 8.25 / 9 - Math.sqrt(-Math.log(0.025) / (2 * 9 * shots))))
  }
})

test("readout reversal and poor scan endpoints trigger flags without filtering bins", () => {
  const counts = panel()
  counts.wire = { "1101": 1000 }
  counts.open = { "0000": 899, "0001": 101 }
  counts.scan_0 = { "1111": 899, "0000": 1, "0011": 100 }
  counts.scan_5 = { "1001": 1000 }
  counts.x_coherent = { "0111": 1000 }
  const r = analyze(counts, 1000)
  assert.deepEqual(r.checks, { wire: false, open: false, endpoints: false })
  assert.deepEqual(r.scan[0], { pair: 0.001, split: 0.1, stay: 0.899, equal: 0.9 })
  assert.equal(r.fidelityLower, -1)
  assert.equal(r.fidelityLower95, 0)
  const biased = panel()
  biased.scan_5 = { "1111": 1000 }
  assert.equal(analyze(biased, 1000).checks.endpoints, false)
})

test("malformed panels, bit strings, totals and unsafe shot counts are rejected", () => {
  for (const n of [0, -1, 0.9, "1000", NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => analyze(panel(), n))
  }
  const incomplete = panel()
  delete incomplete.scan_3
  const wrong = { ...incomplete, extra: { "0000": 1000 } }
  for (const counts of [null, [], {}, incomplete, wrong, { ...panel(), extra: {} }, Object.create(panel())]) {
    assert.throws(() => analyze(counts, 1000))
  }
  const accessor = Object.defineProperty({}, "1011", { enumerable: true, get() { return 1000 } })
  for (const bad of [
    null, [], {}, accessor, { "0000": 999 }, { "0000": 1001 }, { "0000": "1000" },
    { "0000": -1, "1111": 1001 }, { "0111": 0.5, "0001": 999.5 }, { "0000": NaN },
    { "0b01": 1000 }, { "000": 1000 }, { "00000": 1000 }, { "00 00": 1000 }, { "0000\n": 1000 },
    { "0000": 1000, [Symbol("extra")]: 3 },
  ]) {
    assert.throws(() => analyze({ ...panel(), wire: bad }, 1000))
  }
})

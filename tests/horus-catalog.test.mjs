import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { replay, summarize } from "../scripts/horus-qpu-replay.mjs"

const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url)))
const catalog = read("lib/horus-qpu/catalog.json")
const spreading = { id: "op_t0", study: "spreading", width: 18 }
const torus = { id: "tor_fault_y", study: "torus", width: 19 }
const word = (number, width = 18) => number.toString(2).padStart(width, "0")

test("all published inputs, sanitized bins, means, intervals, differences and contrasts replay offline", () => {
  assert.deepEqual(replay(), {
    cases: 22,
    cpuShots: 720896,
    qpuShots: 22000,
    historicalCostUsd: 15.84,
    means: 180,
    differences: 90,
    contrasts: 12,
  })
})

test("hardware controls retain the registered bit order and all failed data checks", () => {
  const t0 = catalog.cases.find(row => row.id === "op_t0")
  assert.equal(t0.cpu.metrics.x4.sum, 32768)
  assert.equal(t0.qpu.metrics.x4.sum, 0)
  assert.equal(read("public" + t0.qpu.countsUrl).counts[word(1 << 4)], 618)
  for (const row of catalog.cases.filter(c => c.study === "torus")) {
    assert.equal(row.cpu.metrics.decoded_error.sum, 0)
    assert.equal(row.qpu.metrics.decoded_error.sum, 1000)
  }
})

test("echo identity has its own metric and inserted identity remains in the denominator", () => {
  const counts = {
    [word(0)]: 2,
    [word(1 << 13)]: 1, // X4
    [word(1)]: 1, // single Z, odd and outside
    [word(3)]: 1, // adjacent ZZ in the bilinear sector
    [word(5)]: 1, // nonadjacent Z endpoints missing the X interior
  }
  const metrics = summarize(spreading, 6, counts)
  assert.equal(metrics.identity.sum, 2)
  assert.equal(metrics.x4.sum, 1)
  assert.equal(metrics.weight_sites.sum, 6)
  assert.equal(metrics.outside_bilinear.estimate, 2 / 6)
  assert.equal(metrics.even_outside_bilinear.estimate, 1 / 6)
  assert.equal(metrics.odd_parity.estimate, 1 / 6)
  const echo = summarize({ ...spreading, id: "op_free_echo" }, 6, counts)
  assert.deepEqual(echo, { identity: metrics.identity })
})

test("the injected fault changes the expected data word while ancilla and q2 remain marginal", () => {
  const counts = { [word(4, 19)]: 1, [word((1 << 18) + 4, 19)]: 2, [word(5, 19)]: 3 }
  const metrics = summarize(torus, 6, counts)
  assert.equal(metrics.p0.sum, 4)
  assert.equal(metrics.q2_one.sum, 6)
  assert.equal(metrics.decoded_error.sum, 3)
  assert.equal(summarize({ ...torus, id: "tor_line_odd_y" }, 6, counts).decoded_error.sum, 6)
})

test("malformed bins and incorrect denominators are rejected before estimating", () => {
  for (const count of [-1, 0, true, 1.5, "2", Infinity, NaN, 1, 3]) {
    assert.throws(() => summarize(spreading, 2, { [word(0)]: count }))
  }
  for (const key of [word(0, 19), "1", "x".repeat(18)]) {
    assert.throws(() => summarize(spreading, 2, { [key]: 2 }))
  }
  assert.throws(() => summarize(spreading, 0, {}))
})

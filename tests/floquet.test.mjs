import test from "node:test"
import assert from "node:assert/strict"
import { floquetSweep, PATCH_WIDTHS, SITE_TOLERANCE } from "../lib/quantum/floquet.ts"

test("uncoupled spins follow the analytic X rotation on every site and cycle", () => {
  for (const width of PATCH_WIDTHS) {
    const sweep = floquetSweep(3, width)
    assert.equal(sweep.length, 30)
    for (const { cycle, full, patch } of sweep) {
      for (const value of [...full, ...patch]) assert.ok(Math.abs(value - Math.cos(Math.PI * cycle / 2)) < 1e-10)
    }
  }
})

test("full width is an identity comparison", () => {
  for (const r of floquetSweep(2, 12)) {
    assert.equal(r.worstError, 0)
    assert.equal(r.within, 12)
  }
})

test("independent tensor calculation for C, five sites, cycle 25", () => {
  const r = floquetSweep(2, 5)[24]
  assert.ok(Math.abs(r.meanError - 0.0005078870215594935) < 1e-10)
  assert.ok(Math.abs(r.worstError - 0.1912950087539041) < 1e-10)
  assert.equal(r.within, 0)
  assert.ok(r.delta[0] > 0 && r.delta[1] < 0 && r.delta[2] < 0)
})

test("a mean-only screen misses 22 site failures in the 450-case reduced grid", () => {
  const results = [0, 1, 2].flatMap(drive => PATCH_WIDTHS.filter(n => n !== 12).flatMap(n => floquetSweep(drive, n)))
  assert.equal(results.length, 450)
  assert.equal(results.filter(r => r.meanError <= SITE_TOLERANCE).length, 56)
  assert.equal(results.filter(r => r.within === 12).length, 34)
})

test("reject out-of-domain parameters before allocating a state", () => {
  for (const [drive, width] of [[-1, 5], [0.5, 3], [4, 5], [NaN, 5], [0, 32], [1, 8], [0, 1], [1, "3"]]) {
    assert.throws(() => floquetSweep(drive, width), RangeError)
  }
})

import test from "node:test"
import assert from "node:assert/strict"
import { EXERCISES, checkExercise, exerciseSource } from "../lib/quantum/acceptance.ts"

test("all three public exercise pairs discriminate the original and mutation", () => {
  assert.equal(EXERCISES.length, 3)
  for (const { id } of EXERCISES) {
    const good = checkExercise(id, exerciseSource(id))
    assert.equal(good.accepted, true)
    assert.ok(good.tv < 1e-12)
    assert.equal(checkExercise(id, exerciseSource(id, true)).accepted, false)
  }
})

test("a reversed bond and a reversed rotation give distinct ideal outputs", () => {
  for (const [task, expected] of [["bell_zz", 0.5], ["positive_xy", 1]]) {
    const result = checkExercise(task, exerciseSource(task, true))
    assert.ok(Math.abs(result.tv - expected) < 1e-12)
  }
})

test("identical probabilities do not override exact timing or unit checks", () => {
  const run = t => checkExercise("idle_10ns", exerciseSource("idle_10ns").replace("10ns", t))
  for (const t of ["10ns", "0.01us", "0.00001ms", "0.0000000100s"]) assert.equal(run(t).accepted, true)
  for (const t of ["20ns", "10.00000000000000001ns", "9.99999999999999999ns", "10", "-10ns", "10dt", "1e1ns"]) {
    assert.equal(run(t).accepted, false)
  }
  assert.deepEqual(run("10ns").probabilities, run("20ns").probabilities)
})

test("strict parsing rejects unsupported syntax, wrong destinations and additional instructions", () => {
  const s = exerciseSource("bell_zz")
  for (const text of [
    s.replace("0.5", "0.4"), s.replace("ca;", "cb;"), s.replace("bond a, b", "bond a, a"),
    s.replace("helix", "unknown"), s.replace("barrier a, b;", ""), s.replace("[0, 1]", "[1, 0]"),
    s + " extra", s + " ".repeat(4097), s + "\u200b", s + "\0", s + s, "",
  ]) assert.equal(checkExercise("bell_zz", text).accepted, false)
  assert.equal(checkExercise("unlisted", s).accepted, false)
})

import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  addSessionRun, compareRuns, dryRunFacts, hardwareFacts, MAX_SESSION_RUNS, reproducedRun, RESULT_KIND_TEXT, simulatorFacts, simulatorRun,
} from "../lib/workbench/result-provenance.ts"
import { simulateSource } from "../lib/quantum/engine.ts"
import { ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import { EXECUTOR_UI_THREAD, EXECUTOR_WORKER } from "../lib/quantum/sim-protocol.ts"
import { NOISE_OPTIONS } from "../lib/quantum/assist-noise.ts"

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8")
const BELL = "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;"
const simulate = (source, { shots = 1024, seed = 42, noise = "ideal" } = {}) => {
  const result = simulateSource(source, { shots, seed, noise: NOISE_OPTIONS[noise].config })
  assert.equal(result.ok, true)
  return simulatorRun({ filename: "bell.qasm", result, executor: EXECUTOR_WORKER, noise, receiptSha256: "r".repeat(64) })
}
const states = (facts) => Object.fromEntries(facts.map((f) => [f.key, f.state]))

test("every kind lists its conditions, and a fact that was not recorded is flagged rather than dropped", () => {
  const ideal = simulatorFacts({ executor: EXECUTOR_WORKER, engine: "dna-lang-ts-statevector/1.0", shots: 1024, seed: 42, noise: "ideal" })
  assert.deepEqual(ideal.map((f) => f.key), ["backend", "engine", "shots", "seed", "noise", "calibration"])
  assert.equal(states(ideal).calibration, "not_applicable")
  assert.equal(ideal[2].value, "1,024")
  // A noise preset is not a device calibration.
  for (const noise of ["heron", "qccd"]) {
    const facts = simulatorFacts({ executor: EXECUTOR_UI_THREAD, engine: null, shots: 256, seed: 0, noise })
    assert.equal(states(facts).calibration, "missing")
    assert.match(facts.at(-1).note, /not a device calibration/)
    assert.equal(states(facts).engine, "missing")
    assert.equal(facts.find((f) => f.key === "seed").value, "0")
  }
  const dry = dryRunFacts({ target: "ibm_fez", shots: 4096 })
  assert.equal(states(dry).calibration, "missing")
  assert.match(dry[0].note, /Nothing was sent/)
  assert.equal(states(dryRunFacts({ target: null, shots: 1 })).backend, "missing")

  assert.deepEqual(states(hardwareFacts({})), {
    backend: "missing", shots: "missing", seed: "not_applicable", noise: "not_applicable", calibration: "missing", job: "missing",
  })
  assert.equal(states(hardwareFacts({ backend: "ibm_fez", shots: 4096, jobId: "j1", calibration: "2026-12-01" })).job, "known")
  assert.match(RESULT_KIND_TEXT.dry_run.meaning, /not executed/)
})

test("an identical rerun reproduces the result digest, and any changed setting does not", async () => {
  let runs = addSessionRun([], simulate(ADAPTIVE_QEC_SOURCE, { noise: "heron" }))
  await new Promise((resolve) => setTimeout(resolve, 5))
  runs = addSessionRun(runs, simulate(ADAPTIVE_QEC_SOURCE, { noise: "heron" }))
  assert.notEqual(runs[0].at, runs[1].at)
  assert.equal(reproducedRun(runs, runs[0])?.number, 1)
  assert.equal(reproducedRun(runs, runs[1]), null)
  for (const change of [{ noise: "heron", seed: 43 }, { noise: "heron", shots: 256 }, { noise: "qccd" }]) {
    runs = addSessionRun(runs, simulate(ADAPTIVE_QEC_SOURCE, change))
    assert.equal(reproducedRun(runs, runs[0]), null, JSON.stringify(change))
  }
})

test("history is bounded, and a run keeps its number after older runs drop off", () => {
  const run = simulate(BELL)
  let runs = []
  for (let i = 0; i < MAX_SESSION_RUNS + 5; i++) runs = addSessionRun(runs, run)
  assert.equal(runs.length, MAX_SESSION_RUNS)
  assert.equal(runs[0].number, MAX_SESSION_RUNS + 5)
  assert.equal(runs.at(-1).number, 6)
})

test("comparison reports the settings that differ and the sampled distance", () => {
  const a = { ...simulate(BELL), number: 1 }
  const same = compareRuns(a, { ...a, number: 2 })
  assert.deepEqual([same.distance, same.differences, same.cautions], [0, [], []])

  const noisy = compareRuns(a, { ...simulate(BELL, { noise: "heron", seed: 7 }), number: 2 })
  assert.deepEqual(noisy.differences.map((d) => d.label), ["Seed", "Noise", "Calibration"])
  assert.ok(noisy.distance > 0 && noisy.distance < 1)
  assert.deepEqual(noisy.cautions, [])

  const disjoint = compareRuns({ ...a, shots: 10, counts: { "00": 10 } }, { ...a, shots: 20, counts: { 11: 20 } })
  assert.equal(disjoint.distance, 1)
  assert.equal(compareRuns(a, { ...a, counts: { 101: a.shots } }).distance, null)
})

test("a simulator run is never presented as evidence for a hardware or dry run", () => {
  const sim = { ...simulate(BELL), number: 1 }
  const hardware = { ...sim, number: 2, kind: "hardware", facts: hardwareFacts({ backend: "ibm_fez" }) }
  const mixed = compareRuns(sim, hardware)
  assert.deepEqual(mixed.differences[0], { label: "Kind", a: "SIMULATOR", b: "HARDWARE" })
  assert.match(mixed.cautions[0], /does not confirm or replace a hardware result/)
  // The same digest does not make a hardware run a reproduction.
  assert.equal(reproducedRun([hardware, sim], hardware), null)
  const dry = compareRuns(sim, { ...sim, kind: "dry_run", counts: null, facts: dryRunFacts({ target: "ibm_fez", shots: 1024 }) })
  assert.equal(dry.distance, null)
  assert.match(dry.cautions.at(-1), /samples nothing/)
})

test("the three kinds differ by border pattern and hue, and no other evidence badge borrows the hardware style", () => {
  const css = read("components/workbench/result-kind.css")
  assert.match(css, /\.result-kind \{\s*--kind:var\(--primary\);[\s\S]*?border:1\.5px dashed/)
  assert.match(css, /data-kind=dry_run\] \{--kind:var\(--chart-4\);border-style:dotted\}/)
  assert.match(css, /data-kind=hardware\] \{--kind:var\(--chart-5\);border-style:solid;background:var\(--kind\)/)
  assert.doesNotMatch(read("components/workbench/evidence-badge.tsx"), /emerald|chart-5/)
  const verify = read("app/verify/page.tsx")
  assert.match(verify, /<ResultKindBadge kind=\{tag === "HARDWARE" \? "hardware" : "simulator"\}/)
})

test("each kind's text and border meet WCAG AA contrast in both themes", () => {
  const css = read("app/globals.css")
  const light = css.slice(css.indexOf(":root {"), css.indexOf(".dark {"))
  const dark = css.slice(css.indexOf(".dark {"), css.indexOf("@theme {"))
  const token = (block, name) => block.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))[1]
  const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }
  for (const [name, block] of [["light", light], ["dark", dark]]) {
    for (const ink of ["primary", "chart-4", "accent", "muted-foreground"]) {
      assert.ok(contrast(token(block, ink), token(block, "card")) >= 4.5, `${name} ${ink} on card`)
    }
    assert.ok(contrast(token(block, "primary-foreground"), token(block, "chart-5")) >= 4.5, `${name} hardware fill`)
  }
})

test("the workbench ties the result line to the selected target and keeps full digests reachable", () => {
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /kind=\{simulating \? "simulator" : "dry_run"\}/)
  assert.match(wb, /"STAGING ONLY"/)
  assert.match(wb, /"Nothing executed"/)
  assert.match(wb, /outputSha256=\{simulating && !isResultStale/)
  const hash = read("components/workbench/hash-value.tsx")
  assert.match(hash, /aria-label=\{`Copy \$\{label\} SHA-256 \$\{value\}`\}/)
  assert.match(hash, /writeText\(value\)/)
  const shell = read("components/workbench/workbench-shell.css")
  assert.doesNotMatch(shell, /\.wb-tier button:is\(:hover,\[aria-pressed=true\]\)/)
  // Ctrl+Enter must never reach the hardware staging button.
  const shortcut = wb.slice(wb.indexOf('e.key === "Enter" && !e.isComposing'), wb.indexOf('e.key.toLowerCase() === "b"'))
  assert.match(shortcut, /run-in-browser-btn/)
  assert.doesNotMatch(shortcut, /stage-hardware/)
})

// Independent, offline replay of the frozen v2 publication. No SDK or network.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const manifestSha256 = "7a039ef92288914a0390b9d33d2d4e449e85458ec826e3c1feb01770ffa27a9c"
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")
const asset = url => readFileSync(join(root, "public", url))

// The 153 distinct products of two Majoranas. With x above z in the packed
// word, a Majorana has an X prefix and a Z or Y endpoint. Ignore phase.
const majoranas = Array.from({ length: 18 }, (_, i) => {
  const site = i >> 1
  const xPrefix = (1 << (site + i % 2)) - 1
  return (xPrefix << 9) | (1 << site)
})
const bilinears = new Set(majoranas.flatMap((a, i) => majoranas.slice(0, i).map(b => a ^ b)))
assert.equal(bilinears.size, 153)
const weight = x => x.toString(2).replaceAll("0", "").length

function score(id, study, word) {
  if (study === "torus") {
    return {
      decoded_error: (word & 0x3ffff) !== (id === "tor_fault_y" ? 4 : 0),
      p0: (word >> 18) === 0,
      q2_one: Boolean(word & 4),
    }
  }
  const identity = word === 0
  if (id.endsWith("_echo")) return { identity }
  const z = word & 511
  const sites = (word >> 9) | z
  const odd = weight(z) % 2
  const outside = !identity && !bilinears.has(word)
  return {
    identity,
    weight_sites: weight(sites),
    odd_parity: odd,
    outside_bilinear: outside,
    even_outside_bilinear: outside && !odd,
    either_edge: Boolean(sites & 257),
    ...(id === "op_t0" && { x4: word === (1 << 13) }),
  }
}

export function summarize({ id, study, width }, shots, counts) {
  assert.ok(study === "torus" || study === "spreading")
  assert.equal(width, study === "torus" ? 19 : 18)
  assert.ok(Number.isSafeInteger(shots) && shots > 0)
  let seen = 0
  const sums = {}
  for (const [word, count] of Object.entries(counts)) {
    assert.ok(/^[01]+$/.test(word) && word.length === width, id + " invalid bitstring")
    assert.ok(Number.isSafeInteger(count) && count > 0, id + " invalid multiplicity")
    seen += count
    for (const [name, value] of Object.entries(score(id, study, Number.parseInt(word, 2)))) {
      sums[name] = (sums[name] ?? 0) + count * value
    }
  }
  assert.equal(seen, shots, id + " missing or excess shots")
  return Object.fromEntries(Object.entries(sums).map(([name, sum]) => {
    const max = name === "weight_sites" ? 9 : 1
    const estimate = sum / shots
    // Two-sided Hoeffding bound, 180 observed means in the fixed family.
    const radius = max * Math.sqrt(Math.log(2 * 180 / 0.05) / (2 * shots))
    const interval = [Math.max(0, estimate - radius), Math.min(max, estimate + radius)]
    return [name, { sum, estimate, interval }]
  }))
}

function subtract(a, b) {
  return {
    estimate: a.estimate - b.estimate,
    interval: [a.interval[0] - b.interval[1], a.interval[1] - b.interval[0]],
  }
}

// Audit only this archive's gate subset and exact terminal wire mapping. The
// instruction fingerprint is the captured input, not a hardware transpilation.
function verifyProgram(row) {
  const { id, width, gates } = row
  const dna = asset(row.sourceUrl).toString("utf8").trimEnd().split("\n")
  const qasm = asset(row.qasmUrl).toString("utf8").trimEnd().split("\n")
  const wires = Array.from({ length: width }, (_, i) => i)
  const source = ["lang dna 0.5;", `organism ${id} {`, `  gene experiment() on ${wires.map(i => "q" + i).join(", ")} {`]
  const alias = { h: "helix", rx: "splice", rz: "twist", x: "x", cx: "bond" }
  const instructions = []
  const depths = wires.map(() => 0)
  assert.deepEqual(qasm.slice(0, 4), ["OPENQASM 3.0;", 'include "stdgates.inc";', `qubit[${width}] q;`, `bit[${width}] c;`])
  for (const line of qasm.slice(4, 4 + gates)) {
    const [, gate, angle, a, b] = line.match(/^(rx|rz|cx|x|h)(?:\((-?\d+\.\d+)\))? q\[(\d+)\](?:, q\[(\d+)\])?;$/) ?? []
    assert.ok(gate, id + " invalid gate " + line)
    assert.equal(Boolean(angle), gate === "rx" || gate === "rz")
    assert.equal(Boolean(b), gate === "cx")
    const operands = b === undefined ? [Number(a)] : [Number(a), Number(b)]
    assert.ok(operands.every(q => q < width) && a !== b)
    const depth = 1 + Math.max(...operands.map(q => depths[q]))
    for (const q of operands) depths[q] = depth
    const parameter = angle ? "(" + angle + ")" : ""
    source.push(`    ${alias[gate]}${parameter} ${operands.map(q => "q" + q).join(", ")};`)
    instructions.push([gate, operands, [], angle ? [Number(angle)] : []])
  }
  assert.equal(1 + Math.max(...depths), row.depth, id) // terminal readout layer
  assert.equal(instructions.filter(([gate]) => gate === "cx").length, row.twoQubit, id)
  assert.deepEqual(qasm.slice(4 + gates), wires.map(i => `c[${i}] = measure q[${i}];`))
  source.push("  }", "  gene readout() on q { cleave q -> c; }", "  genome {", `    experiment() @ [${wires.join(", ")}];`)
  for (const i of wires) {
    instructions.push(["measure", [i], [i], []])
    source.push(`    readout() @ [${i}];`)
  }
  source.push("  }", "}")
  assert.deepEqual(dna, source, id + " DNA to QASM")
  assert.equal(sha256(JSON.stringify(instructions)), row.instructionSha256, id + " provider input")
}

export function replay() {
  const document = asset("/horus-qpu/manifest.json")
  assert.equal(sha256(document), manifestSha256, "manifest changed")
  const manifest = JSON.parse(document)
  const catalogBytes = readFileSync(join(root, "lib/horus-qpu/catalog.json"))
  assert.equal(sha256(catalogBytes), manifest.catalogSha256, "catalog changed")
  const catalog = JSON.parse(catalogBytes)
  assert.equal(catalog.planSha256, manifest.planSha256)
  assert.deepEqual(catalog.studies, manifest.studies)
  const directory = join(root, "public/horus-qpu")
  const publicFiles = readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => "/horus-qpu/" + relative(directory, join(entry.parentPath, entry.name)).split(sep).join("/"))
  assert.deepEqual(publicFiles.sort(), [...Object.keys(manifest.files), catalog.manifestUrl].sort())
  for (const [url, digest] of Object.entries(manifest.files)) assert.equal(sha256(asset(url)), digest, url)

  const report = JSON.parse(asset(catalog.comparisonUrl))
  assert.deepEqual(catalog.metricDefinitions, report.metric_definitions)
  const results = new Map()
  const totals = { cases: 0, cpuShots: 0, qpuShots: 0, historicalCostUsd: 0 }
  let means = 0
  let cents = 0
  for (const [index, row] of catalog.cases.entries()) {
    const { id, study, width } = row
    assert.ok(!results.has(id))
    assert.equal(row.order, index)
    assert.equal(row.sourceSha256, manifest.files[row.sourceUrl])
    assert.equal(row.qasmSha256, manifest.files[row.qasmUrl])
    verifyProgram(row)
    const pair = report.studies[study].cases[id]
    assert.equal(pair.qasm_sha256, row.qasmSha256)
    const measured = {}
    for (const [arm, key, device, shots] of [["cpu", "baseline", "cpu", 32768], ["qpu", "hardware", "quantum", 1000]]) {
      const entry = row[arm]
      assert.equal(entry.countsSha256, manifest.files[entry.countsUrl])
      assert.equal(entry.device, device)
      assert.equal(entry.shots, shots)
      assert.equal(entry.historicalCostUsd, arm === "cpu" ? 0 : 0.72)
      assert.ok(Number.isFinite(Date.parse(entry.created)))
      const { counts, ...meta } = JSON.parse(asset(entry.countsUrl))
      assert.deepEqual(meta, { case: id, device, shots, width })
      measured[arm] = summarize(row, shots, counts)
      assert.deepEqual(measured[arm], entry.metrics, id + " " + arm)
      const { file_sha256, ...stat } = pair[key]
      assert.match(file_sha256, /^[a-f0-9]{64}$/)
      assert.deepEqual(stat, { device, shots, metrics: measured[arm] })
      means += Object.keys(measured[arm]).length
      totals[arm + "Shots"] += shots
      cents += Math.round(entry.historicalCostUsd * 100)
    }
    const delta = Object.fromEntries(Object.keys(measured.cpu).map(name =>
      [name, subtract(measured.qpu[name], measured.cpu[name])]))
    assert.deepEqual(delta, row.delta)
    assert.deepEqual(delta, pair.hardware_minus_baseline)
    results.set(id, measured)
    totals.cases++
  }
  totals.historicalCostUsd = cents / 100
  assert.deepEqual(totals, catalog.totals)
  assert.equal(means, report.uncertainty.family_size)
  const contrasts = []
  for (const [study, panel] of Object.entries(report.studies)) {
    assert.equal(Object.keys(panel.cases).length, 11)
    for (const row of panel.contrasts) {
      const { positive, negative, metric } = row
      assert.ok(panel.cases[positive] && panel.cases[negative])
      const contrast = arm => subtract(results.get(positive)[arm][metric], results.get(negative)[arm][metric])
      const cpu = contrast("cpu")
      const qpu = contrast("qpu")
      const delta = subtract(qpu, cpu)
      assert.deepEqual(cpu, row.baseline)
      assert.deepEqual(qpu, row.hardware)
      assert.deepEqual(delta, row.hardware_minus_baseline)
      contrasts.push({ study, positive, negative, metric, cpu, qpu, delta })
    }
  }
  assert.deepEqual(contrasts, catalog.contrasts)
  return { ...totals, means, differences: means / 2, contrasts: contrasts.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("Verified offline against published v2 data", replay())
}

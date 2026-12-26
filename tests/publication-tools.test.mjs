import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash, verify } from "node:crypto"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import { ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import { compareBenchmarks } from "../lib/quantum/benchmark-comparator.ts"
import { circuitQuantikz, circuitSvg } from "../lib/quantum/publication-diagram.ts"
import { buildReplicationCapsule, verifyReplicationCapsule } from "../lib/quantum/replication-capsule.ts"
import { packCapsule, unpackCapsule } from "../lib/quantum/capsule-zip.ts"
import { jcsCanonicalize } from "../lib/osiris/jcs.ts"

function source(gates, n = 2) {
  return `OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[${n}] q;\nbit[${n}] c;\n${gates}\n`
}
const options = { shots:128, seed:42, mode:"auto", timestamp:"2026-01-01T00:00:00Z" }
const sha = s => createHash("sha256").update(s).digest("hex")
const sample = code => simulateSource(code, options)
const capsule = code => buildReplicationCapsule(code, sample(code), 'École "Q"')
const ff = source("h q[0];\nc[0] = measure q[0];\nif (c[0] == 1) x q[1];\nreset q[0];\nc[1] = measure q[1];")

test("publication diagrams show actual measurement slots, controls, conditions and resets without interpolating comments", () => {
  const c = compileSource(ff + "// <script> \\input{/tmp/evil}\n")
  const svg = circuitSvg(c), tex = circuitQuantikz(c)
  assert.match(svg, /if c0=1/)
  assert.match(svg, /M → c1/)
  assert.match(tex, /\\begin{quantikz}/)
  assert.ok(tex.includes("\\meter{c_{1}}"))
  assert.ok(tex.includes("\\ket{0}"))
  assert.match(tex, /if c0=1/)
  assert.doesNotMatch(svg + tex, /script>|evil/)
  assert.match(circuitQuantikz(compileSource(source("ccx q[2],q[1],q[0];",3))), /\\ctrl{-2}/)
  assert.throws(() => circuitSvg(compileSource("invalid")), /compiler/)
})

test("DNA export preserves exact source, shot counts, optimization and citation, with an independently verifiable signature and Merkle root", async () => {
  const cap = await capsule(ADAPTIVE_QEC_SOURCE)
  const files = unpackCapsule(cap.archive)
  const raw = files["receipt.json"]
  assert.equal(files["source.dna"],ADAPTIVE_QEC_SOURCE)
  assert.equal(files["lowered.qasm"],compileSource(ADAPTIVE_QEC_SOURCE).openqasm3)
  assert.ok(compileSource(files["optimized.qasm"]).metrics.depth < compileSource(ADAPTIVE_QEC_SOURCE).metrics.depth)
  assert.equal(JSON.parse(files["zenodo.json"]).metadata.creators[0].name,'École "Q"')
  assert.match(files["CITATION.cff"],/École/)
  assert.equal(files["shots.csv"],"bitstring,count\n11000,128\n")
  assert.equal(jcsCanonicalize(cap.receipt),raw)
  assert.equal(sha(raw),cap.digest)
  assert.equal(cap.receipt.hardware,false)
  const spki = Buffer.from("302a300506032b6570032100"+cap.receipt.publicKey,"hex")
  assert.ok(verify(null,Buffer.from(raw),{key:spki, type:"spki",format:"der"}, Buffer.from(files["signature.hex"],"hex")))
  let level = cap.receipt.entries.map(e => {
    assert.equal(sha(files[e.name]),e.sha256)
    assert.equal(Buffer.byteLength(files[e.name]),e.bytes)
    return sha(jcsCanonicalize(["qal.file.v1",e]))
  })
  while (level.length > 1) level = level.filter((_,i) => i % 2 === 0)
    .map((l,i) => sha(jcsCanonicalize(["qal.node.v1", l, level[2*i+1] ?? l])))
  assert.equal(level[0],cap.receipt.merkleRoot)
  assert.equal((await verifyReplicationCapsule(cap.archive,cap.digest)).signer,"LOCAL_EPHEMERAL")
})

test("OpenQASM retains the sampled dynamic program, and a large Clifford export keeps its true simulator label", async () => {
  const files = unpackCapsule((await capsule(ff)).archive)
  assert.equal(files["source.qasm"],ff)
  assert.equal(files["optimized.qasm"],files["lowered.qasm"])
  assert.equal(JSON.parse(files["receipt.json"]).optimization.verification, "ORIGINAL_RETAINED")
  const large = await capsule(source("h q[0];\ncx q[0],q[199];\nc = measure q;",200))
  assert.equal(large.receipt.engine, "STABILIZER_TABLEAU")
  assert.equal((await verifyReplicationCapsule(large.archive)).hardware,false)
})

test("mutated ZIP, content, signature, pinned digest, stale result and fabricated counts fail closed",async () => {
  const cap = await capsule(ff)
  const files = unpackCapsule(cap.archive)
  await assert.rejects(verifyReplicationCapsule(packCapsule({...files,"shots.csv":"fake"})), /Merkle/)
  await assert.rejects(verifyReplicationCapsule(packCapsule({...files,"signature.hex":"00".repeat(64)})), /Ed25519/)
  await assert.rejects(verifyReplicationCapsule(cap.archive,"0".repeat(64)), /fingerprint/)
  await assert.rejects(verifyReplicationCapsule(cap.archive.slice(0,-1)), /ZIP/)
  await assert.rejects(buildReplicationCapsule(ff+" ",sample(ff),"QAL"), /Source changed/)
  await assert.rejects(buildReplicationCapsule(ff,{...sample(ff), counts:{"10":128}},"QAL"), /do not match/)
  assert.throws(() => packCapsule({"../bad":"1"}))
})

test("benchmark card uses distribution overlap, TVD, deltas, measured parity and ideal unitary verdicts",() => {
  const a = sample(source("z q[0];\nc = measure q;"))
  const b = sample(source("x q[0];\ncx q[0],q[1];\nc = measure q;"))
  const same = compareBenchmarks(a,a)
  assert.equal(same.hellingerFidelity,1)
  assert.equal(same.totalVariation,0)
  const diff = compareBenchmarks(a,b,[0])
  assert.equal(diff.hellingerFidelity,0)
  assert.equal(diff.totalVariation,1)
  assert.equal(diff.twoQubitDelta,1)
  assert.equal(diff.depthDelta,1)
  assert.deepEqual(diff.parity,[0,1])
  assert.equal(diff.ideal,"Different ideal action")
  const mixed = sample(source("h q[0];\nc = measure q;"))
  assert.ok(Math.abs(compareBenchmarks(a,mixed).hellingerFidelity - mixed.counts["00"]/128) < 1e-12)
  assert.throws(() => compareBenchmarks(a,b,[0,0]),/distinct/)
  assert.throws(() => compareBenchmarks(a,b,[2]),/distinct/)
  const dynamic = compareBenchmarks(sample(ff),a)
  assert.match(dynamic.ideal,/nonunitary/)
})

test("comparison marginalizes only shared observed wires, rejects disjoint outputs", () => {
  const low = sample(source("c[0] = measure q[0];"))
  const high = sample(source("c[1] = measure q[1];"))
  const wide = sample(source("x q[8];\nc = measure q;",9))
  assert.throws(() => compareBenchmarks(low,high),/shared readout/)
  const report = compareBenchmarks(low,wide)
  assert.deepEqual(report.common,[0])
  assert.equal(report.hellingerFidelity,1)
  assert.equal(report.ideal,"Different widths")
})

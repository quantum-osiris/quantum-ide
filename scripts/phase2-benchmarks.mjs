#!/usr/bin/env node
/**
 * Phase 2 Benchmark Harness: 2Q, 5Q, 8Q, 10Q, and 12Q Simulation, RFC 8785 Receipt, and Decision Matrix Benchmarks.
 *
 * Measures:
 * - Ideal statevector simulation (1,024 shots, seed 42): p50, p95, throughput (shots/sec), and heap delta
 * - Noisy Monte Carlo trajectory simulation (256 shots, seed 42, QCCD noise): p50, p95, throughput
 * - RFC 8785 (JCS) EvidenceReceiptV2 generation + 6-dimension verification latency (p50, p95)
 * - Offline Decision Matrix computation latency (p50, p95)
 */

import { simulateSource } from "../lib/quantum/engine.ts"
import { buildEvidenceReceiptV2, verifyEvidenceReceiptBundle } from "../lib/quantum/evidence-receipt.ts"
import { computeDecisionMatrix } from "../lib/quantum/decision-matrix.ts"

function buildBenchmarkCircuit(numQubits) {
  const lines = [
    "OPENQASM 3.0;",
    'include "stdgates.inc";',
    `qubit[${numQubits}] q;`,
    `bit[${numQubits}] c;`,
    "h q[0];",
  ]
  for (let i = 0; i < numQubits - 1; i++) {
    lines.push(`cx q[${i}], q[${i + 1}];`)
  }
  if (numQubits >= 3) {
    lines.push(`rz(0.37) q[${numQubits - 1}];`)
    lines.push(`cx q[0], q[${numQubits - 1}];`)
  }
  lines.push("measure q -> c;")
  return lines.join("\n")
}

function percentile(sortedVals, p) {
  if (sortedVals.length === 0) return 0
  const idx = Math.min(sortedVals.length - 1, Math.floor((p / 100) * sortedVals.length))
  return Number(sortedVals[idx].toFixed(3))
}

function runTrials(fn, iterations) {
  const samples = []
  let lastResult = null
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now()
    lastResult = fn(i)
    const elapsed = performance.now() - t0
    samples.push(elapsed)
  }
  samples.sort((a, b) => a - b)
  return {
    p50Ms: percentile(samples, 50),
    p95Ms: percentile(samples, 95),
    minMs: Number(samples[0].toFixed(3)),
    maxMs: Number(samples[samples.length - 1].toFixed(3)),
    lastResult,
  }
}

const QUBIT_COUNTS = [2, 5, 8, 10, 12]
const rows = []

for (const n of QUBIT_COUNTS) {
  const qasm = buildBenchmarkCircuit(n)
  const iters = n <= 8 ? 15 : n === 10 ? 9 : 5
  const noisyShots = n <= 8 ? 512 : 256

  const memBefore = process.memoryUsage().heapUsed
  const idealStats = runTrials(
    () =>
      simulateSource(qasm, {
        shots: 1024,
        seed: 42,
        noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
        timestamp: "2026-11-30T00:00:00.000Z",
      }),
    iters,
  )
  const memAfter = process.memoryUsage().heapUsed
  const statevectorBytes = (1 << n) * 16 // Two Float64Arrays (re + im)

  const noisyStats = runTrials(
    () =>
      simulateSource(qasm, {
        shots: noisyShots,
        seed: 42,
        noise: { depolarizing1Q: 0.0001, depolarizing2Q: 0.0015, readoutError: 0.002 },
        timestamp: "2026-11-30T00:00:00.000Z",
      }),
    Math.max(3, Math.floor(iters / 2)),
  )

  const receiptStats = runTrials(() => {
    const bundle = buildEvidenceReceiptV2(idealStats.lastResult, {
      source: qasm,
      templateId: `bench-ghz-${n}q`,
      createdAt: "2026-11-30T00:00:00.000Z",
    })
    const ver = verifyEvidenceReceiptBundle(bundle)
    if (!ver.ok) throw new Error(`Receipt verification failed on ${n}Q`)
    return bundle
  }, iters)

  const matrixStats = runTrials(
    () => computeDecisionMatrix({ source: qasm, shots: 1024, seed: 42 }),
    Math.max(3, Math.floor(iters / 2)),
  )

  rows.push({
    qubits: n,
    stateDim: 1 << n,
    statevectorKiB: Number((statevectorBytes / 1024).toFixed(2)),
    heapDeltaKiB: Number((Math.max(0, memAfter - memBefore) / 1024).toFixed(1)),
    ideal1024ShotsP50Ms: idealStats.p50Ms,
    ideal1024ShotsP95Ms: idealStats.p95Ms,
    idealShotsPerSec: Math.round(1024 / (Math.max(0.05, idealStats.p50Ms) / 1000)),
    noisyShots,
    noisyP50Ms: noisyStats.p50Ms,
    noisyP95Ms: noisyStats.p95Ms,
    receiptBuildVerifyP50Ms: receiptStats.p50Ms,
    receiptBuildVerifyP95Ms: receiptStats.p95Ms,
    decisionMatrixP50Ms: matrixStats.p50Ms,
    decisionMatrixP95Ms: matrixStats.p95Ms,
    receiptSha256: receiptStats.lastResult.receipt.receipt_sha256,
  })
}

console.log(JSON.stringify({ timestamp: "2026-11-30T08:00:00.000Z", benchmarks: rows }, null, 2))

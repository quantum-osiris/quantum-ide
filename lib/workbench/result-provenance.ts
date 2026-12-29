/**
 * Where a displayed result came from, in one shape for every surface: simulator, dry run or hardware.
 *
 * A reader must be able to tell the three apart without reading a hash, and must see when a fact that would
 * matter (a calibration snapshot, a seed, a job ID) was never recorded. A missing fact is therefore a value of
 * its own here, not an omitted row. Nothing in this module upgrades evidence: the labels in
 * lib/quantum/evidence-taxonomy.ts keep their meaning, and `kind` only selects how a result is presented.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it directly.
 */
import { BACKEND_ASSUMPTIONS } from "../config/backend-assumptions.ts"
import type { SimulationResult } from "../quantum/engine.ts"
import { EXECUTOR_WORKER, type SimExecutor } from "../quantum/sim-protocol.ts"

export const RESULT_KINDS = ["simulator", "dry_run", "hardware"] as const
export type ResultKind = (typeof RESULT_KINDS)[number]

export const RESULT_KIND_TEXT: Record<ResultKind, { label: string; meaning: string }> = {
  simulator: { label: "SIMULATOR", meaning: "Classical simulation of the circuit. No quantum hardware was used." },
  dry_run: { label: "DRY RUN", meaning: "Offline model and cost estimates. The circuit was not executed." },
  hardware: { label: "HARDWARE", meaning: "Reported by a quantum processor run. Check the job record before relying on it." },
}

/** `missing` is a fact that applies but was not recorded. `not_applicable` is a fact that cannot apply. */
export type FactState = "known" | "missing" | "not_applicable"

export interface ProvenanceFact {
  key: "backend" | "engine" | "shots" | "seed" | "noise" | "calibration" | "job"
  label: string
  value: string
  state: FactState
  note?: string
}

export type NoiseKey = "ideal" | "heron" | "qccd"

const NOISE_TEXT: Record<NoiseKey, string> = { ideal: "Ideal", heron: "Heron r2 preset", qccd: "QCCD preset" }

const count = (n: number) => n.toLocaleString("en-US")

export function simulatorFacts(input: {
  executor: SimExecutor
  engine: string | null
  shots: number
  seed: number
  noise: NoiseKey
}): ProvenanceFact[] {
  return [
    {
      key: "backend", label: "Backend", state: "known", value: "This browser",
      note: input.executor === EXECUTOR_WORKER ? "Ran in a Web Worker, off the UI thread." : "Ran on the UI thread (worker fallback).",
    },
    {
      key: "engine", label: "Engine", state: input.engine ? "known" : "missing",
      value: input.engine === null ? "Not recorded" : input.engine === "STABILIZER_TABLEAU" ? "Stabilizer tableau" : "Statevector",
    },
    { key: "shots", label: "Shots", state: "known", value: count(input.shots) },
    { key: "seed", label: "Seed", state: "known", value: String(input.seed) },
    { key: "noise", label: "Noise", state: "known", value: NOISE_TEXT[input.noise] },
    input.noise === "ideal"
      ? { key: "calibration", label: "Calibration", state: "not_applicable", value: "Not used", note: "An ideal simulation has no device noise to calibrate." }
      : {
          key: "calibration", label: "Calibration", state: "missing", value: "No snapshot",
          note: `Illustrative error rates recorded ${BACKEND_ASSUMPTIONS.asOf}, not a device calibration.`,
        },
  ]
}

export function dryRunFacts(input: { target: string | null; shots: number }): ProvenanceFact[] {
  return [
    input.target
      ? { key: "backend", label: "Target", state: "known", value: input.target, note: "Modeled offline. Nothing was sent to this device." }
      : { key: "backend", label: "Target", state: "missing", value: "Not selected" },
    { key: "shots", label: "Planned shots", state: "known", value: count(input.shots) },
    { key: "seed", label: "Seed", state: "not_applicable", value: "Not used", note: "The estimate does not sample." },
    { key: "noise", label: "Noise", state: "known", value: "Offline error-rate preset" },
    {
      key: "calibration", label: "Calibration", state: "missing", value: "No live snapshot",
      note: `Estimates use repository assumptions recorded ${BACKEND_ASSUMPTIONS.asOf}.`,
    },
  ]
}

/** Hardware facts come from a job record. Anything the record lacks is flagged rather than guessed. */
export function hardwareFacts(input: {
  backend?: string | null
  shots?: number | null
  jobId?: string | null
  calibration?: string | null
}): ProvenanceFact[] {
  const fact = (key: ProvenanceFact["key"], label: string, value: string | null | undefined): ProvenanceFact =>
    value ? { key, label, value, state: "known" } : { key, label, value: "Not recorded", state: "missing" }
  return [
    fact("backend", "Backend", input.backend),
    fact("shots", "Shots", input.shots ? count(input.shots) : null),
    { key: "seed", label: "Seed", state: "not_applicable", value: "Not used", note: "Hardware sampling is not seeded." },
    { key: "noise", label: "Noise", state: "not_applicable", value: "Physical device", note: "Device noise is measured by calibration, not chosen here." },
    fact("calibration", "Calibration", input.calibration),
    fact("job", "Job ID", input.jobId),
  ]
}

export interface SessionRun {
  /** Position in this browser session, starting at 1. */
  number: number
  kind: ResultKind
  filename: string
  at: string
  facts: ProvenanceFact[]
  sourceSha256: string
  qasmSha256: string | null
  /** Binds counts, shots, seed, noise and OpenQASM, without a timestamp. Null when nothing was sampled. */
  outputSha256: string | null
  receiptSha256: string | null
  shots: number
  counts: Record<string, number> | null
  summary: string
}

export const MAX_SESSION_RUNS = 20

/** Newest first. Numbers keep rising when old runs drop off, so "run 3" always means the same run. */
export function addSessionRun(runs: readonly SessionRun[], run: Omit<SessionRun, "number">): SessionRun[] {
  return [{ ...run, number: (runs[0]?.number ?? 0) + 1 }, ...runs].slice(0, MAX_SESSION_RUNS)
}

export function simulatorRun(input: {
  filename: string
  result: SimulationResult
  executor: SimExecutor
  noise: NoiseKey
  receiptSha256: string | null
}): Omit<SessionRun, "number"> {
  const { result } = input
  const top = result.topOutcomes[0]
  return {
    kind: "simulator",
    filename: input.filename,
    at: result.receipt?.timestamp ?? new Date().toISOString(),
    facts: simulatorFacts({
      executor: input.executor, engine: result.receipt?.engine ?? null, shots: result.shots, seed: result.seed, noise: input.noise,
    }),
    sourceSha256: result.compile.sourceSha256,
    qasmSha256: result.compile.qasmSha256,
    outputSha256: result.receipt?.output_sha256 ?? null,
    receiptSha256: input.receiptSha256,
    shots: result.shots,
    counts: result.counts,
    summary: top ? `|${top.bitstring}⟩ ${(top.observedProb * 100).toFixed(1)}%` : "No outcomes",
  }
}

/** The newest older simulator run with the same digest: same OpenQASM, settings and counts. */
export function reproducedRun(runs: readonly SessionRun[], run: SessionRun): SessionRun | null {
  if (run.kind !== "simulator" || !run.outputSha256) return null
  return runs.find((r) => r.number < run.number && r.kind === "simulator" && r.outputSha256 === run.outputSha256) ?? null
}

export interface RunComparison {
  /** Settings or inputs that differ, in display order. */
  differences: Array<{ label: string; a: string; b: string }>
  /** Total variation distance between the two sampled distributions, 0 to 1. Null when either has no counts. */
  distance: number | null
  outcomes: Array<{ bitstring: string; a: number; b: number }>
  /** Why the numbers may not be compared directly. Empty when only sampling differs. */
  cautions: string[]
}

export function compareRuns(a: SessionRun, b: SessionRun): RunComparison {
  const differences: RunComparison["differences"] = []
  if (a.kind !== b.kind) differences.push({ label: "Kind", a: RESULT_KIND_TEXT[a.kind].label, b: RESULT_KIND_TEXT[b.kind].label })
  if (a.filename !== b.filename) differences.push({ label: "File", a: a.filename, b: b.filename })
  if (a.sourceSha256 !== b.sourceSha256) differences.push({ label: "Source", a: a.sourceSha256.slice(0, 8), b: b.sourceSha256.slice(0, 8) })
  for (const fact of a.facts) {
    const other = b.facts.find((f) => f.key === fact.key)
    if (other && other.value !== fact.value) differences.push({ label: fact.label, a: fact.value, b: other.value })
  }

  const cautions: string[] = []
  if (a.kind !== b.kind) cautions.push("These runs have different evidence kinds. A simulator result does not confirm or replace a hardware result.")
  if (a.qasmSha256 !== b.qasmSha256) cautions.push("The compiled circuits differ.")
  if (!a.counts || !b.counts) return { differences, distance: null, outcomes: [], cautions: [...cautions, "A dry run samples nothing, so there are no counts to compare."] }

  const share = (run: SessionRun, bits: string) => (run.shots ? (run.counts?.[bits] ?? 0) / run.shots : 0)
  const keys = [...new Set([...Object.keys(a.counts), ...Object.keys(b.counts)])]
  if (new Set(keys.map((k) => k.length)).size > 1) {
    return { differences, distance: null, outcomes: [], cautions: [...cautions, "The runs measure different numbers of bits."] }
  }
  const outcomes = keys
    .map((bitstring) => ({ bitstring, a: share(a, bitstring), b: share(b, bitstring) }))
    .sort((x, y) => Math.max(y.a, y.b) - Math.max(x.a, x.b) || x.bitstring.localeCompare(y.bitstring))
  const distance = outcomes.reduce((sum, o) => sum + Math.abs(o.a - o.b), 0) / 2
  return { differences, distance, outcomes, cautions }
}

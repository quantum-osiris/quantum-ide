"use client"

import { useRef, useState } from "react"
import Link from "next/link"
import { ArrowLeft, ArrowRight, ClipboardCheck, FileJson, FolderKanban, RefreshCw, ShieldCheck, Upload } from "lucide-react"
import { MAX_REVIEW_BYTES, reviewEvaluation, type Review } from "@/lib/horus/component-review"
import { fetchTaskGraphs, type TaskGraphList } from "@/lib/osiris/task-graph"
import { HorusLiveSessions } from "@/components/horus/live-sessions"

const METRIC_LABEL = { completion: "Verified task completion", intervention: "Operator intervention", recurrence: "Recurring errors" }
const pct = (n: number | null) => n === null ? "N/A" : (n * 100).toFixed(1) + "%"
const signed = (n: number) => (n > 0 ? "+" : "") + (n * 100).toFixed(1) + " pp"
const button = "inline-flex min-h-12 items-center justify-center gap-2 rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
const panel = "rounded-xl border border-border bg-card p-4 sm:p-5 min-w-0"
type GraphState = { kind: "unchecked" | "loading" } | { kind: "error"; error: string } | { kind: "loaded"; value: TaskGraphList; checkedAt: string }

export function HorusReviewWorkspace() {
  const [review, setReview] = useState<Review | null>(null)
  const [fileName, setFileName] = useState("")
  const [fileError, setFileError] = useState("")
  const [reading, setReading] = useState(false)
  const [graphs, setGraphs] = useState<GraphState>({ kind: "unchecked" })
  const sequence = useRef(0)
  const input = useRef<HTMLInputElement>(null)

  async function importFile(file: File | undefined) {
    if (!file) return
    const id = ++sequence.current
    setReview(null)
    setFileName(file.name)
    setFileError("")
    setReading(true)
    try {
      if (file.size > MAX_REVIEW_BYTES) throw new Error("File exceeds the 2 MB review limit.")
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      const result = reviewEvaluation(raw)
      if (id === sequence.current) setReview(result)
    } catch (error) {
      if (id === sequence.current) setFileError(error instanceof Error ? error.message : "Invalid evaluation export.")
    } finally {
      if (id === sequence.current) setReading(false)
    }
  }

  function clearFile() {
    sequence.current++
    setReview(null)
    setFileName("")
    setFileError("")
    setReading(false)
    if (input.current) input.current.value = ""
  }

  async function refreshGraphs() {
    setGraphs({ kind: "loading" })
    const result = await fetchTaskGraphs()
    if (result.ok && result.value) setGraphs({ kind: "loaded", value: result.value, checkedAt: new Date().toLocaleString() })
    else setGraphs({ kind: "error", error: result.error || "Task graph service unavailable." })
  }

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-5 px-3 py-5 sm:px-6 sm:py-8 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden="true" /> Quantum Agent Lab Workbench</Link>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><ShieldCheck className="size-4" aria-hidden="true" /> Review only · no execution authority</span>
      </div>
      <header className="border-b border-border pb-5">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">HORUS Engineering Review</h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">Compare a candidate component against a frozen baseline. Inspect reported task outcomes and identify which components warrant independent qualification.</p>
      </header>
      <HorusLiveSessions />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <section className={panel} aria-labelledby="component-review-heading">
          <div className="flex items-start gap-3">
            <ClipboardCheck className="mt-1 size-5 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="component-review-heading" className="text-xl font-semibold">Component qualification</h2>
              <p className="mt-1 text-sm text-muted-foreground">Import a paired evaluation export. Its contents stay in this browser session.</p>
            </div>
          </div>

          <div className="mt-5 space-y-3 rounded-lg border border-dashed border-border bg-muted/30 p-4">
            <label htmlFor="horus-evaluation" className="block text-sm font-medium">Evaluation export (JSON, up to 2 MB)</label>
            <input ref={input} id="horus-evaluation" type="file" accept=".json,application/json" onChange={e => void importFile(e.target.files?.[0])} className="sr-only" tabIndex={-1} />
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button + " bg-primary text-primary-foreground hover:bg-primary/90"} onClick={() => input.current?.click()}>
                <Upload className="size-4" aria-hidden="true" /> Choose export
              </button>
              {fileName && <button type="button" className={button} onClick={clearFile}>Clear</button>}
            </div>
            {fileName && <div className="flex items-center gap-2 text-xs text-muted-foreground"><FileJson className="size-4 shrink-0" aria-hidden="true" /><span className="break-all">{fileName}</span></div>}
            {reading && <p role="status" className="text-sm text-muted-foreground">Reading and screening export…</p>}
            {fileError && <p role="alert" className="break-words rounded-md border border-destructive/40 p-3 text-sm text-destructive">{fileError}</p>}
          </div>

          {review ? (
            <div className="mt-5 space-y-4" aria-live="polite" data-testid="horus-review-result">
              <div className="rounded-lg border border-border bg-muted/30 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Imported · untrusted observations</span>
                  <span className="rounded-md border border-amber-500/50 px-2 py-1 text-xs font-semibold text-foreground">{review.disposition.replaceAll("_", " ")}</span>
                </div>
                <h3 className="mt-3 break-all text-lg font-semibold">{review.component}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{review.pairCount} paired tasks · Primary: {METRIC_LABEL[review.primary]}</p>
                <ul className="mt-3 list-disc space-y-2 pl-4 text-sm">{review.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {[
                  { label: "Completion", base: review.baseline.completion + "/" + review.pairCount, candidate: review.candidate.completion + "/" + review.pairCount, delta: signed(review.completionDelta) },
                  { label: "Interventions", base: review.baseline.interventions, candidate: review.candidate.interventions, delta: pct(review.interventionReduction) + (review.interventionReduction === null ? "" : " reduction") },
                  { label: "Recurrences", base: review.baseline.recurrences, candidate: review.candidate.recurrences, delta: pct(review.recurrenceReduction) + (review.recurrenceReduction === null ? "" : " reduction") },
                ].map(metric => (
                  <div key={metric.label} className="rounded-lg border border-border p-3">
                    <h4 className="text-xs font-medium text-muted-foreground">{metric.label}</h4>
                    <div className="my-2 flex flex-wrap items-center gap-1.5 font-mono text-lg"><span className="text-muted-foreground">{metric.base}</span><ArrowRight className="size-4" aria-hidden="true" /><span>{metric.candidate}</span></div>
                    <p className="text-sm font-semibold">{metric.delta}</p>
                  </div>
                ))}
              </div>
              <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 text-sm">
                <div><dt className="text-muted-foreground">Improved / regressed pairs</dt><dd className="font-mono">{review.improvedPairs} / {review.regressedPairs}</dd></div>
                <div><dt className="text-muted-foreground">One-sided sign-test p</dt><dd className="font-mono">{review.signP.toPrecision(3)}</dd></div>
                <div><dt className="text-muted-foreground">Governance violations (B / C)</dt><dd className="font-mono">{review.baseline.governance} / {review.candidate.governance}</dd></div>
                <div><dt className="text-muted-foreground">Unresolved or invalid (B / C)</dt><dd className="font-mono">{review.baseline.unresolved} / {review.candidate.unresolved}</dd></div>
              </dl>
              <div className="text-xs text-muted-foreground">Canonical export SHA-256 (byte identity, not receipt trust)<p className="mt-1 break-all font-mono text-foreground">{review.exportSha256}</p></div>
            </div>
          ) : !reading && !fileError ? (
            <div className="mt-5 space-y-2 rounded-lg border border-border p-4">
              <h3 className="font-medium">No evaluation loaded</h3>
              <p className="text-sm text-muted-foreground">No component is qualified by this workspace. Import matched task observations from a HORUS benchmark harness; the IDE never creates successful tasks or approves components.</p>
            </div>
          ) : null}
        </section>

        <section className={panel} aria-labelledby="graphs-heading">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2"><FolderKanban className="size-5 text-primary" aria-hidden="true" /><h2 id="graphs-heading" className="text-xl font-semibold">Planner task graphs</h2></div>
            <button type="button" className={button} disabled={graphs.kind === "loading"} onClick={() => void refreshGraphs()}><RefreshCw className={"size-4 " + (graphs.kind === "loading" ? "animate-spin" : "")} aria-hidden="true" /> Refresh</button>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">Read-only planner snapshot, separate from HORUS benchmark evidence.</p>
          <div className="mt-4" aria-live="polite">
            {graphs.kind === "unchecked" && <p className="rounded-lg border border-border p-3 text-sm">Not checked. Refresh to request the configured local planner service.</p>}
            {graphs.kind === "loading" && <p role="status" className="text-sm">Checking local task graph route…</p>}
            {graphs.kind === "error" && <div role="alert" className="rounded-lg border border-border p-3"><h3 className="font-medium">Unavailable</h3><p className="mt-1 break-words text-sm text-muted-foreground">{graphs.error}</p><p className="mt-2 text-xs text-muted-foreground">No local data was substituted.</p></div>}
            {graphs.kind === "loaded" && <div className="space-y-3">
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Last checked {graphs.checkedAt}</p>
                <p className="mt-1 font-medium">Chain reported {graphs.value.chainValid ? "valid" : "invalid"}</p>
                <p className="text-sm text-muted-foreground">{graphs.value.receiptCount} reported receipts · {graphs.value.graphs.length} graphs</p>
                {graphs.value.chainError && <p className="mt-2 break-words text-sm text-destructive">{graphs.value.chainError}</p>}
              </div>
              {graphs.value.graphs.length === 0 && <p className="text-sm text-muted-foreground">No task graphs returned.</p>}
              <ul className="space-y-2">{graphs.value.graphs.slice(0, 50).map(graph => <li key={graph.graphId} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-start justify-between gap-1.5"><span className="break-all font-mono text-xs text-muted-foreground">{graph.graphId}</span><span className="rounded border border-border px-2 py-0.5 text-xs">{graph.status} · reported</span></div>
                <p className="mt-2 break-words text-sm font-medium">{graph.objective}</p>
                <p className="mt-1 text-xs text-muted-foreground">{graph.nodeCount} nodes</p>
              </li>)}</ul>
              {graphs.value.graphs.length > 50 && <p className="text-xs text-muted-foreground">Showing the first 50 returned graphs.</p>}
            </div>}
          </div>
          <Link href="/mission-control" className={button + " mt-4 w-full"}>Open Council &amp; Tasks <ArrowRight className="size-4" aria-hidden="true" /></Link>
        </section>
      </div>

      <section className={panel} aria-labelledby="policy-heading">
        <h2 id="policy-heading" className="text-lg font-semibold">Screening policy</h2>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {[["Completion", "+5 pp"], ["Operator intervention", "−20%"], ["Error recurrence", "−25%"]].map(([label, value]) => <div key={label} className="rounded-lg border border-border p-3"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-1 font-mono text-xl font-semibold">{value}</p></div>)}
        </div>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">Minimum 50 independent matched tasks, one predeclared primary metric, one-sided paired sign test p below 0.05, no aggregate regression and no reported governance or integrity failure. These are proposed screening defaults, not a production admission decision. The sign test requires independent pairs and does not establish effect-size confidence bounds.</p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">Export identity and receipt identifiers do not establish authenticity, independence, matching, or chronology. Verify underlying receipts and benchmark protocol outside this view before granting authority.</p>
        <a href="/horus-component-review-format.md" download className={button + " mt-3"}><FileJson className="size-4" aria-hidden="true" /> Export format and evidence contract</a>
      </section>
    </div>
  )
}

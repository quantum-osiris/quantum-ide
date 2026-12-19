"use client"

import { useCallback, useEffect, useState } from "react"
import { ChevronDown, ChevronRight, FileCode2, Loader2, RefreshCw, ShieldCheck, ShieldAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  STATE_TEXT, STATE_TONE, fetchCodeRun, fetchCodeRuns,
  type CodeRunDetail, type CodeRunRow, type RunState, type Tone,
} from "@/lib/osiris/code-runs"

const TONE_STYLE: Record<Tone, string> = {
  good: "border-emerald-500/60 text-emerald-300 bg-emerald-500/10",
  warn: "border-amber-500/60 text-amber-300 bg-amber-500/10",
  muted: "border-border text-muted-foreground bg-muted/30",
  active: "border-sky-500/60 text-sky-300 bg-sky-500/10",
}

function StateChip({ state, consistent }: { state: RunState; consistent: boolean }) {
  if (!consistent) {
    return <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${TONE_STYLE.warn}`} title="SUCCEEDED without a passing verification">INCONSISTENT</span>
  }
  return <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${TONE_STYLE[STATE_TONE[state]]}`} title={STATE_TEXT[state]}>{state}</span>
}

const short = (h: string) => `${h.slice(0, 12)}…`

function Detail({ d }: { d: CodeRunDetail }) {
  return (
    <div className="mt-3 space-y-3 text-xs">
      <p className="text-muted-foreground">{d.consistent ? STATE_TEXT[d.state] : "The record says SUCCEEDED, but its verification did not pass. Treat it as not verified."}</p>

      <section aria-label="Lifecycle">
        <h4 className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Lifecycle</h4>
        <ol className="space-y-0.5">
          {d.history.map((h, i) => (
            <li key={i} className="flex gap-2 font-mono">
              <span className="text-muted-foreground shrink-0 w-[150px]">{h.ts.replace("T", " ").replace("Z", "")}</span>
              <span className={h.isEvent ? "text-sky-300 italic" : "text-foreground"}>{h.isEvent ? `↻ ${h.label}` : h.label}</span>
              {h.reason && <span className="text-muted-foreground break-words min-w-0">{h.reason}</span>}
            </li>
          ))}
        </ol>
      </section>

      <section aria-label="Critic">
        <h4 className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Critic (can only block)</h4>
        {d.critic === null ? <p className="text-muted-foreground">No proposal reached the critic.</p> : (
          <>
            <p className={d.critic === "PASS" ? "text-emerald-300" : "text-amber-300"}>{d.critic}{d.critic === "PASS" ? " — not verification; the acceptance command decides" : ""}</p>
            {d.criticFindings.map((f, i) => <p key={i} className="text-amber-200">• {f.check} {f.path !== "*" ? `(${f.path})` : ""}: {f.reason}</p>)}
            {d.modelReview && (
              <p className="text-muted-foreground">Second model {d.modelReview.model}: {d.modelReview.verdict}{d.modelReview.reasons[0] ? ` — ${d.modelReview.reasons[0]}` : ""}</p>
            )}
          </>
        )}
      </section>

      {d.diffs.map((x) => (
        <section key={x.path} aria-label={`Diff of ${x.path}`}>
          <h4 className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground mb-1 flex items-center gap-1"><FileCode2 className="h-3 w-3" />{x.path}</h4>
          <pre className="max-h-64 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] leading-snug">
            {x.diff.split("\n").map((ln, i) => (
              <div key={i} className={ln.startsWith("+") && !ln.startsWith("+++") ? "text-emerald-300" : ln.startsWith("-") && !ln.startsWith("---") ? "text-red-300" : ""}>{ln || " "}</div>
            ))}
            {x.truncated && <div className="text-muted-foreground">… diff truncated</div>}
          </pre>
        </section>
      ))}

      <section aria-label="Verification">
        <h4 className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Acceptance (run by Quantum Agent Lab, not the model)</h4>
        {d.command ? (
          <>
            <p className="font-mono break-all">$ {d.command}</p>
            <p>{d.verification ?? "—"}{d.exitCode !== null ? ` · exit ${d.exitCode}` : ""}{d.elapsedS !== null ? ` · ${d.elapsedS}s` : ""}</p>
          </>
        ) : <p className="text-muted-foreground">{d.verification === "UNVERIFIED" ? "No acceptance command: nothing checks this work." : "Not run."}</p>}
        {d.reasons.map((r, i) => <p key={i} className="text-amber-200">• {r}</p>)}
        {d.unbackedClaims.length > 0 && <p className="text-amber-200">Model claimed a change no receipt backs: “{d.unbackedClaims[0]}”</p>}
        {d.outputTail && <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px]">{d.outputTail.split("\n").slice(-12).join("\n")}</pre>}
      </section>

      <section aria-label="Receipts">
        <h4 className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground mb-1 flex items-center gap-1">
          {d.receipts.chainValid ? <ShieldCheck className="h-3 w-3 text-emerald-400" /> : <ShieldAlert className="h-3 w-3 text-amber-400" />}
          Receipts {d.receipts.available ? (d.receipts.chainValid ? "· chain verified" : d.receipts.chainValid === false ? "· CHAIN BROKEN" : "") : ""}
        </h4>
        {d.receipts.available ? d.receipts.rows.map((r) => (
          <p key={r.hash} className="font-mono"><span className="text-muted-foreground">{r.kind}</span> {short(r.hash)}</p>
        )) : <p className="text-muted-foreground">{d.receipts.note}</p>}
        {d.gitHead && <p className="font-mono text-muted-foreground">source git HEAD {d.gitHead.slice(0, 12)}</p>}
      </section>
    </div>
  )
}

/**
 * Governed /code runs recorded by OSIRIS (`python -m osiris_cli.code_task`, or `/code --accept` in the
 * console). Read-only: this panel shows OSIRIS's records and receipts and decides nothing.
 */
export function OsirisCodeRuns({ className = "" }: { className?: string }) {
  const [rows, setRows] = useState<CodeRunRow[] | null>(null)
  const [status, setStatus] = useState<{ unavailable: boolean; error: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [detail, setDetail] = useState<Record<string, CodeRunDetail | string>>({})

  const load = useCallback(async () => {
    setLoading(true)
    const r = await fetchCodeRuns()
    setLoading(false)
    if (r.ok && r.value) { setRows(r.value); setStatus(null) } else { setRows(null); setStatus({ unavailable: r.unavailable, error: r.error }) }
  }, [])

  useEffect(() => { void load() }, [load])

  async function toggle(id: string) {
    if (open === id) { setOpen(null); return }
    setOpen(id)
    const r = await fetchCodeRun(id)
    setDetail((d) => ({ ...d, [id]: r.ok && r.value ? r.value : r.error }))
  }

  return (
    <section aria-label="Code runs" data-code-runs={rows ? "loaded" : status ? (status.unavailable ? "unavailable" : "error") : "loading"}
      className={`rounded-lg border border-border bg-card/50 p-4 ${className}`}>
      <div className="flex items-center gap-2 mb-2">
        <h2 className="text-sm font-semibold">Code runs</h2>
        <span className="text-[11px] text-muted-foreground">governed /code tasks: model proposes, critic screens, you approve, Quantum Agent Lab verifies</span>
        <Button variant="ghost" size="sm" className="ml-auto h-7" onClick={() => void load()} disabled={loading} aria-label="Refresh code runs">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </Button>
      </div>

      {status && (
        <p className={`rounded border px-2 py-1.5 text-xs ${status.unavailable ? TONE_STYLE.muted : TONE_STYLE.warn}`} role="status">
          {status.unavailable ? "UNAVAILABLE — " : ""}{status.error}
        </p>
      )}
      {rows && rows.length === 0 && (
        <p className="text-xs text-muted-foreground">No runs yet. Start one with <code className="font-mono">python -m osiris_cli.code_task --root REPO --accept &quot;pytest -q&quot; &quot;task&quot;</code>.</p>
      )}
      {rows && rows.length > 0 && (
        <ul className="divide-y divide-border">
          {rows.map((r) => {
            const d = detail[r.runId]
            return (
              <li key={r.runId} className="py-2" data-run-id={r.runId} data-run-state={r.state}>
                <button type="button" onClick={() => void toggle(r.runId)} aria-expanded={open === r.runId}
                  className="w-full flex flex-wrap items-center gap-2 text-left text-xs">
                  {open === r.runId ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  <StateChip state={r.state} consistent={r.consistent} />
                  <span className="font-mono text-muted-foreground">{r.runId}</span>
                  <span className="min-w-0 flex-1 truncate">{r.task}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {r.filesChanged.length ? `${r.filesChanged.join(", ")} · ` : ""}{r.model ?? "no model"} · {r.root} · {r.updatedAt.replace("T", " ").replace("Z", "")}
                  </span>
                </button>
                {open === r.runId && (
                  d === undefined ? <p className="mt-2 text-xs text-muted-foreground"><Loader2 className="inline h-3 w-3 animate-spin mr-1" />Loading…</p>
                    : typeof d === "string" ? <p className="mt-2 text-xs text-amber-300">{d}</p>
                      : <Detail d={d} />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

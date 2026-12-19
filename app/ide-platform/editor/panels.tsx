"use client"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  countsView, diagnosticsOf, lineDiff, modelLabel, resultFacts, stageOutcome,
  LEGACY_EXAMPLE_LABEL, type Diagnostic, type FactState, type Proposal, type RunState, type StageMark,
} from "@/lib/osiris/editor-model"

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {})
const text = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "—")

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-md border border-border bg-card/60 p-3">
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}

const Row = ({ k, v, mono = true }: { k: string; v: React.ReactNode; mono?: boolean }) => (
  <div className="flex justify-between gap-3 text-sm">
    <span className="text-muted-foreground">{k}</span>
    <span className={`${mono ? "font-mono" : ""} break-all text-right`}>{v}</span>
  </div>
)

const STAGE_TEXT: Record<StageMark, string> = { passed: "passed", failed: "failed", "not-reached": "not reached", unknown: "unknown" }
const STAGE_CLASS: Record<StageMark, string> = { passed: "text-secondary", failed: "text-destructive", "not-reached": "text-muted-foreground", unknown: "text-muted-foreground" }

export function DiagnosticsPanel({ compile, stale, onExplain, onJump }: {
  compile: unknown | null; stale: boolean; onExplain: (d: Diagnostic) => void; onJump: (line: number) => void
}) {
  if (!compile) return <Empty>Nothing has been validated yet. Press Validate to send the text to the compiler.</Empty>
  const stages = stageOutcome(compile)
  const list = diagnosticsOf(compile)
  const compiler = rec(rec(compile).compiler)
  return (
    <div className="space-y-3">
      {stale && <p role="status" className="rounded border border-accent/50 bg-accent/10 p-2 text-xs">The text has changed since this validation. Validate again.</p>}
      <Section title="Compiler stages">
        <Row k="Parsing" v={<span className={STAGE_CLASS[stages.parse]}>{STAGE_TEXT[stages.parse]}</span>} mono={false} />
        <Row k="Semantic checks" v={<span className={STAGE_CLASS[stages.check]}>{STAGE_TEXT[stages.check]}</span>} mono={false} />
        <Row k="Lowering to a circuit" v={<span className={STAGE_CLASS[stages.lower]}>{STAGE_TEXT[stages.lower]}</span>} mono={false} />
        <Row k="Compiler" v={`${text(compiler.name)} ${text(compiler.version)}`} />
      </Section>
      <Section title={`Diagnostics (${list.length})`}>
        {list.length === 0 ? <Empty>The compiler reported no errors, warnings or notes.</Empty> : (
          <ul className="space-y-2" aria-label="Compiler diagnostics">
            {list.map((d, i) => (
              <li key={i} className="rounded border border-border p-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={d.severity === "error" ? "destructive" : "outline"}>{d.severity}</Badge>
                  <span className="text-xs text-muted-foreground">{d.stage}</span>
                  {d.line !== null ? (
                    <button className="font-mono text-xs underline" onClick={() => onJump(d.line as number)}>
                      line {d.line}{d.column !== null ? `, column ${d.column}` : ""}
                    </button>
                  ) : <span className="text-xs text-muted-foreground">no position given by the compiler</span>}
                </div>
                <p className="mt-1 font-mono text-xs break-words">{d.message}</p>
                {d.severity !== "note" && <Button variant="ghost" size="sm" className="mt-1 h-6 px-2 text-xs" onClick={() => onExplain(d)}>Explain with assistance</Button>}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

export function CircuitPanel({ compile, stale }: { compile: unknown | null; stale: boolean }) {
  const c = rec(rec(compile).circuit)
  if (!compile) return <Empty>No compiled artifact yet. Validate the text first.</Empty>
  if (rec(compile).ok !== true || typeof c.qasm3 !== "string") return <Empty>The compiler rejected the source, so there is no circuit. See Diagnostics.</Empty>
  const organism = rec(rec(compile).organism)
  return (
    <div className="space-y-3">
      {stale && <p role="status" className="rounded border border-accent/50 bg-accent/10 p-2 text-xs">This artifact was compiled from earlier text.</p>}
      <Section title="Logical circuit (as lowered by the compiler)">
        <Row k="Qubits" v={text(c.n_qubits)} />
        <Row k="Classical bits" v={text(c.n_cbits)} />
        <Row k="Operations" v={text(c.ops)} />
        <Row k="Depth" v={text(c.depth)} />
        <Row k="Two-qubit gates" v={text(c.two_qubit)} />
        <Row k="Circuit genes / instances" v={`${text(organism.circuit_genes)} / ${text(organism.instances)}`} />
        <p className="mt-2 text-xs text-muted-foreground">These are counts of the logical circuit. Nothing here was transpiled for a device, so there are no device-level depth, T1 or T2 figures.</p>
      </Section>
      <Section title="OpenQASM 3">
        <pre className="max-h-72 overflow-auto rounded bg-muted/40 p-2 font-mono text-xs">{c.qasm3}</pre>
      </Section>
      <Section title="Digests reported by Quantum Agent Lab">
        <Row k="Source SHA-256" v={text(rec(compile).source_sha256).replace("sha256:", "")} />
        <Row k="Circuit SHA-256" v={text(c.sha256)} />
      </Section>
    </div>
  )
}

const RUN_TEXT: Record<RunState, string> = {
  IDLE: "Idle", COMPILING: "Compiling", RUNNING: "Running", SUCCEEDED: "Succeeded", REJECTED: "Rejected", FAILED: "Failed", UNAVAILABLE: "Unavailable",
}
export const runBadgeClass = (s: RunState) => (s === "SUCCEEDED" ? "border-secondary text-secondary" : s === "FAILED" || s === "REJECTED" ? "border-destructive text-destructive" : s === "UNAVAILABLE" ? "border-accent text-accent" : "")
export const runStateText = (s: RunState) => RUN_TEXT[s]

export interface RunView { state: RunState; result: unknown | null; message: string | null; stale: boolean }

export function RunPanel({ run }: { run: RunView | null }) {
  if (!run || run.state === "IDLE") return <Empty>No simulation has been requested for this document.</Empty>
  const r = rec(run.result)
  const binding = rec(r.source_binding)
  const stages = Array.isArray(r.stages) ? (r.stages as Rec[]) : []
  const sim = rec(r.simulation)
  return (
    <div className="space-y-3">
      {run.stale && <p role="status" className="rounded border border-accent/50 bg-accent/10 p-2 text-xs">The editor now shows different text. This result belongs to the source identified below, not to what is on screen.</p>}
      <Section title="Request">
        <Row k="State" v={<span className={runBadgeClass(run.state).replace(/border-\S+/, "")}>{RUN_TEXT[run.state]}</span>} mono={false} />
        {run.message && <p className="mt-1 text-sm">{run.message}</p>}
        {run.result !== null && <>
          <Row k="Run id" v={text(r.run_id)} />
          <Row k="Operation" v={text(rec(r.requested).operation)} />
          <Row k="Backend that ran it" v={typeof sim.backend === "string" ? sim.backend : "none (nothing executed)"} mono={false} />
          <Row k="Evidence class" v={text(r.evidence_class)} />
          <Row k="Hardware" v={r.hardware === false ? "no" : "—"} />
        </>}
      </Section>
      {run.result !== null && (
        <Section title="Source that was executed">
          {binding.file_id ? <>
            <Row k="File" v={text(binding.path)} />
            <Row k="Stored revision" v={text(binding.revision)} />
            <Row k="Content SHA-256" v={text(binding.content_sha256).replace("sha256:", "")} />
          </> : <p className="text-sm">Scratch text, not a stored file. It is identified by its digest only.</p>}
          <Row k="Compiled source SHA-256" v={text(rec(r.compile).source_sha256).replace("sha256:", "")} />
          <Row k="Compiler" v={`dnalang ${text(rec(r.versions).dnalang)}`} />
        </Section>
      )}
      {stages.length > 0 && (
        <Section title="Stages reported by Quantum Agent Lab">
          <ol className="space-y-1 text-sm">
            {stages.map((s, i) => (
              <li key={i} className="flex justify-between gap-2">
                <span>{text(s.name)}</span>
                <span className={s.status === "OK" ? "text-secondary" : "text-destructive"}>{text(s.status)}{typeof s.error === "string" ? `: ${s.error}` : ""}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  )
}

export function CountsPanel({ run }: { run: RunView | null }) {
  const r = rec(run?.result)
  const view = countsView(r.simulation)
  if (!run || !view) return <Empty>{run && run.state !== "IDLE" && run.state !== "RUNNING" ? "This request produced no measurement counts." : "No measurement counts yet."}</Empty>
  const ev = rec(r.evaluation)
  return (
    <div className="space-y-3">
      <Section title={`Counts · ${text(rec(r.simulation).label)}`}>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground"><th>Outcome</th><th className="text-right">Count</th><th className="text-right">Share</th></tr></thead>
          <tbody>
            {view.rows.map((row) => (
              <tr key={row.outcome}><td className="font-mono">{row.outcome}</td><td className="text-right font-mono">{row.count}</td><td className="text-right font-mono">{(row.share * 100).toFixed(2)}%</td></tr>
            ))}
          </tbody>
        </table>
        <div className="mt-2 border-t border-border pt-2">
          <Row k="Total counts" v={String(view.total)} />
          <Row k="Shots Quantum Agent Lab ran" v={view.requestedShots === null ? "—" : String(view.requestedShots)} />
          <Row k="Seed" v={text(rec(r.simulation).seed)} />
          {!view.totalMatchesShots && <p role="alert" className="mt-1 text-sm text-destructive">The counts do not add up to the shots Quantum Agent Lab reported.</p>}
        </div>
      </Section>
      {ev.exact_available === true && typeof ev.tvd === "number" && (
        <Section title="Sampling check (simulator against its own exact distribution)">
          <Row k="Total variation distance" v={(ev.tvd as number).toFixed(4)} />
          <Row k="99th-percentile sampling bound" v={typeof ev.tvd_bound_p99 === "number" ? ev.tvd_bound_p99.toFixed(4) : "—"} />
          <Row k="Within the bound" v={ev.consistent_with_exact === true ? "yes" : "no"} />
          <p className="mt-2 text-xs text-muted-foreground">This compares sampled counts with the exact distribution of the same noiseless circuit. It checks the sampler, not a physical device.</p>
        </Section>
      )}
      <Section title="Not shown, and why">
        <p className="text-xs text-muted-foreground">No state fidelity is shown: counts in the computational basis alone cannot establish the fidelity of an entangled state. No coherence, consciousness or resonance figures are shown: nothing in this pipeline measures them.</p>
      </Section>
    </div>
  )
}

const FACT_TEXT: Record<FactState, string> = { yes: "Yes", no: "No", "not-checked": "Not checked", "not-applicable": "Not applicable" }

export function ReceiptPanel({ run, localSha }: { run: RunView | null; localSha: string | null }) {
  if (!run || run.result === null) return <Empty>No run to describe yet.</Empty>
  const r = rec(run.result)
  const receipt = rec(r.receipt)
  const claim = rec(r.claim)
  return (
    <div className="space-y-3">
      <Section title="What this result establishes">
        <ul className="space-y-2">
          {resultFacts(run.result, localSha).map((f) => (
            <li key={f.id} className="text-sm">
              <div className="flex justify-between gap-2">
                <span>{f.label}</span>
                <span className={`font-medium ${f.id === "scientific-claim" ? "text-muted-foreground" : f.state === "yes" ? "text-secondary" : f.state === "no" ? "text-destructive" : "text-muted-foreground"}`}>{FACT_TEXT[f.state]}</span>
              </div>
              <p className="text-xs text-muted-foreground">{f.detail}</p>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Receipt">
        {receipt.hash === undefined ? <Empty>No receipt was written. Quantum Agent Lab writes one only when a run is admitted to the simulator.</Empty> : <>
          <Row k="Kind" v={text(receipt.kind)} />
          <Row k="Entry hash" v={text(receipt.hash)} />
          <Row k="Previous entry" v={text(receipt.prev)} />
          <p className="mt-2 text-xs text-muted-foreground">The receipt is an entry in an append-only file on the Quantum Agent Lab node. This page shows the reference Quantum Agent Lab returned; it has not fetched or re-hashed the entry itself.</p>
        </>}
      </Section>
      {typeof claim.statement === "string" && (
        <Section title="Quantum Agent Lab's own statement about this run">
          <Row k="Category" v={text(claim.category)} />
          <p className="mt-1 text-sm">{claim.statement}</p>
          <p className="mt-1 text-xs text-muted-foreground">Not claimed: {text(claim.not_claimed)}</p>
        </Section>
      )}
    </div>
  )
}

export function ProposalDiff({ proposal, canAccept, onAccept, onDismiss }: { proposal: Proposal; canAccept: boolean; onAccept: () => void; onDismiss: () => void }) {
  const diff = lineDiff(proposal.baseText, proposal.proposedText)
  return (
    <Section title="Proposed change (not applied)">
      <p className="mb-2 text-xs">
        Compiler check of the proposal: {proposal.compiles === true ? <span className="text-secondary">accepted</span> : proposal.compiles === false ? <span className="text-destructive">rejected</span> : "not checked"}.
        {" "}Accepting replaces the editor text; it does not save or run anything.
      </p>
      <pre className="max-h-64 overflow-auto rounded bg-muted/40 p-2 font-mono text-xs" aria-label="Proposed change as a line diff">
        {diff.map((l, i) => (
          <div key={i} className={l.kind === "add" ? "bg-secondary/15 text-secondary" : l.kind === "remove" ? "bg-destructive/15 text-destructive" : ""}>
            {l.kind === "add" ? "+ " : l.kind === "remove" ? "- " : "  "}{l.text}
          </div>
        ))}
      </pre>
      {!canAccept && <p role="status" className="mt-2 text-xs text-accent">The text changed after this proposal was made. Request it again to accept it.</p>}
      <div className="mt-2 flex gap-2">
        <Button size="sm" disabled={!canAccept} onClick={onAccept}>Accept into editor</Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
      </div>
    </Section>
  )
}

export function ModelLine({ route }: { route: unknown }) {
  const m = modelLabel(route)
  return (
    <p className="text-xs text-muted-foreground">
      Answered by <span className="font-mono">{m.label}</span>
      {m.leftDevice === true ? " · the request left this machine" : m.leftDevice === false ? " · on this machine" : ""}
    </p>
  )
}

export function SyntaxGuide({ compilerVersion, onUseTemplate, onShowLegacy }: { compilerVersion: string | null; onUseTemplate: () => void; onShowLegacy: () => void }) {
  return (
    <div className="space-y-3 text-sm">
      <Section title={`Supported syntax${compilerVersion ? ` · dnalang ${compilerVersion}` : ""}`}>
        <pre className="overflow-auto rounded bg-muted/40 p-2 font-mono text-xs">{`organism NAME {
  meta { key: "value" }          // optional
  gene NAME(p: angle) on a, b {  // params optional
    helix a;      // H     bond a, b;   // CX
    twist(p) a;   // RZ    fold(p) a;   // RY
    splice(p) a;  // RX
    cleave a -> ca;   // measure a into bit ca
  }
  genome { NAME(0.5) @ [0, 1]; } // required
}`}</pre>
        <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          <li>Gates: <span className="font-mono">helix bond twist fold splice</span> and <span className="font-mono">h x y z s t sx rx ry rz cx cz swap</span>.</li>
          <li>Also: <span className="font-mono">wait(100ns) a;</span> <span className="font-mono">echo(X) a;</span> <span className="font-mono">barrier a, b;</span></li>
          <li>Parameter types: <span className="font-mono">angle</span>, <span className="font-mono">duration</span> (ns us ms s), <span className="font-mono">int</span>.</li>
          <li>Comments are <span className="font-mono">{"//"}</span> and <span className="font-mono">{"/* */"}</span>. Keywords are case-insensitive.</li>
          <li><span className="font-mono">meta</span>, <span className="font-mono">dna</span> and <span className="font-mono">metrics</span> blocks are kept as metadata. They select no backend and change no gate.</li>
          <li>Rule and regulator genes (<span className="font-mono">{"gene NAME { condition: … }"}</span>) parse, but have no circuit and are not run here.</li>
        </ul>
      </Section>
      <Section title="Not part of the language">
        <p className="text-xs text-muted-foreground"><span className="font-mono">#</span> comments, Python statements such as <span className="font-mono">print()</span>, and <span className="font-mono">EVOLUTION</span>, <span className="font-mono">PHENOTYPE</span>, <span className="font-mono">CHROMOSOME</span> or <span className="font-mono">express</span> blocks. The compiler rejects them; nothing is substituted.</p>
      </Section>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onUseTemplate}>Open the Bell template</Button>
        <Button size="sm" variant="ghost" onClick={onShowLegacy} title={LEGACY_EXAMPLE_LABEL}>Show the legacy example (read-only)</Button>
      </div>
    </div>
  )
}

"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Download } from "lucide-react"
import type { ConfigurationField, Device } from "@/lib/horus/open-quantum-client"
import type { RunView } from "@/lib/horus/open-quantum"
import { sha256Hex } from "@/lib/quantum/engine"

type Scope = { owner: string; orgId: string; workspaceId: string }
type Status = { enabled: boolean; qpuEnabled: boolean; maxCredits: number; monthlyCredits: number; runs: RunView[] }
type Catalog = {
  devices: Device[]; complete: boolean; organization: { id: string; name: string }
  balance: { spark: number; full: number; limited: number } | null
}
type Approval = { runId: string; token: string; planId: string; priorityId: string; credits: number; label: string; expiresAt: string }
const button = "inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-md border border-input bg-card px-3 text-sm font-medium hover:bg-muted disabled:opacity-50"
const primary = "min-h-11 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
const names: Record<RunView["status"], string> = {
  preparing: "Getting a quote", quoted: "Quote ready", submitting: "Submitting", active: "With Open Quantum", cancelling: "Cancel requested",
  completed: "Completed", failed: "Failed", cancelled: "Cancelled", expired: "Quote expired", review: "Unconfirmed",
}
const credits = (n: number) => n.toLocaleString() + (n === 1 ? " credit" : " credits")
const open = ["preparing", "quoted", "submitting", "active", "cancelling", "review"]

export function OpenQuantumRuns({ scope, source, shots }: { scope: Scope; source: string; shots: number }) {
  const { owner, orgId, workspaceId } = scope
  const [status, setStatus] = useState<Status | null>(null)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [backendId, setBackendId] = useState("")
  const [fields, setFields] = useState<ConfigurationField[]>([])
  const [values, setValues] = useState<Record<string, string>>({})
  const [approval, setApproval] = useState<Approval | null>(null)
  const [raw, setRaw] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState("")
  const [notice, setNotice] = useState("")
  const closed = useRef<AbortController | null>(null)
  // State updates arrive after a second click in the same frame. This does not.
  const running = useRef(false)

  const call = useCallback(async (action: string, extra: object = {}) => {
    const response = await fetch("/api/horus/open-quantum", {
      method: "POST", cache: "no-store", redirect: "error", signal: closed.current?.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, owner, orgId, workspaceId, ...extra }),
    })
    const data = await response.json()
    if (!response.ok) throw new Error([data.message ?? "Open Quantum runs are unavailable.", data.detail].filter(Boolean).join(" "))
    return data
  }, [owner, orgId, workspaceId])

  useEffect(() => {
    const controller = closed.current = new AbortController()
    call("status").then(setStatus).catch(() => { if (!controller.signal.aborted) setNotice("Open Quantum runs are unavailable.") })
    return () => controller.abort()
  }, [call])

  const keep = useCallback((run: RunView) => setStatus(old => old && {
    ...old, runs: [run, ...old.runs.filter(item => item.id !== run.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10),
  }), [])

  async function act(label: string, step: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(label)
    setNotice("")
    try { await step() } catch (error) {
      if (closed.current?.signal.aborted) return
      setNotice(error instanceof Error ? error.message : "The step failed.")
      // The server's record decides what happened, above all after a lost reply.
      await call("status").then(setStatus).catch(() => {})
    } finally {
      running.current = false
      if (!closed.current?.signal.aborted) setBusy("")
    }
  }

  // Poll only while a quote is pending. Submitted runs are read when asked.
  const pending = status?.runs.find(run => run.status === "preparing")?.id
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => {
      call("quote", { jobId: pending }).then(data => keep(data.run)).catch(error => {
        if (closed.current?.signal.aborted) return
        setNotice(error instanceof Error ? error.message : "The quote failed.")
        call("status").then(setStatus).catch(() => {})
      })
    }, 4000)
    return () => clearInterval(timer)
  }, [pending, call, keep])

  if (!status) return notice ? <p role="alert">{notice}</p> : null
  if (!status.enabled) return <p className="text-muted-foreground">Runs are turned off on this server. An administrator can turn them on.</p>

  const configuration = Object.fromEntries(fields.flatMap(field => {
    const text = values[field.key] ?? ""
    if (text === "") return []
    const choice = field.choices.find(item => String(item.value) === text)
    return [[field.key, choice ? choice.value : field.type === "integer" || field.type === "number" ? Number(text)
      : field.type === "boolean" ? text === "true" : text]]
  }))
  const usable = (device: Device) => device.kind !== "UNKNOWN" && device.acceptingJobs && device.status?.toLowerCase() === "online"
    && (device.kind !== "QPU" || status.qpuEnabled)

  const choose = (id: string) => {
    setBackendId(id)
    setFields([])
    setValues({})
    if (id) void act("device", async () => {
      const data = await call("configuration", { backendId: id }) as { fields: ConfigurationField[] }
      setFields(data.fields.filter(field => field.required))
      setValues(Object.fromEntries(data.fields.filter(field => field.required).map(field => [field.key, String(field.default ?? "")])))
    })
  }
  const one = (action: string, run: RunView, extra: object = {}) => act(action + run.id, async () => {
    const data = await call(action, { jobId: run.id, ...extra })
    keep(data.run)
    if (data.rawOutput) setRaw(old => ({ ...old, [run.id]: data.rawOutput }))
    if (data.detail) setNotice(data.detail)
  })
  const choiceOf = (run: RunView, planId: string, priorityId: string, amount: number) =>
    ({ quoteSha256: run.quoteSha256, planId, priorityId, credits: amount })

  return (
    <div className="space-y-3 border-t border-border pt-3" data-testid="open-quantum-runs">
      <h4 className="font-semibold">Run this circuit</h4>
      <p className="text-muted-foreground">Limits set on this server: {credits(status.maxCredits)} per run, {credits(status.monthlyCredits)} per month.
        {status.qpuEnabled ? "" : " Only simulators are turned on."}</p>
      {!catalog ? <button type="button" className={button} disabled={!!busy}
        onClick={() => act("devices", async () => setCatalog(await call("devices")))}>{busy === "devices" ? "Loading…" : "Show devices"}</button> : <>
        <p className="text-xs text-muted-foreground">Paid by {catalog.organization.name}.
          {catalog.balance && ` Balance: ${catalog.balance.spark.toLocaleString()} Spark, ${catalog.balance.full.toLocaleString()} Full.`}
          {!catalog.complete && " More devices exist than are listed here."}</p>
        <select className={button + " w-full"} aria-label="Open Quantum device" value={backendId} disabled={!!busy} onChange={event => choose(event.target.value)}>
          <option value="">Choose a device</option>
          {(["SIMULATOR", "QPU"] as const).map(kind => <optgroup key={kind} label={kind === "QPU" ? "Quantum hardware" : "Simulators"}>
            {catalog.devices.filter(device => device.kind === kind).map(device => <option key={device.id} value={device.id} disabled={!usable(device)}>
              {device.name}{device.queueDepth === null ? "" : ` · ${device.queueDepth} queued`}{usable(device) ? ""
                : device.kind === "QPU" && !status.qpuEnabled ? " · turned off here" : " · not accepting jobs"}</option>)}
          </optgroup>)}
        </select>
        {fields.map(field => <label key={field.key} className="flex flex-wrap items-center justify-between gap-2">{field.title}
          {field.choices.length ? <select className={button} value={values[field.key]} disabled={!!busy}
            onChange={event => setValues(old => ({ ...old, [field.key]: event.target.value }))}>
            <option value="">Choose</option>
            {field.choices.map(choice => <option key={String(choice.value)} value={String(choice.value)}>{choice.title}</option>)}
          </select> : <input className={button} value={values[field.key]} disabled={!!busy}
            onChange={event => setValues(old => ({ ...old, [field.key]: event.target.value }))} />}
        </label>)}
        {!source.trim() ? <p>Compile a circuit in Workbench first.</p>
          : !Number.isSafeInteger(shots) || shots < 1 || shots > 4096 ? <p>Choose 1–4,096 shots in Workbench.</p>
          : <div className="space-y-2">
            <button type="button" className={button} disabled={!!busy || !backendId || fields.some(field => !values[field.key])}
              onClick={() => act("prepare", async () => keep((await call("prepare", { jobId: crypto.randomUUID(), backendId, configuration,
                shots, source, sourceSha256: sha256Hex(source) })).run))}>
              {busy === "prepare" ? "Sending circuit…" : "Get a quote"}</button>
            <p className="text-xs text-muted-foreground">This sends the compiled circuit and {shots.toLocaleString()} shots to Open Quantum for a price. It spends nothing.</p>
          </div>}
      </>}
      {status.runs.length > 0 && <ul className="space-y-3">{status.runs.map(run => {
        const ready = approval?.runId === run.id ? approval : null
        const top = Object.entries(run.result?.counts ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 8)
        return <li key={run.id} className="space-y-2 rounded-lg bg-muted p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{run.backend.name} · {run.shots.toLocaleString()} shots</span>
            <span className="rounded bg-card px-2 py-1 text-xs">{names[run.status]}{run.status === "active" && run.providerStatus ? " · " + run.providerStatus : ""}</span>
          </div>
          {run.status === "quoted" && !ready && <div className="space-y-2">
            <p>Choose a price. You confirm it on the next step.</p>
            {run.quote?.flatMap(plan => plan.priorities.map(priority => {
              const amount = Math.round((plan.price + priority.increase) * 1e6) / 1e6
              const label = plan.name + " · " + priority.name
              return <button key={plan.id + priority.id} type="button" className={button + " w-full justify-between"} disabled={!!busy || amount > status.maxCredits}
                onClick={() => act("approve", async () => {
                  const data = await call("approve", { jobId: run.id, ...choiceOf(run, plan.id, priority.id, amount) })
                  setApproval({ runId: run.id, token: data.approvalToken, planId: plan.id, priorityId: priority.id, credits: amount, label, expiresAt: data.expiresAt })
                })}><span>{label}</span><span>{credits(amount)}{amount > status.maxCredits ? " · over the limit" : ""}</span></button>
            }))}
            <p className="text-xs text-muted-foreground">Open Quantum asks for a citation in published work that uses its Public plan.</p>
          </div>}
          {run.status === "quoted" && ready && <div className="space-y-2">
            <p><strong>{credits(ready.credits)}</strong> for {ready.label} on {run.backend.name}
              {run.hardware ? ", quantum hardware" : ", a simulator"}. Confirm by {new Date(ready.expiresAt).toLocaleTimeString()}.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primary} disabled={!!busy} onClick={() => {
                setApproval(null)
                void one("submit", run, { ...choiceOf(run, ready.planId, ready.priorityId, ready.credits), approvalToken: ready.token })
              }}>{ready.credits > 0 ? `Spend ${credits(ready.credits)} and run` : "Run at no charge"}</button>
              <button type="button" className={button} disabled={!!busy} onClick={() => setApproval(null)}>Back</button>
            </div>
          </div>}
          {run.evidence && <p className="text-xs">{run.evidence.resultLabel} · {run.evidence.evidenceClass}
            {" · "}{credits(run.credits ?? 0)} approved, {run.creditsUsed === null ? "charge not reported" : credits(run.creditsUsed) + " charged"}</p>}
          {top.length > 0 && <>
            <ul className="font-mono text-xs">{top.map(([bits, count]) => <li key={bits}>{bits} · {count.toLocaleString()}</li>)}</ul>
            <p className="text-xs text-muted-foreground">Open Quantum doesn&apos;t state which end of a bitstring is q[0].
              {run.result!.observedShots !== run.shots && ` It returned ${run.result!.observedShots?.toLocaleString()} of ${run.shots.toLocaleString()} shots.`}</p>
          </>}
          {run.status === "completed" && !run.result?.counts && <p>The result isn&apos;t a table of bitstring counts, so it has no measurement label.</p>}
          {raw[run.id] && <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs">{raw[run.id]}</pre>}
          {run.status === "review" && <p role="alert">Open Quantum&apos;s answer was lost, so this run may exist. It won&apos;t be sent again.</p>}
          {run.error && run.status !== "review" && <p className="text-xs">{run.error.replaceAll("_", " ").toLowerCase()}</p>}
          <div className="flex flex-wrap gap-2">
            {(run.status === "active" || run.status === "cancelling") && <button type="button" className={button} disabled={!!busy} onClick={() => one("refresh", run)}>Check progress</button>}
            {run.status === "review" && <button type="button" className={button} disabled={!!busy} onClick={() => one("reconcile", run)}>Look for it at Open Quantum</button>}
            {["preparing", "quoted", "active"].includes(run.status) && <button type="button" className={button} disabled={!!busy} onClick={() => one("cancel", run)}>
              {run.status === "active" ? "Cancel run" : "Discard"}</button>}
            {!open.includes(run.status) && <a className={button} download={"open-quantum-" + run.id + ".json"}
              href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(run, null, 2))}><Download size={14} aria-hidden /> Download record</a>}
          </div>
        </li>
      })}</ul>}
      {notice && <p role="alert">{notice}</p>}
    </div>
  )
}

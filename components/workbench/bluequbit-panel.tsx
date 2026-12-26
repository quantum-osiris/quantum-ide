"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import Link from "next/link"
import { useNativeNeon } from "@/components/neon-mode"
import { verifiedNeonScope } from "./verified-neon-scope"
import { Check, ChevronRight, Cloud, Copy, Download, ExternalLink, RefreshCw, ShieldCheck } from "lucide-react"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { verifyReceipt } from "@/lib/bluequbit/receipt"
import { jcsCanonicalize } from "@/lib/osiris/jcs"
import { prepareCircuit } from "@/lib/bluequbit/circuit"
import { sha256Hex } from "@/lib/quantum/engine"
import {
  approvalBlock, cloudRequest, confirmedCounts, failureMessage, matchingDraft,
  type CloudCommand, type CloudJob, type CloudSnapshot, type Draft, type PersonalKey, type WorkspaceScope,
} from "./bluequbit-client"

const card = "rounded-xl border border-slate-800 bg-[#0e1623] p-4"
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm font-medium text-slate-100 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
const primary = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-cyan-300 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:cursor-not-allowed disabled:opacity-45"
const input = "mt-1 block min-h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-base"
const hint = "text-xs leading-5 text-slate-400"
const formatCount = (n: number) => n.toLocaleString("en-US")
const time = (iso?: string | null) => iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString() : "Unavailable"
const cost = (n?: number | null) => n === 0 ? "$0.00" : typeof n === "number" && n > 0 ? "$" + n : "Unknown"
const pending = ["checking", "estimating", "queued", "submitting", "running", "cancelling"]
const states: Record<string, string> = {
  checking: "Testing key", verified: "Key test passed", estimating: "Getting estimate", ready: "Awaiting approval",
  queued: "Queued", submitting: "Submitting", running: "Running", cancelling: "Cancel requested",
  cancelled: "Cancelled", completed: "Result received", failed: "Failed", review: "Needs review", expired: "Expired",
}

type Editor = { source: string; shots: number; projectId: string | null; onLoadExample: () => void }
type PanelProps = {
  controller?: {open: boolean; change: (open: boolean) => void}
  triggerDisabled?: boolean
  orgId: string
  workspaceId: string
  ownerId: string | null
} & (Editor | { onLoadExample?: never })

/** Only mount the private UI while open. A change of signed-in user clears all state. */
export function BlueQubitPanel(props: PanelProps) {
  const { orgId, workspaceId, ownerId } = props
  const native = useNativeNeon()
  const editor = "source" in props ? props : null
  const [localOpen, setOpen] = useState(false)
  const open = props.controller?.open ?? localOpen
  const [changed, setChanged] = useState(false)
  const [confirmedOwner, setConfirmedOwner] = useState<string | null>(null)
  function changeOpen(next: boolean) {
    if (props.controller) props.controller.change(next)
    else setOpen(next)
    if (!next) setConfirmedOwner(null)
  }
  useEffect(() => {
    if (!open || !ownerId) return
    if (native) {
      if (!orgId || !workspaceId) return
      const controller = new AbortController()
      const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("horus-session") : null
      const verify = async () => {
        const scope = await verifiedNeonScope(ownerId, orgId, workspaceId, controller.signal).catch(() => null)
        if (controller.signal.aborted) return
        if (!scope?.canChat) setChanged(true)
        else setConfirmedOwner(ownerId)
      }
      void verify()
      channel?.addEventListener("message", verify)
      window.addEventListener("focus", verify)
      return () => {
        controller.abort()
        channel?.close()
        window.removeEventListener("focus", verify)
      }
    }
    const auth = getOsirisRealtimeClient()?.auth
    if (!auth) {
      const timer = window.setTimeout(() => setChanged(true), 0)
      return () => window.clearTimeout(timer)
    }
    const listener = auth.onAuthStateChange((_event, session) => {
      if (session?.user.id !== ownerId) setChanged(true)
      else setConfirmedOwner(ownerId)
    })
    return () => listener?.data.subscription.unsubscribe()
  }, [native, open, ownerId, orgId, workspaceId])
  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      {!props.controller && <SheetTrigger asChild>
        <button type="button" data-testid="bluequbit-cloud" disabled={props.triggerDisabled}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md border border-cyan-500/40 bg-cyan-400/10 px-2.5 text-xs font-medium text-cyan-200 hover:bg-cyan-400/20 md:min-h-8">
          <Cloud size={15} aria-hidden /> {editor ? "BlueQubit CPU" : "Personal BlueQubit account"}
          <ChevronRight size={13} aria-hidden />
        </button>
      </SheetTrigger>}
      <SheetContent className="h-dvh w-full gap-0 overflow-y-auto overscroll-contain border-slate-800 bg-[#080e18] text-slate-100 sm:max-w-[32rem] [&>button]:right-2 [&>button]:top-2 [&>button]:p-3">
        <SheetHeader className="border-b border-slate-800 p-5 pr-14">
          <SheetTitle className="flex items-center gap-2 text-lg text-white">
            <Cloud className="text-cyan-300" size={20} aria-hidden /> BlueQubit Cloud
          </SheetTitle>
          <SheetDescription className="text-sm text-slate-300">
            Personal account · CPU simulator · No hardware
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-sm sm:p-5">
          <Link href="/horus/studies#cost" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-cyan-300 hover:underline">
            HORUS studies and QPU cost preview <ChevronRight size={15} aria-hidden />
          </Link>
          {changed ? <p role="alert">The signed-in account changed. Reload to reconnect.</p>
            : !ownerId ? <p><Link className="text-cyan-300 underline" href={native ? "/?account=neon" : "/auth?next=/"} target="_blank" rel="noopener noreferrer">Sign in</Link> to manage a personal key. Your editor stays open here.</p>
            : !orgId || !workspaceId ? <p role="status">Waiting for your workspace. Refresh the page if it stays unavailable.</p>
            : confirmedOwner !== ownerId ? <p role="status">Checking the signed-in account…</p>
            : open && <CloudWorkspace ownerId={ownerId} key={[ownerId, orgId, workspaceId].join("/")} orgId={orgId} workspaceId={workspaceId}
                editor={editor ? { ...editor, onLoadExample: () => { changeOpen(false); editor.onLoadExample() } } : undefined} />}
        </div>
      </SheetContent>
    </Sheet>
  )
}

type Send = (command: CloudCommand) => Promise<void>

function CloudWorkspace({ orgId, workspaceId, ownerId, editor }: WorkspaceScope & { ownerId: string; editor?: Editor }) {
  const [state, setState] = useState<CloudSnapshot | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState("")
  const [evidence, setEvidence] = useState<{ id: string; receipt: Record<string, unknown> } | null>(null)
  const active = useRef<AbortController | null>(null)
  const writingNow = useRef(false)
  const approvalIds = useRef(new Map<string, string>())

  const send = useCallback(async (command: CloudCommand) => {
    if (active.current && (writingNow.current || command.action === "status")) return
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const timer = window.setTimeout(() => controller.abort(), 20_000)
    const writing = command.action !== "status"
    writingNow.current = writing
    if (writing) setBusy(true)
    setError("")
    try {
      const data = await cloudRequest({ orgId, workspaceId, ownerId }, command, controller.signal)
      if (controller !== active.current) return
      setState(data)
      if ("jobId" in command) setSelected(command.jobId)
      if (command.action === "receipt" && data.receipt) setEvidence({ id: command.jobId, receipt: data.receipt })
      else if (writing) setEvidence(null)
    } catch (err) {
      if (controller !== active.current) return
      setState(null)
      setEvidence(null)
      setError(err instanceof Error && err.name === "Error" ? err.message : failureMessage())
    } finally {
      window.clearTimeout(timer)
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }, [orgId, workspaceId, ownerId])

  useEffect(() => {
    const timer = window.setTimeout(() => void send({ action: "status" }), 0)
    return () => {
      window.clearTimeout(timer)
      active.current?.abort()
      active.current = null
    }
  }, [send])

  useEffect(() => {
    if (!state?.enabled) return
    const waiting = state.jobs.some(job => pending.includes(job.status))
    const timer = window.setTimeout(() => void send({ action: "status" }), waiting ? 4500 : 25_000)
    return () => window.clearTimeout(timer)
  }, [state, send])

  const refresh = <button className={button} type="button" onClick={() => void send({ action: "status" })} disabled={busy}>
    <RefreshCw size={14} aria-hidden /> Refresh
  </button>
  if (!state) return error
    ? <div className={card}><p role="alert" className="mb-3 text-amber-200">{error}</p>{refresh}</div>
    : <p role="status">Loading your private workspace…</p>
  if (!state.enabled) return (
    <div className={card}>
      <h3 className="font-medium">Cloud runs unavailable</h3>
      <p className="mt-1 mb-3 text-sm leading-6 text-slate-300">Personal BlueQubit access is disabled on this deployment. Browser simulation is available in the workbench.</p>
      {refresh}
    </div>
  )

  const { credential, online, jobs } = state
  const runs = jobs.filter(row => row.kind === "run")
  const job = runs.find(row => row.id === selected) ?? runs[0]
  const keyTest = jobs.find(row => row.kind === "test" && row.credentialVersion === credential?.version)
  const draft = editor && { sourceSha256: sha256Hex(editor.source), projectId: editor.projectId, shots: editor.shots }
  const approve = (run: CloudJob, current: Draft) => {
    if (!credential || approvalBlock(state, run, current, Date.now())) return
    const approvalId = approvalIds.current.get(run.id) ?? crypto.randomUUID()
    approvalIds.current.set(run.id, approvalId)
    void send({ action: "approve", jobId: run.id, approvalId, credentialVersion: credential.version,
      sourceSha256: current.sourceSha256, shots: current.shots })
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status" className={online ? "text-emerald-300" : "text-amber-200"}>
          {online ? "Worker online" : "Worker offline · Runs paused"}
        </span>
        {refresh}
      </div>
      <Account key={credential?.version ?? "empty"} credential={credential} test={keyTest} online={online} send={send} busy={busy} />
      {editor && draft ? (
        <Preview editor={editor} draft={draft} credential={credential} online={online} send={send} busy={busy} />
      ) : <Link className={button} href="/">Open circuit editor <ChevronRight size={16} aria-hidden /></Link>}
      <section aria-label="My BlueQubit jobs">
        <h3 className="mb-2 text-base font-semibold">My previews and runs</h3>
        {!job ? <p className={hint}>Your first preview will appear here.</p> : <>
          <label className={hint}>Recent activity
            <select value={job.id} onChange={event => { setSelected(event.target.value); setEvidence(null) }}
              className={input + " text-slate-100"}>
              {runs.map(run => <option key={run.id} value={run.id}>
                {states[run.status] ?? "Unknown"} · {run.sourceSha256?.slice(0, 8)} · {time(run.createdAt)}
              </option>)}
            </select>
          </label>
          <RunCard key={job.id} job={job} state={state} draft={draft} onApprove={approve} send={send} busy={busy}
            receipt={evidence?.id === job.id ? evidence.receipt : undefined} />
        </>}
      </section>
    </>
  )
}

function Account({ credential, test, online, busy, send }: {
  credential: PersonalKey | null; test?: CloudJob; online: boolean; busy: boolean; send: Send
}) {
  const [remove, setRemove] = useState(false)
  const [message, setMessage] = useState("")
  const secure = typeof window !== "undefined" && window.location.protocol === "https:"
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const label = String(fields.get("label") ?? "").trim()
    const apiKey = String(fields.get("apiKey") ?? "").trim()
    form.reset()
    if (!secure || busy || !apiKey || !label) {
      setMessage("Enter an alias and key over HTTPS.")
      return
    }
    setMessage("")
    void send({ action: "save", apiKey, label, expectedVersion: credential?.version ?? null })
  }
  return (
    <section className={card} aria-label="Personal BlueQubit key">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Personal account</h3>
        {credential && <span className={credential.verifiedAt ? "text-xs text-emerald-300" : "text-xs text-amber-200"}>
          {credential.verifiedAt ? "Connection verified" : "Key saved"}
        </span>}
      </div>
      {credential && <>
        <p className="mt-3 break-words font-medium text-cyan-200">{credential.label}</p>
        <p className={hint}>Fingerprint {credential.fingerprint} · Version {credential.version.slice(0, 8)}</p>
        {credential.verifiedAt && <p className={hint}>Last verified {time(credential.verifiedAt)}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy || !online || test?.status === "checking"}
            onClick={() => void send({ action: "test", jobId: crypto.randomUUID(), credentialVersion: credential.version })}>
            <ShieldCheck size={16} aria-hidden />{test?.status === "checking" ? "Testing…" : "Test connection"}
          </button>
          <button type="button" className={button} disabled={busy} onClick={() => setRemove(!remove)}>{remove ? "Keep key" : "Disconnect"}</button>
        </div>
        {remove && <div className="mt-3 rounded-lg border border-amber-800 p-3">
          <p className="mb-2 text-amber-100">Remove the stored personal key? To revoke it at BlueQubit, visit your provider account.</p>
          <button type="button" className={button} disabled={busy}
            onClick={() => void send({ action: "disconnect", credentialVersion: credential.version })}>Confirm disconnect</button>
        </div>}
        <p className={hint + " mt-2"}>Test connection checks access without submitting a circuit.</p>
        {test?.status === "failed" && <p role="alert" className="mt-2 text-amber-200">{failureMessage(test.error)}</p>}
      </>}
      <details open={!credential} className="mt-3">
        <summary className="cursor-pointer py-2 font-medium text-cyan-300">{credential ? "Rotate personal key" : "Connect your own account"}</summary>
        <p className={hint}>
          Your personal key is encrypted for this workspace. The private worker retrieves it to contact BlueQubit.
          Organization keys stay separate. <Link className="text-cyan-300 underline" href="/privacy" target="_blank" rel="noopener noreferrer">Privacy</Link>
        </p>
        {!secure ? <p className="mt-2 text-amber-200">Use HTTPS to save a personal key.</p> :
          <form onSubmit={save} autoComplete="off" className="mt-3 space-y-3">
            <label className="block">Account alias
              <input className={input} name="label" defaultValue={credential?.label ?? "My BlueQubit"} required maxLength={48} autoComplete="off" />
            </label>
            <label className="block">Personal API key
              <input type="password" className={input} name="apiKey" autoComplete="off" autoCorrect="off" autoCapitalize="none"
                spellCheck={false} required minLength={8} maxLength={4096} placeholder="Paste a fresh key" />
            </label>
            {message && <p role="alert" className="text-amber-200">{message}</p>}
            <button type="submit" className={primary} disabled={busy}>{credential ? "Replace key" : "Save personal key"}</button>
          </form>}
      </details>
    </section>
  )
}

function Preview({ editor, draft, credential, online, busy, send }: {
  editor: Editor; draft: Draft; credential: PersonalKey | null; online: boolean; busy: boolean; send: Send
}) {
  const selection = useRef<{ key: string; id: string } | null>(null)
  let problem = ""
  let qubits = 0
  try {
    qubits = prepareCircuit(editor.source).ir.qubits
  } catch (error) {
    problem = error instanceof Error ? error.message : "Unsupported circuit."
  }
  const canPreview = !problem && online && credential?.verifiedAt && draft.shots > 0 && draft.shots <= 4096
  async function preview() {
    if (!canPreview || !credential || busy) return
    const key = [credential.version, draft.sourceSha256, draft.projectId, draft.shots].join("/")
    if (selection.current?.key !== key) selection.current = { key, id: crypto.randomUUID() }
    await send({ ...draft, action: "preview", jobId: selection.current.id, credentialVersion: credential.version, source: editor.source })
    selection.current = null
  }
  return (
    <section className={card} aria-label="Preview current circuit">
      <div className="flex flex-wrap justify-between gap-2">
        <h3 className="font-semibold">Current circuit</h3>
        <span className="font-mono text-xs text-cyan-200">{draft.sourceSha256.slice(0, 12)}</span>
      </div>
      {problem ? <p className="mt-2 text-amber-200">{problem}</p> :
        <p className="mt-2">{qubits} qubits · {formatCount(draft.shots)} shots · Ideal CPU</p>}
      <p className={hint + " my-2"}>
        Preview stores the current editor snapshot in your private run history and sends the compiled circuit to BlueQubit for an estimate.
        Browser noise and seed settings do not apply. Saved projects must belong to you in this workspace.
      </p>
      {!credential?.verifiedAt && <p className="mb-2 text-xs text-amber-200">Verify your personal key before previewing.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={primary} type="button" disabled={busy || !canPreview} onClick={() => void preview()}>Preview cost</button>
        <button type="button" className={button} disabled={busy} onClick={editor.onLoadExample}>Load 3-qubit example</button>
      </div>
    </section>
  )
}

function RunCard({ job, state, draft, onApprove, send, busy, receipt }: {
  job: CloudJob; state: CloudSnapshot; draft?: Draft; onApprove: (job: CloudJob, draft: Draft) => void
  send: Send; busy: boolean; receipt?: Record<string, unknown>
}) {
  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (job.status !== "ready") return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [job.status])
  const account = state.credential?.version === job.credentialVersion ? state.credential.label : "Previous personal key"
  const stale = draft && !matchingDraft(job, draft)
  const counts = confirmedCounts(job)
  const blocked = draft ? approvalBlock(state,job,draft,now) : "Open this revision in the editor to approve it."
  return (
    <article className={card + " mt-3 space-y-3"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="break-all font-semibold">{account}</h4>
        <span role="status" className={counts ? "text-emerald-300" : "text-cyan-200"}>
          {counts ? "Cloud job completed" : states[job.status] ?? "Status unavailable"}
        </span>
      </div>
      {stale && <p className="text-xs text-amber-200">Saved snapshot differs from the editor.</p>}
      <div className="grid grid-cols-2 gap-3 rounded-lg bg-slate-950/60 p-3">
        <div><p className={hint}>Target</p>BlueQubit CPU</div>
        <div><p className={hint}>Readout</p>Bitstring counts</div>
        <div><p className={hint}>Qubits · shots</p>{job.qubits} · {formatCount(job.shots ?? 0)}</div>
        <div><p className={hint}>Estimate · USD</p>{cost(job.estimatedCostUsd)}</div>
      </div>
      <p className={hint}>Source SHA-256 <span className="block break-all font-mono text-slate-300">{job.sourceSha256}</span></p>
      {job.status === "ready" && <>
        <p className={hint}>Budget $0.00 · Expires {time(job.expiresAt)}. Approval sends the frozen circuit and shot request to your personal BlueQubit account once.</p>
        {blocked && <p className="text-amber-200">{blocked}</p>}
        <button type="button" className={primary} disabled={busy || Boolean(blocked)}
          onClick={() => { if (!blocked && draft) onApprove(job, draft) }}>Approve one run</button>
      </>}
      {job.providerJobId && <div>
        <p className={hint}>Provider job ID</p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 break-all text-xs">{job.providerJobId}</code>
          <button className={button} type="button" aria-label="Copy provider job ID" onClick={async () => {
            try { await navigator.clipboard.writeText(job.providerJobId!); setCopied(true) } catch { setCopied(false) }
          }}>{copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}{copied ? "Copied" : "Copy"}</button>
        </div>
        <a className="inline-flex items-center gap-1 py-2 text-xs text-cyan-300 underline" href="https://app.bluequbit.io/" target="_blank" rel="noopener noreferrer">
          Match this ID in your BlueQubit jobs <ExternalLink size={13} aria-hidden />
        </a>
      </div>}
      {job.status === "review" && <p className="text-amber-200">Provider outcome uncertain. Check your BlueQubit account before any new submission.</p>}
      {job.status === "failed" && <p className="text-amber-200">{failureMessage(job.error)}</p>}
      {job.status === "completed" && !counts && <p role="alert" className="text-amber-200">Result incomplete or inconsistent. Evidence withheld.</p>}
      {counts && job.result && <Results counts={counts} job={job} receipt={receipt} busy={busy} send={send} />}
      {["estimating", "ready", "queued", "running"].includes(job.status) &&
        <button type="button" className={button} disabled={busy} onClick={() => void send({ action: "cancel", jobId: job.id })}>
          {job.status === "estimating" || job.status === "ready" ? "Cancel preview" : "Request cancellation"}
        </button>}
    </article>
  )
}

function Results({ job, counts, receipt, send, busy }: {
  job: CloudJob; counts: Record<string, number>; receipt?: Record<string, unknown>; send: Send; busy: boolean
}) {
  const rows = Object.entries(counts).sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const total = rows.reduce((sum, [, value]) => sum + value, 0)
  const bound = receipt?.job as {jobId?: string; providerJobId?: string; credentialVersion?: string} | undefined
  const frozen = receipt?.frozen as {sourceSha256?: string} | undefined
  const verified = receipt && verifyReceipt(receipt) && bound?.jobId === job.id && bound.providerJobId === job.providerJobId &&
    bound.credentialVersion === job.credentialVersion && frozen?.sourceSha256 === job.sourceSha256 &&
    jcsCanonicalize(receipt.result) === jcsCanonicalize(job.result)
  function download() {
    if (!verified) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(receipt,null,2)], { type: "application/json" }))
    const link = document.createElement("a")
    link.href = url
    link.download = "bluequbit-" + job.id + ".json"
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <section aria-label="CPU results" className="space-y-3 border-t border-slate-800 pt-3">
      <div className="flex flex-wrap justify-between gap-2">
        <span>{formatCount(total)} / {formatCount(job.shots ?? 0)} shots</span>
        <span className="text-slate-300">{cost(job.result?.costUsd)} actual · {job.result?.runtimeSeconds == null ? "Runtime unknown" : job.result.runtimeSeconds + " s"}</span>
      </div>
      <p className={hint}>CPU simulation · Highest classical bit first</p>
      <div className="max-h-56 space-y-2 overflow-y-auto pr-1" tabIndex={0} role="group" aria-label="Observed counts">
        {rows.map(([bits,n]) => (
          <div key={bits} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-1 font-mono text-xs">
            <span>{bits}</span>
            <span className="block h-2 overflow-hidden rounded-full bg-slate-800">
              <span className="block h-full rounded-full bg-cyan-300" style={{width: (100*n/total) + "%"}} />
            </span>
            <span className="text-right">{formatCount(n)}</span>
          </div>
        ))}
      </div>
      {verified && receipt ? <>
        <p className="text-emerald-300">Receipt integrity checked offline</p>
        <p className={receipt.agreement === "FAIL" ? "text-amber-200" : "text-slate-200"}>Ideal distribution · {String(receipt.agreement)}</p>
        <p className={hint}>Integrity alone cannot establish provider origin. The private export includes your frozen source and full counts.</p>
        <button className={button} type="button" onClick={download}><Download size={14} aria-hidden />Download receipt</button>
      </> : <>
        {receipt && <p role="alert" className="text-amber-200">The receipt did not match this run. Export withheld.</p>}
        <button className={button} type="button" disabled={busy} onClick={() => void send({ action: "receipt", jobId: job.id })}>
          Check receipt and agreement
        </button>
      </>}
    </section>
  )
}

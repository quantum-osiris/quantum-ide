"use client"

import { useEffect, useRef, useState } from "react"
import { Cpu, Download, ExternalLink, RefreshCw, ShieldCheck, X } from "lucide-react"
import { OpenQuantumRuns } from "./open-quantum-runs"
import type { BackendInventory } from "@/lib/horus/backends"
import type { HorusIdentity } from "@/lib/neon/horus-access"
import { sha256Hex } from "@/lib/quantum/engine"
import { jcsSha256Hex } from "@/lib/osiris/jcs"

type Props = {
  identity: Omit<HorusIdentity, "actor"> | null
  source: string; qasm: string; shots: number; onClose: () => void; onSignIn: () => void
}
type Provider = BackendInventory["providers"][number]
type Review = { reviewSha256: string; target: string; sourceSha256: string; qasmSha256: string; shots: number }
const endpoint = "/api/horus/backends"
const button = "inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-md border border-input bg-card px-3 text-sm font-medium hover:bg-muted disabled:opacity-50"
const descriptions = {
  ibm_quantum: "Physical QPU catalog. A connection check lists matching devices in your IBM cloud instance.",
  bluequbit: "Personal CPU simulator. A connection check reads the jobs endpoint and discards the response details.",
  open_quantum: "SDK connection. Authenticate and count QPU and simulator classes on the first catalog page.",
}
const states = { present: "Key configured", missing: "Setup required", restricted: "Restricted" }

export function HorusBackends({ identity, source, qasm, shots, onClose, onSignIn }: Props) {
  const { owner, orgId, workspaceId, role } = identity ?? {}
  const dialog = useRef<HTMLDialogElement>(null)
  const [version, setVersion] = useState(0)
  const [inventory, setInventory] = useState<BackendInventory | null>(null)
  const [status, setStatus] = useState("Checking workspace access…")
  const [checking, setChecking] = useState("")
  const [results, setResults] = useState<Record<string, string>>({})
  const [target, setTarget] = useState("")
  const [review, setReview] = useState<Review | null>(null)
  const [notice, setNotice] = useState("")
  const pending = useRef<AbortController | null>(null)

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    if (!owner || !orgId || !workspaceId || !role) return
    const controller = new AbortController()
    const query = new URLSearchParams({ orgId, workspaceId })
    fetch(endpoint + "?" + query, { cache: "no-store", redirect: "error", signal: controller.signal })
      .then(async response => {
        if (controller.signal.aborted) return
        if (!response.ok) {
          setStatus(response.status === 401 ? "Sign in to view your workspace connections." :
            response.status === 403 ? "Ask an administrator for workspace access." :
            "Workspace connections are unavailable. Check your Neon sign-in and server configuration.")
          return
        }
        const data: BackendInventory = await response.json()
        if (data.schema !== "horus.backends/1" || !Array.isArray(data.providers)) throw Error()
        if (controller.signal.aborted) return
        if (data.scope?.owner !== owner || data.scope.orgId !== orgId || data.scope.workspaceId !== workspaceId
            || data.role !== role) {
          setStatus("Workspace access changed. Open your account to refresh it.")
          return
        }
        setInventory(data)
        setTarget(data.providers.find(p => p.targets.length)?.targets[0] ?? "")
        setStatus("Workspace role · " + data.role)
      })
      .catch(() => { if (!controller.signal.aborted) setStatus("Could not load connections. Try again.") })
    return () => { controller.abort(); pending.current?.abort() }
  }, [version, owner, orgId, workspaceId, role])

  function refresh() {
    pending.current?.abort()
    setChecking("")
    setInventory(null)
    setResults({})
    setReview(null)
    setNotice("")
    setStatus("Checking workspace access…")
    setVersion(value => value + 1)
  }

  const sourceSha256 = sha256Hex(source), qasmSha256 = sha256Hex(qasm)
  const selected = inventory?.providers.find(p => p.targets.some(t => t === target))
  const current = review && review.target === target && review.sourceSha256 === sourceSha256
    && review.qasmSha256 === qasmSha256 && review.shots === shots ? review : null

  async function request(action: "check" | "review", provider: Provider) {
    if (!inventory || checking) return
    const { owner, orgId, workspaceId } = inventory.scope
    const body = { action, provider: provider.id, owner, orgId, workspaceId,
      ...(action === "review" ? { target, shots, sourceSha256, qasmSha256 } : {}) }
    const controller = new AbortController()
    pending.current = controller
    setChecking(action === "check" ? provider.id : "review")
    setNotice("")
    if (action === "review") setReview(null)
    try {
      const response = await fetch(endpoint, {
        method: "POST", cache: "no-store", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      })
      if (response.status === 401 || response.status === 403) { refresh(); return }
      if (!response.ok) throw Error()
      const data = await response.json()
      if (controller.signal.aborted) return
      if (action === "review") {
        const draft = { schema: "horus.backend-review/1", scope: inventory.scope, stage: "REVIEW_ONLY",
          provider: provider.id, target, shots, sourceSha256, qasmSha256,
          submitted: false, hardware: false, executionEnabled: false }
        if (data.reviewSha256 !== jcsSha256Hex(draft)) throw Error()
        setReview({ ...draft, reviewSha256: data.reviewSha256 })
      } else {
        if (data.provider !== provider.id || data.connectionChecked !== true) throw Error()
        const info = provider.id === "open_quantum"
          ? " · First page · QPU classes " + data.counts.qpu + " · Simulators " + data.counts.simulator
            + " · Other " + data.counts.other + " · Online and accepting jobs " + data.counts.onlineAndAccepting
          : provider.id === "ibm_quantum" ? " · " + (data.listedTargets.join(", ") || "No catalog matches") : ""
        setResults(old => ({ ...old, [provider.id]: "API responded at " + new Date(data.checkedAt).toLocaleTimeString() + info }))
      }
    } catch {
      if (controller.signal.aborted) return
      if (action === "check") setResults(old => ({ ...old, [provider.id]: "Check failed. Verify the account and try again." }))
      else setNotice("Could not prepare a review. Refresh workspace access and try again.")
    } finally {
      if (pending.current === controller) setChecking("")
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="horus-backends-title" onCancel={event => { event.preventDefault(); onClose() }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[min(94vw,40rem)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/50">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-card p-3 sm:p-4">
        <Cpu aria-hidden size={20} className="hidden text-primary sm:block" />
        <h2 id="horus-backends-title" className="grow text-base font-semibold">Quantum backends</h2>
        {identity && <button type="button" className={button} onClick={refresh} aria-label="Refresh workspace access"><RefreshCw aria-hidden size={16} /></button>}
        <button type="button" className={button} onClick={onClose} aria-label="Close backends"><X aria-hidden size={18} /></button>
      </header>
      <div className="space-y-4 p-3 text-sm sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="font-medium">{identity ? status : "Sign in to view your workspace connections."}</p>
          {!inventory && <button type="button" className={button} onClick={onSignIn}>{identity ? "Open account" : "Sign in"}</button>}
        </div>
        <p className="flex gap-2 text-muted-foreground"><ShieldCheck aria-hidden size={18} className="shrink-0 text-primary" />
          Checks read provider metadata only. The one thing you can submit here is an Open Quantum run, after you approve its exact quote.</p>
        <div className="divide-y divide-border rounded-lg border border-border">
          {(["ibm_quantum", "bluequbit", "open_quantum"] as const).map((id, index) => {
            const provider = inventory?.providers.find(item => item.id === id)
            return <section key={id} className="space-y-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{["IBM Quantum", "BlueQubit", "Open Quantum"][index]}</h3>
                <span className="rounded bg-muted px-2 py-1 text-xs">{provider ? states[provider.status] : "Unchecked"}</span>
              </div>
              <p className="text-muted-foreground">{descriptions[id]}</p>
              {provider?.canCheck && <button type="button" className={button} disabled={!!checking}
                onClick={() => request("check", provider)}>{checking === id ? "Checking…" : "Check " + provider.name}</button>}
              {provider?.status === "present" && !provider.canCheck && <p>Connection checks are disabled on this server.</p>}
              <p role="status" className="text-xs text-primary">{results[id]}</p>
              {id === "open_quantum" && inventory && provider?.status === "present" &&
                <OpenQuantumRuns scope={inventory.scope} source={source} shots={shots} />}
            </section>
          })}
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold text-primary">Set up provider access</summary>
          <p className="my-2 text-muted-foreground">Ask your administrator to enable checks and bind your IBM Cloud or BlueQubit key
            to this Neon workspace. For Open Quantum, create an SDK key in the provider portal. Keep all keys in server-side secret storage.</p>
          <div className="flex flex-wrap gap-2">
            {inventory && <button type="button" className={button} onClick={onSignIn}>View workspace IDs</button>}
            <a href="https://www.openquantum.com/settings/keys" target="_blank" rel="noopener noreferrer" className={button}>Open Quantum SDK keys <ExternalLink aria-hidden size={14} /></a>
          </div>
        </details>
        {inventory && <section className="space-y-3 border-t border-border pt-3">
          <h3 className="font-semibold">Prepare a review</h3>
          {!inventory.canReview ? <p>Owners, admins and operators can prepare reviews.</p> :
            !qasm.trim() || !source.trim() ? <p>Compile a circuit in Workbench first.</p> :
            !Number.isSafeInteger(shots) || shots < 1 || shots > 4096 ? <p>Choose 1–4,096 shots in Workbench.</p> :
              <>
                <p className="text-muted-foreground">Includes your workspace and account IDs, source and OpenQASM hashes, target and {shots.toLocaleString()} shots. No circuit text leaves the editor.</p>
                <div className="flex flex-wrap gap-2">
                  <select className={button + " min-w-0 max-sm:w-full max-sm:px-1"} value={target} aria-label="Review target" disabled={!!checking}
                    onChange={e => { setTarget(e.target.value); setReview(null); setNotice("") }}>
                    {inventory.providers.map(p => p.targets.map(name => <option key={name} value={name}>{p.name} · {name}</option>))}
                  </select>
                  <button type="button" disabled={!!checking || !selected} onClick={() => selected && request("review", selected)}
                    className="min-h-11 rounded-md bg-primary px-3 font-medium text-primary-foreground disabled:opacity-50">
                    {checking === "review" ? "Preparing…" : "Prepare review"}
                  </button>
                </div>
                {current && <div className="space-y-2 rounded-lg bg-muted p-3">
                  <a className={button} href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(current, null, 2))} download="backend-review.json">
                    <Download size={14} aria-hidden /> Download review</a>
                  <p role="status" className="text-xs">Review only. Nothing submitted. Check the file locally with</p>
                  <code className="block break-all text-xs">horus backends --inspect backend-review.json</code>
                </div>}
                {notice && <p role="alert">{notice}</p>}
              </>}
        </section>}
      </div>
    </dialog>
  )
}

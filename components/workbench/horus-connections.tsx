"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowDownToLine, CloudUpload, RefreshCw, X } from "lucide-react"
import { sha256Hex } from "@/lib/quantum/engine"
import type { StarterCircuitFile } from "./workbench-catalog"
import { artifact, type Artifact } from "@/lib/horus/artifact"

type Entry = { id: string; title: string; detail: string; created: string; sha: string }
type Props = {
  mode: "drive" | "vercel"; filename: string; source: string
  onClose: () => void; onSignIn: () => void; onImport: (file: StarterCircuitFile) => boolean
}

const action = "inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50"

export function HorusConnections({ mode, filename, source, onClose, onSignIn, onImport }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [review, setReview] = useState<Artifact | null>(null)
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(false)
  const [upload, setUpload] = useState(false)
  const [scope, setScope] = useState("")
  const controller = useRef<AbortController | null>(null)
  const drive = mode === "drive"
  const sha = sha256Hex(source)
  const draft = artifact.safeParse({ filename, source, sha, evidence: "[ASSERTED]" })

  async function call(tool: string, input: object = {}) {
    controller.current?.abort()
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setNotice("")
    try {
      const res = await fetch("/api/horus/integrations", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tool, input }), cache: "no-store", signal: request.signal,
      })
      if (request.signal.aborted) return
      if (!res.ok) {
        if ([401, 403, 503].includes(res.status)) {
          setEntries([])
          setConnected(false)
          setReview(null)
        }
        setNotice(res.status === 401 ? "Sign in to your Neon workspace to continue." :
          res.status === 403 ? "Access denied for this workspace or role." :
          res.status === 503 ? "Connection unavailable. Check Neon membership and the server integration settings." :
          "Request failed. Refresh the list before retrying.")
        return
      }
      const data = await res.json()
      if (request.signal.aborted) return
      if (data.entries) {
        setEntries(data.entries)
        setScope(data.scope)
        setUpload(data.upload === true)
        setConnected(true)
        if (data.entries.length === 0) setNotice(drive ? "No HORUS snapshots in this folder yet." : "No deployments found.")
      } else if (data.artifact) {
        const item = artifact.parse(data.artifact)
        if (sha256Hex(item.source) !== item.sha) throw Error()
        setReview(item)
      } else {
        setNotice("Drive snapshot saved. Refresh to view the new version.")
      }
    } catch {
      if (!request.signal.aborted) setNotice("Could not verify the response. Refresh before retrying.")
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }

  useEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => { controller.current?.abort(); dialog.close() }
  }, [])

  return (
    <dialog ref={modal} onCancel={onClose} aria-labelledby="integration-title"
      className="m-auto max-h-[90dvh] w-[min(32rem,94vw)] space-y-4 overflow-auto rounded-xl border border-border bg-card p-5 text-sm text-foreground shadow-lg backdrop:bg-black/40">
      <div className="flex items-center justify-between gap-2">
        <h2 id="integration-title" className="text-lg font-semibold">{drive ? "Drive research artifacts" : "Vercel deployments"}</h2>
        <button type="button" aria-label="Close integration" onClick={onClose} className="rounded p-2 hover:bg-muted"><X className="size-4" /></button>
      </div>
      <p className="text-muted-foreground">{drive
        ? "Save a new copy of the active file in your configured folder. Existing files stay intact. Anyone with folder access may see this copy."
        : "Inspect the latest preview and production builds for the linked Vercel project. Read-only."}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={action} disabled={busy} onClick={() => { setReview(null); void call(mode + "-list") }}>
          <RefreshCw className="size-4" />{connected ? "Refresh" : drive ? "List snapshots" : "Check status"}
        </button>
        <button type="button" className={action} onClick={onSignIn}>Workspace access</button>
      </div>
      {connected && drive && upload && <section className="space-y-2 rounded-lg border p-3">
        <p className="break-all font-mono text-xs">[ASSERTED] {filename} · {sha.slice(0, 12)}…</p>
        {draft.success ? <details>
          <summary className="cursor-pointer text-primary">Review file for upload</summary>
          <pre className="my-2 max-h-48 overflow-auto whitespace-pre-wrap break-all bg-muted p-2 text-xs">{source}</pre>
          <button type="button" className={action + " bg-primary! text-primary-foreground"} disabled={busy}
            onClick={() => void call("drive-create", { scope, artifact: draft.data, confirm: sha })}>
            <CloudUpload className="size-4" />Upload this snapshot</button>
        </details> : <p>Choose a small, nonempty source file free of credentials.</p>}
      </section>}
      <p role="status" className="text-xs text-muted-foreground">{busy ? "Checking connection…" : notice}</p>
      {review && <section className="space-y-2 rounded-lg border p-3">
        <p className="break-all font-mono text-xs">[ASSERTED] {review.filename} · {review.sha.slice(0, 12)}…</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all bg-muted p-2 text-xs">{review.source}</pre>
        <button type="button" className={action} disabled={busy} onClick={() => {
          if (onImport({ id: "drive-" + review.sha.slice(0,12), title: review.filename, filename: review.filename,
            language: review.filename.endsWith(".qasm") ? "openqasm" : "dna-lang", source: review.source,
            qubits: 0, subtitle: "Drive snapshot" })) onClose()
        }}>Open as local project</button>
      </section>}
      <ul className="divide-y divide-border">
        {entries.map(item => <li className="flex items-center justify-between gap-2 py-3" key={item.id}>
          <div className="min-w-0">
            <strong className="block break-all">{item.title}</strong>
            <p className="break-words text-xs text-muted-foreground">{item.detail} · {item.created}</p>
            <code className="text-xs">{item.sha.slice(0, 12)}</code>
          </div>
          {drive && <button type="button" className={action} disabled={busy} onClick={() => {
            setReview(null)
            void call("drive-read", { scope, id: item.id, sha: item.sha })
          }}><ArrowDownToLine className="size-4" />Review</button>}
        </li>)}
      </ul>
    </dialog>
  )
}

"use client"

/** OSIRIS Notebook. Every cell result shown here came from the local OSIRIS service: the dnalang
 *  compiler and the Aer simulator, run on one cell of a *stored* notebook revision, with a receipt.
 *  Nothing on this page is simulated in the browser, and no metric is shown that OSIRIS did not return.
 *  Notebooks are project files (`notebooks/*.dnanb`) in the same store as the DNA-Lang editor. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  ArrowDown, ArrowUp, BookOpen, Copy, Download, FileCode2, FolderPlus, ListChecks, Play, Plus, Redo2, RefreshCw,
  Save, Search, Sparkles, Trash2, Type, Undo2, Upload,
} from "lucide-react"
import { highlightDnaLang } from "@/lib/osiris/highlight"
import { BELL_TEMPLATE, MAX_FILE_BYTES, acceptProposal, countsView, diagnosticsOf, utf8Bytes, type RunState, type StoredFile } from "@/lib/osiris/editor-model"
import {
  NOTEBOOK_EXT, buildNotebookAssistContext, commit, compareCounts, deleteCell, describeCellExecutionKind, duplicateCell, editCell, history,
  insertCell, isNotebookPath, isRunnableDnaLang, moveCell, newNotebook, notebookPath, parseNotebook, parseNotebookAssistResponse, redo, runPlan, runsByCell,
  searchCells, serialize, setCellType, spanTokens, undo,
  type Cell, type CellRun, type History, type NotebookProposalFailure, type ValidatedNotebookProposal,
} from "@/lib/osiris/notebook-model"
import { DiagnosticsPanel, ModelLine, ProposalDiff, ReceiptPanel, RunPanel, Section, runBadgeClass, runStateText, type RunView } from "../ide-platform/editor/panels"

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {})

interface ApiOk extends Rec { ok: true }
interface ApiFail { ok: false; status: number; kind: string; error: string }
async function api(action: string | null, payload: Rec = {}, timeoutMs = 0): Promise<ApiOk | ApiFail> {
  const ctl = new AbortController()
  const timer = timeoutMs ? setTimeout(() => ctl.abort(), timeoutMs) : null
  try {
    const res = await fetch("/api/osiris/editor", action === null ? { cache: "no-store", signal: ctl.signal } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...payload }), cache: "no-store", signal: ctl.signal,
    })
    const data = rec(await res.json().catch(() => null))
    if (res.ok && data.ok === true) return data as ApiOk
    return { ok: false, status: res.status, kind: typeof data.kind === "string" ? data.kind : "ERROR", error: typeof data.error === "string" ? data.error : `Request failed (HTTP ${res.status}).` }
  } catch {
    if (ctl.signal.aborted) return { ok: false, status: 0, kind: "TIMEOUT", error: `No answer from the notebook's web server within ${Math.round(timeoutMs / 1000)} s.` }
    return { ok: false, status: 0, kind: "NETWORK", error: "This page could not reach the notebook's web server." }
  } finally { if (timer) clearTimeout(timer) }
}

/** Diagnostics for the run path, kept in this tab only (window.__osirisNotebookTrace, last 1000 events).
 * Identifiers, revisions, states and timings only: never cell text, tokens, cookies or sign-in codes. */
type TraceEvent = Record<string, string | number | boolean | null>
// Only these fields are recorded; anything else passed to trace() is dropped, so free text
// (an error message can echo cell text or a credential) never reaches the trace.
const TRACE_FIELDS = new Set(["act", "base", "cell", "cells", "errorType", "file", "http", "kind", "ok", "phase", "reason", "receipt", "revision", "run", "state", "status", "sv", "via"])
function trace(ev: string, data: TraceEvent = {}) {
  try {
    const w = window as unknown as { __osirisNotebookTrace?: TraceEvent[] }
    const t = (w.__osirisNotebookTrace ??= [])
    const safe = Object.fromEntries(Object.entries(data).filter(([key]) => TRACE_FIELDS.has(key))) as TraceEvent
    t.push({ t: Math.round(performance.now()), ev, ...safe })
    if (t.length > 1000) t.splice(0, t.length - 1000)
  } catch { /* diagnostics must never break the page */ }
}
let actSeq = 0
const SAVE_TIMEOUT_MS = 30_000
const RUN_TIMEOUT_MS = 150_000   // the web server gives Quantum Agent Lab 120 s
const ASSIST_TIMEOUT_MS = 120_000

async function sha256Hex(text: string): Promise<string | null> {
  try {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("")
  } catch { return null }
}

const storedFile = (row: Rec): StoredFile => ({ id: String(row.id), projectId: String(row.project_id), path: String(row.path), revision: Number(row.revision), contentSha256: String(row.content_sha256) })

const KEYWORDS = new Set(["organism", "meta", "gene", "on", "genome", "fitness", "wait", "echo", "cleave", "barrier", "dna", "metrics", "true", "false"])
const GATES = new Set(["helix", "bond", "twist", "fold", "splice", "h", "x", "y", "z", "s", "t", "sx", "rx", "ry", "rz", "cx", "cz", "swap"])
const paint = (code: string) => highlightDnaLang(code, {
  word: (w) => (KEYWORDS.has(w.toLowerCase()) ? "text-primary font-medium" : GATES.has(w) ? "text-secondary" : undefined),
  string: "text-chart-5", comment: "text-muted-foreground italic", number: "text-chart-4",
})

/** Small, safe Markdown subset rendered as React elements (no HTML is ever injected). */
function Markdown({ source }: { source: string }) {
  const inline = (t: string, k: string) => t.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith("`") && p.endsWith("`") && p.length > 1 ? <code key={`${k}${i}`} className="rounded bg-muted px-1 font-mono text-xs">{p.slice(1, -1)}</code>
      : p.startsWith("**") && p.endsWith("**") && p.length > 3 ? <strong key={`${k}${i}`}>{p.slice(2, -2)}</strong> : p)
  const out: React.ReactNode[] = []
  const lines = source.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.startsWith("```")) {
      const body: string[] = []
      while (++i < lines.length && !lines[i].startsWith("```")) body.push(lines[i])
      out.push(<pre key={i} className="my-2 overflow-auto rounded bg-muted/40 p-2 font-mono text-xs">{body.join("\n")}</pre>)
    } else if (/^#{1,3} /.test(l)) {
      const level = l.indexOf(" "), t = l.slice(level + 1)
      out.push(level === 1 ? <h2 key={i} className="mt-2 text-lg font-semibold">{inline(t, `h${i}`)}</h2> : level === 2 ? <h3 key={i} className="mt-2 font-semibold">{inline(t, `h${i}`)}</h3> : <h4 key={i} className="mt-1 text-sm font-semibold">{inline(t, `h${i}`)}</h4>)
    } else if (/^[-*] /.test(l)) {
      out.push(<li key={i} className="ml-5 list-disc text-sm">{inline(l.slice(2), `l${i}`)}</li>)
    } else if (l.trim()) {
      out.push(<p key={i} className="text-sm leading-relaxed">{inline(l, `p${i}`)}</p>)
    }
  }
  return <div className="space-y-1">{out.length ? out : <p className="text-sm text-muted-foreground">Empty text cell.</p>}</div>
}

// phase refines state for the notebook: saving (before submission), submitted (request sent; OSIRIS is running it or
// it is waiting for the simulator; this page cannot tell which), unknown (the request may or may not have run).
type RunPhase = "saving" | "submitted" | "unknown" | null
interface CellRunState { state: RunState; result: unknown | null; message: string | null; source: string; phase?: RunPhase; act?: string; at?: string }
const PHASE_TEXT: Record<Exclude<RunPhase, null>, string> = { saving: "Saving before run", submitted: "Submitted", unknown: "Outcome unknown" }
interface Open { file: StoredFile; storedText: string }
type SaveState = { kind: "saved" | "unsaved" | "saving" | "error"; message?: string } | { kind: "conflict"; currentRevision: number }
interface LogLine { at: string; who: "client" | "osiris"; text: string; level: "info" | "error" }

const SAVE_TEXT: Record<string, string> = { saved: "Saved", unsaved: "Unsaved changes", saving: "Saving…", error: "Save failed", conflict: "Conflict: saved elsewhere" }

export default function OsirisNotebook() {
  const [conn, setConn] = useState<{ state: "checking" | "connected" | "unavailable"; message: string; cause?: "web" | "osiris" }>({ state: "checking", message: "Checking the Quantum Agent Lab service…" })
  const [runNotice, setRunNotice] = useState<string | null>(null)
  const [refusedFor, setRefusedFor] = useState<string[]>([])   // cells whose Run was pressed while another run was open
  const runningRef = useRef(false)
  const [info, setInfo] = useState<Rec | null>(null)
  const [user, setUser] = useState<{ id: string; email: string | null } | null>(null)
  const [auth, setAuth] = useState({ email: "", code: "", step: "email" as "email" | "code", message: "" })
  const [projects, setProjects] = useState<Rec[]>([])
  const [projectId, setProjectId] = useState<string | null>(null)
  const [files, setFiles] = useState<StoredFile[]>([])
  const [open, setOpen] = useState<Open | null>(null)
  const [hist, setHist] = useState<History | null>(null)
  const [saveState, setSaveState] = useState<SaveState>({ kind: "saved" })
  const [cellRuns, setCellRuns] = useState<Record<string, CellRunState>>({})
  const [receipts, setReceipts] = useState<{ byCell: Map<string, CellRun[]>; chainValid: boolean | null }>({ byCell: new Map(), chainValid: null })
  const [compiles, setCompiles] = useState<Record<string, { result: unknown; source: string }>>({})
  const [cellSha, setCellSha] = useState<Record<string, string | null>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [contextCells, setContextCells] = useState<Set<string>>(new Set())
  const [cellSelections, setCellSelections] = useState<Record<string, string>>({})
  const [editingText, setEditingText] = useState<Set<string>>(new Set())
  const [detail, setDetail] = useState<{ cellId: string; tab: "run" | "receipt" | "diagnostics" | "history" } | null>(null)
  const [compare, setCompare] = useState<Record<string, string[]>>({})
  const [query, setQuery] = useState("")
  const [shots, setShots] = useState(2000)
  const [seed, setSeed] = useState(1234)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [newName, setNewName] = useState({ project: "", notebook: "" })
  const [assist, setAssist] = useState<{ cellId: string | null; action: string; instruction: string; allowCloud: boolean; includeNotebookContext: boolean; pending: boolean; text: string | null; route: unknown; status: string | null; proposal: ValidatedNotebookProposal | null; failure: NotebookProposalFailure | null }>(
    { cellId: null, action: "propose_change", instruction: "", allowCloud: false, includeNotebookContext: true, pending: false, text: null, route: null, status: null, proposal: null, failure: null })
  const [logLines, setLog] = useState<LogLine[]>([])
  const importRef = useRef<HTMLInputElement>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [shellH, setShellH] = useState(0)
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('header[role="banner"]')
    if (!el) return
    const measure = () => setShellH(getComputedStyle(el).position === "sticky" || getComputedStyle(el).position === "fixed" ? el.offsetHeight : 0)
    measure(); const ro = new ResizeObserver(measure); ro.observe(el); return () => ro.disconnect()
  }, [])
  const [draftOffer, setDraftOffer] = useState<{ text: string; baseRevision: number } | null>(null)
  const [showSidebar, setShowSidebar] = useState(false)
  const openRef = useRef<Open | null>(null); openRef.current = open
  const histRef = useRef<History | null>(null); histRef.current = hist

  const log = useCallback((who: LogLine["who"], text: string, level: LogLine["level"] = "info") =>
    setLog((p) => [...p.slice(-199), { at: new Date().toLocaleTimeString(), who, text, level }]), [])

  const nb = hist?.present ?? null
  const text = nb ? serialize(nb) : null
  const dirty = !!open && text !== null && text !== open.storedText
  const signedIn = conn.state === "connected" && !!user

  // ── connection and identity ──
  const refresh = useCallback(async () => {
    const res = await api(null)
    if (res.ok) { setInfo(rec(res.info)); setConn({ state: "connected", message: "" }); const u = rec(res.user); setUser(typeof u.id === "string" ? { id: u.id, email: typeof u.email === "string" ? u.email : null } : null) }
    else { setInfo(null); setUser(null); setConn({ state: "unavailable", message: res.error, cause: res.status === 0 ? "web" : "osiris" }) }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const loadProjects = useCallback(async () => {
    const res = await api("projects.list")
    if (res.ok) { const list = Array.isArray(res.projects) ? (res.projects as Rec[]) : []; setProjects(list); setProjectId((p) => p ?? (list[0] ? String(list[0].id) : null)) }
  }, [])
  const loadFiles = useCallback(async (pid: string) => {
    const res = await api("files.list", { project_id: pid })
    if (res.ok) setFiles((Array.isArray(res.files) ? (res.files as Rec[]) : []).map(storedFile).filter((f) => isNotebookPath(f.path)))
  }, [])
  useEffect(() => { if (user) void loadProjects(); else { setProjects([]); setProjectId(null); setFiles([]) } }, [user, loadProjects])
  useEffect(() => { if (projectId && user) void loadFiles(projectId) }, [projectId, user, loadFiles])

  const loadReceipts = useCallback(async (fileId: string) => {
    const res = await api("runs.list", { file_id: fileId })
    if (res.ok) setReceipts({ byCell: runsByCell(res.runs), chainValid: typeof res.chain_valid === "boolean" ? res.chain_valid : null })
  }, [])

  const requestCode = async () => {
    setBusy("auth"); const res = await api("auth.request", { email: auth.email }); setBusy(null)
    setAuth((a) => res.ok ? { ...a, step: "code", message: "A sign-in code was sent. Enter it below." } : { ...a, message: res.error })
  }
  const verifyCode = async () => {
    setBusy("auth"); const res = await api("auth.verify", { email: auth.email, code: auth.code.trim() }); setBusy(null)
    if (!res.ok) { setAuth((a) => ({ ...a, message: res.error })); return }
    setAuth({ email: "", code: "", step: "email", message: "" }); log("osiris", "Signed in."); await refresh()
  }
  const signOut = async () => { await api("auth.signout"); setOpen(null); setHist(null); log("client", "Signed out."); await refresh() }

  // ── projects and notebooks ──
  const createProject = async () => {
    const name = newName.project.trim(); if (!name) return
    setBusy("project"); const res = await api("projects.create", { name }); setBusy(null)
    if (!res.ok) { log("osiris", `Project not created: ${res.error}`, "error"); return }
    const p = rec(res.project); setNewName((n) => ({ ...n, project: "" })); await loadProjects(); setProjectId(String(p.id)); log("osiris", `Project "${name}" created.`)
  }

  const openNotebook = useCallback(async (fileId: string) => {
    if (dirty && !window.confirm("This notebook has unsaved changes. Open another one and discard them?")) return
    setBusy("open"); const res = await api("files.open", { file_id: fileId }); setBusy(null)
    if (!res.ok) { log("osiris", `Could not open the notebook: ${res.error}`, "error"); return }
    const row = rec(res.file), content = String(row.content ?? "")
    const parsed = parseNotebook(content)
    if (!parsed.ok) { setNotice(`${String(row.path)} is not a readable notebook: ${parsed.error}`); log("client", `${String(row.path)} is not a readable notebook: ${parsed.error}`, "error"); return }
    setOpen({ file: storedFile(row), storedText: content }); setHist(history(parsed.notebook))
    trace("cellRuns.clear", { reason: "open", file: String(row.id) })
    setSaveState({ kind: "saved" }); setCellRuns({}); setCompiles({}); setDetail(null); setNotice(null); setContextCells(new Set()); setCellSelections({})
    setAssist((a) => ({ ...a, cellId: null, proposal: null, text: null, status: null }))
    setSelected(parsed.notebook.cells[0]?.id ?? null); setEditingText(new Set()); setRenaming(null); setShowSidebar(false)
    setDraftOffer(readDraft(String(row.id), content))
    log("osiris", `Opened ${String(row.path)} at revision ${String(row.revision)}.`)
    void loadReceipts(String(row.id))
  }, [dirty, loadReceipts, log])

  const createNotebook = async (content?: string, wanted?: string) => {
    if (!projectId) return
    const name = (wanted ?? newName.notebook).trim()
    const path = notebookPath(name)
    if (!path) { log("client", "Give the notebook a name made of letters, digits, '.', '_' or '-'.", "error"); return }
    const body = content ?? serialize(newNotebook(name.replace(/\.dnanb$/, ""), BELL_TEMPLATE))
    if (utf8Bytes(body) > MAX_FILE_BYTES) { log("client", "Not created: a notebook is limited to 64 KiB.", "error"); return }
    setBusy("create"); const res = await api("files.create", { project_id: projectId, path, content: body }); setBusy(null)
    if (!res.ok) { log("osiris", `Notebook not created: ${res.error}`, "error"); return }
    setNewName((n) => ({ ...n, notebook: "" })); await loadFiles(projectId)
    log("osiris", `Created ${path} (revision 1).`); await openNotebook(String(rec(res.file).id))
  }
  const duplicate = async () => {
    if (!open) return
    const base = open.file.path.replace(/^notebooks\//, "").replace(/\.dnanb$/, "")
    await createNotebook(open.storedText, `${base}-copy-${Date.now().toString(36).slice(-4)}`)
  }
  const removeNotebook = async () => {
    if (!open || !window.confirm(`Delete ${open.file.path}? Its run receipts stay in the Quantum Agent Lab receipt chain.`)) return
    const res = await api("files.delete", { file_id: open.file.id })
    if (!res.ok) { log("osiris", `Not deleted: ${res.error}`, "error"); return }
    log("osiris", `Deleted ${open.file.path}.`); setOpen(null); setHist(null); if (projectId) void loadFiles(projectId)
  }
  const exportNotebook = () => {
    if (!nb || !text) return
    const a = document.createElement("a")
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }))
    a.download = (open?.file.path.split("/").pop() ?? "notebook" + NOTEBOOK_EXT); a.click(); URL.revokeObjectURL(a.href)
    log("client", dirty ? "Exported the notebook as it is on screen, including unsaved changes." : `Exported revision ${open?.file.revision}.`)
  }
  const importNotebook = async (file: File) => {
    const content = await file.text()
    const parsed = parseNotebook(content)
    if (!parsed.ok) { setNotice(`Import refused (${file.name}): ${parsed.error}`); log("client", `Not imported: ${parsed.error}`, "error"); return }
    setNotice(null)
    await createNotebook(serialize(parsed.notebook), file.name.replace(/\.dnanb$|\.json$/, ""))
  }

  // ── editing ──
  const change = useCallback((fn: (n: NonNullable<typeof nb>) => NonNullable<typeof nb>) => {
    setHist((h) => (h ? commit(h, fn(h.present)) : h))
    setSaveState((s) => (s.kind === "conflict" ? s : { kind: "unsaved" }))
  }, [])
  const addCell = (index: number, type: Cell["type"]) => {
    if (!nb) return
    const { notebook, id } = insertCell(nb, index, type)
    if (!id) { log("client", "A notebook holds at most 200 cells.", "error"); return }
    change(() => notebook); setSelected(id); if (type === "markdown") setEditingText((s) => new Set(s).add(id))
  }
  const duplicateOneCell = (cellId: string) => {
    if (!nb) return
    const { notebook, id } = duplicateCell(nb, cellId)
    if (!id) { log("client", "A notebook holds at most 200 cells.", "error"); return }
    change(() => notebook); setSelected(id)
    log("client", `Duplicated cell ${cellId} into ${id}.`)
  }
  const toggleContextCell = (cellId: string) => {
    setContextCells((prev) => {
      const next = new Set(prev)
      if (next.has(cellId)) next.delete(cellId); else next.add(cellId)
      return next
    })
  }

  // ── saving (the store decides revisions and conflicts) ──
  const saveNow = useCallback(async (overwriteRevision?: number): Promise<StoredFile | null> => {
    const o = openRef.current, h = histRef.current
    if (!o || !h) return null
    const sent = serialize(h.present)
    if (sent === o.storedText && overwriteRevision === undefined) return o.file
    if (utf8Bytes(sent) > MAX_FILE_BYTES) { setSaveState({ kind: "error", message: "Larger than the 64 KiB file limit." }); return null }
    setSaveState({ kind: "saving" })
    const sv = `s${++actSeq}`, base = overwriteRevision ?? o.file.revision
    trace("save.request", { sv, base })
    const res = await api("files.save", { file_id: o.file.id, base_revision: base, content: sent }, SAVE_TIMEOUT_MS)
    trace("save.response", { sv, ok: res.ok, status: res.ok ? String(res.status) : res.kind, revision: res.ok ? Number(rec(res.file).revision ?? rec(res.current).revision) : null })
    if (!res.ok) { setSaveState({ kind: "error", message: res.error }); log("osiris", `Save failed: ${res.error}`, "error"); return null }
    if (res.status === "CONFLICT") {
      const cur = Number(rec(res.current).revision); setSaveState({ kind: "conflict", currentRevision: cur })
      log("osiris", `Not saved: the notebook is at revision ${cur} in the store (changed elsewhere).`, "error"); return null
    }
    if (res.status !== "SAVED") { setSaveState({ kind: "error", message: "Quantum Agent Lab did not confirm the save." }); return null }
    const file = storedFile(rec(res.file))
    openRef.current = { file, storedText: sent }          // the next queued save must see this revision now, not after a render
    setOpen({ file, storedText: sent })
    clearDraft(file.id)
    setSaveState(serialize(histRef.current!.present) === sent ? { kind: "saved" } : { kind: "unsaved" })
    log("osiris", `Saved revision ${file.revision} (SHA-256 ${file.contentSha256.slice(0, 12)}…).`)
    return file
  }, [log])
  // Saves run one at a time so autosave and Run never race on the same base revision.
  const saveChain = useRef<Promise<unknown>>(Promise.resolve())
  const save = useCallback((overwriteRevision?: number): Promise<StoredFile | null> => {
    const next = saveChain.current.then(() => saveNow(overwriteRevision))
    saveChain.current = next.catch(() => null)
    return next
  }, [saveNow])

  // autosave three seconds after the last edit
  useEffect(() => {
    if (!dirty || saveState.kind === "conflict" || saveState.kind === "saving" || saveState.kind === "error") return
    const t = setTimeout(() => { void save() }, 3000)
    return () => clearTimeout(t)
  }, [dirty, text, saveState.kind, save])

  useEffect(() => {
    const onLeave = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = "" } }
    window.addEventListener("beforeunload", onLeave); return () => window.removeEventListener("beforeunload", onLeave)
  }, [dirty])

  // digests of what each cell holds now, to tell whether a result belongs to the text on screen
  useEffect(() => {
    if (!nb) return
    let live = true
    void Promise.all(nb.cells.map(async (c) => [c.id, await sha256Hex(c.source)] as const)).then((pairs) => { if (live) setCellSha(Object.fromEntries(pairs)) })
    return () => { live = false }
  }, [nb])

  const rename = async () => {
    const o = openRef.current
    if (!o || renaming === null) return
    const path = notebookPath(renaming)
    if (!path) { log("client", "Give the notebook a name made of letters, digits, '.', '_' or '-'.", "error"); return }
    if (path === o.file.path) { setRenaming(null); return }
    const saved = await save()                          // a rename is a new revision; save pending edits first
    if (!saved) { log("client", "Not renamed: the notebook could not be saved first.", "error"); return }
    const res = await api("files.rename", { file_id: saved.id, base_revision: saved.revision, path })
    if (!res.ok) { log("osiris", `Not renamed: ${res.error}`, "error"); return }
    if (res.status === "CONFLICT") { log("osiris", `Not renamed: the notebook changed elsewhere (now revision ${String(rec(res.current).revision)}).`, "error"); return }
    const file = storedFile(rec(res.file))
    setOpen((cur) => (cur ? { file, storedText: cur.storedText } : cur))
    // the title inside the notebook follows the name; saved with the next save
    change((n) => ({ ...n, title: renaming.trim() }))
    setRenaming(null); log("osiris", `Renamed to ${file.path} (revision ${file.revision}). Run history is kept.`)
    if (projectId) void loadFiles(projectId)
  }

  // unsaved work is also kept in this browser until it is saved
  useEffect(() => {
    if (!open || !dirty || text === null) return
    const t = setTimeout(() => writeDraft(open.file.id, text, open.file.revision), 500)
    return () => clearTimeout(t)
  }, [open, dirty, text])

  // ── compile and run ──
  const compileCell = async (cell: Cell) => {
    if (!isRunnableDnaLang(cell.source)) {
      setNotice(`Cell ${cell.id} is a template; only organism DSL cells can be compiled.`)
      log("client", `Cell ${cell.id} is a template; only organism DSL cells can be compiled.`, "error")
      return
    }
    setNotice(null)
    setBusy(`compile:${cell.id}`); const res = await api("compile", { source: cell.source }); setBusy(null)
    if (!res.ok) { log("osiris", `Compile did not run: ${res.error}`, "error"); return }
    setCompiles((p) => ({ ...p, [cell.id]: { result: res.result, source: cell.source } })); setDetail({ cellId: cell.id, tab: "diagnostics" })
    const errs = diagnosticsOf(res.result).filter((d) => d.severity === "error").length
    log("osiris", rec(res.result).ok === true ? `Cell ${cell.id}: compiler accepted it.` : `Cell ${cell.id}: compiler rejected it (${errs} error(s)).`, rec(res.result).ok === true ? "info" : "error")
  }

  const runCells = async (ids: string[], via: string) => {
    const act = `a${++actSeq}`
    trace("run.activate", { act, via, cells: ids.length })
    if (!ids.length) { log("client", "No DNA-Lang cells to run there."); setRunNotice("No DNA-Lang cells to run there."); trace("run.refused", { act, reason: "no-cells" }); return }
    const selectedCells = ids.flatMap((id) => { const cell = histRef.current?.present.cells.find((c) => c.id === id); return cell ? [cell] : [] })
    const executable = selectedCells.filter((cell) => isRunnableDnaLang(cell.source))
    const templates = selectedCells.filter((cell) => !isRunnableDnaLang(cell.source))
    for (const cell of templates) log("client", `Cell ${cell.id} is a template; no compile or run request was made for it.`)
    if (!executable.length) {
      // refused before any request, visibly
      if (templates.length) setNotice(`Cell ${templates[0].id} is a template; no compile or run request was made for it.`)
      else { log("client", "No executable organism DSL cells were selected."); setRunNotice("No executable organism DSL cells were selected.") }
      trace("run.refused", { act, reason: templates.length ? "template" : "no-executable" }); return
    }
    const runIds = executable.map((cell) => cell.id)
    if (runningRef.current) {
      // refused, visibly; never a second concurrent run from a double click or a repeated key
      setRunNotice("A run is already in progress. This one was not started."); setRefusedFor(runIds); log("client", "Run not started: another run is in progress.")
      trace("run.refused", { act, reason: "busy" }); return
    }
    runningRef.current = true; setBusy("run"); setRunNotice(null); setNotice(null); setRefusedFor([])
    const set = (id: string, v: Omit<CellRunState, "act">) => { trace("cellRuns.set", { act, cell: id, state: v.state, phase: v.phase ?? null }); setCellRuns((p) => ({ ...p, [id]: { at: new Date().toISOString(), ...v, act } })) }
    let fileId: string | null = null
    try {
      const start = histRef.current?.present
      for (const id of runIds) { const c = start?.cells.find((x) => x.id === id); if (c) set(id, { state: "RUNNING", phase: "saving", result: null, message: "Saving the notebook first; the run reads the saved revision.", source: c.source }) }
      const file = await save()                         // a run reads the stored revision, so save first
      trace("run.saved", { act, ok: !!file, revision: file?.revision ?? null })
      if (!file) {
        log("client", "Nothing was run: the notebook could not be saved first.", "error")
        for (const id of runIds) { const c = histRef.current?.present.cells.find((x) => x.id === id); if (c) set(id, { state: "REJECTED", phase: null, result: null, message: "Nothing ran: the notebook could not be saved first (see the save state at the top).", source: c.source }) }
        return
      }
      fileId = file.id
      const h = histRef.current!
      for (let k = 0; k < runIds.length; k++) {
        const id = runIds[k]
        const cell = h.present.cells.find((c) => c.id === id)
        if (!cell) { trace("run.skip", { act, cell: id, reason: "cell-gone" }); log("client", `Cell ${id} is no longer in the notebook; not run.`); continue }
        set(id, { state: "RUNNING", phase: "submitted", result: null, message: `Submitted to Quantum Agent Lab for revision ${file.revision}. It is running or waiting for the simulator; this page cannot tell which. An admitted run cannot be cancelled.`, source: cell.source })
        log("client", `Run cell ${id}: revision ${file.revision}, ${shots} shots, seed ${seed}.`)
        trace("run.request", { act, cell: id, revision: file.revision })
        const res = await api("notebook.run", { file_id: file.id, revision: file.revision, cell_id: id, shots, seed }, RUN_TIMEOUT_MS)
        let next: Omit<CellRunState, "act">, stop = false
        if (!res.ok) {
          trace("run.response", { act, cell: id, ok: false, http: res.status, kind: res.kind })
          stop = true
          if (res.kind === "NETWORK" || res.kind === "TIMEOUT") {
            // the request may have reached OSIRIS: say so, never call it failed or not run
            next = { state: "UNAVAILABLE", phase: "unknown", result: null, message: `${res.error} The run may or may not have happened; if it did, it appears in this cell's history once the page reconnects.`, source: cell.source }
            setConn({ state: "unavailable", message: res.error, cause: "web" })
          } else if (res.kind === "SIMULATOR_BUSY") {
            next = { state: "UNAVAILABLE", phase: null, result: null, message: `${res.error} Nothing ran.`, source: cell.source }
          } else {
            next = { state: res.status === 503 ? "UNAVAILABLE" : "FAILED", phase: null, result: null, message: res.error, source: cell.source }
            if (res.kind === "OSIRIS_UNAVAILABLE") setConn({ state: "unavailable", message: res.error, cause: "osiris" })
          }
          log("osiris", `Cell ${id} did not complete: ${res.error}`, "error")
        } else {
          const r = rec(res.result), st = r.status
          const at = typeof rec(r.receipt).ts === "string" ? String(rec(r.receipt).ts) : new Date().toISOString()
          trace("run.response", { act, cell: id, ok: true, status: String(st), run: typeof r.run_id === "string" ? r.run_id : null, receipt: typeof rec(r.receipt).hash === "string" ? String(rec(r.receipt).hash).slice(0, 16) : null })
          if (st === "COMPLETED") { next = { state: "SUCCEEDED", phase: null, result: r, message: null, source: cell.source, at }; log("osiris", `Cell ${id}: run ${String(r.run_id)} completed (SIMULATED). Receipt ${String(rec(r.receipt).hash).slice(0, 12)}….`) }
          else if (st === "REVISION_MISMATCH") { next = { state: "REJECTED", phase: null, result: null, message: `Nothing ran: the stored notebook is at revision ${String(rec(r.current).revision)}.`, source: cell.source, at }; stop = true }
          else if (st === "REJECTED") { next = { state: "REJECTED", phase: null, result: r, message: "Rejected before execution (compile errors or a simulator limit). Nothing ran.", source: cell.source, at }; setCompiles((p) => ({ ...p, [id]: { result: r.compile, source: cell.source } })); stop = true; log("osiris", `Cell ${id} rejected before execution.`, "error") }
          else { next = { state: "FAILED", phase: null, result: r, message: "A stage after admission failed. There are no results.", source: cell.source, at }; stop = true; log("osiris", `Cell ${id} failed.`, "error") }
        }
        set(id, next)
        if (stop) {
          for (const later of runIds.slice(k + 1)) { const c = h.present.cells.find((x) => x.id === later); if (c) set(later, { state: "REJECTED", phase: null, result: null, message: "Not run: an earlier cell in this run did not complete.", source: c.source }) }
          break
        }
      }
    } catch (e) {
      trace("run.error", { act, errorType: e instanceof Error ? e.name : typeof e })
      for (const id of ids) setCellRuns((p) => (p[id]?.act === act && p[id]?.phase ? { ...p, [id]: { ...p[id], state: "UNAVAILABLE", phase: "unknown", message: "The page hit an error while running. The run may or may not have happened; check this cell's history." } } : p))
      log("client", `Run error: ${String(e)}`, "error")
    } finally {
      runningRef.current = false; setBusy(null); trace("run.done", { act })
      if (fileId) void loadReceipts(fileId)
    }
  }

  // ── AURA assistance: integrated with notebook context & selected cells; a proposal changes nothing until accepted ──
  const askAssist = async (cell: Cell, overrideNotebookContext?: boolean) => {
    const useNbContext = overrideNotebookContext ?? assist.includeNotebookContext
    const currentNb = histRef.current?.present
    const liveRun = cellRuns[cell.id]
    const lastReceipt = (receipts.byCell.get(cell.id) ?? []).at(-1)
    const diag = diagnosticsOf(compiles[cell.id]?.result ?? (liveRun?.result ? rec(liveRun.result).compile : null)).filter((d) => d.severity === "error").map((d) => d.message).join("\n")
    const outcomeSummary = liveRun?.state === "SUCCEEDED" && liveRun.result
      ? `run ${String(rec(liveRun.result).run_id)} succeeded (${JSON.stringify(rec(rec(liveRun.result).simulation).counts ?? {})})`
      : liveRun?.message ? `${liveRun.state}: ${liveRun.message}`
      : lastReceipt ? `recovered run ${lastReceipt.runId} r${lastReceipt.revision} (${JSON.stringify(lastReceipt.counts ?? {})})` : undefined

    const ctx = currentNb
      ? buildNotebookAssistContext(currentNb, cell.id, {
          selectedCellIds: [...contextCells],
          highlightedText: cellSelections[cell.id],
          instruction: assist.instruction,
          lastOutcomeSummary: outcomeSummary,
          includeNotebookContext: useNbContext,
        })
      : { contextSummary: "", effectiveSelection: cellSelections[cell.id] || cell.source, composedInstruction: assist.instruction, compositeSource: cell.source }

    const sourceForModel = assist.action.startsWith("explain") ? ctx.compositeSource : cell.source
    setAssist((a) => ({ ...a, cellId: cell.id, includeNotebookContext: useNbContext, pending: true, status: null, text: null, route: null, proposal: null, failure: null }))
    log("client", `AURA asked (${assist.action}) about cell ${cell.id}${useNbContext ? ` with notebook context (${contextCells.size} extra cell(s))` : " (active cell only)"}${assist.allowCloud ? ", cloud models allowed" : ", local models only"}.`)
    const res = await api("assist", {
      assist_action: assist.action,
      source: sourceForModel,
      selection: assist.action === "explain_selection" ? ctx.effectiveSelection : undefined,
      diagnostic: assist.action === "explain_diagnostic" ? diag || "no diagnostic" : undefined,
      instruction: !assist.action.startsWith("explain") ? ctx.composedInstruction : undefined,
      allow_cloud: assist.allowCloud,
    }, ASSIST_TIMEOUT_MS)
    const parsed = parseNotebookAssistResponse({
      action: assist.action,
      targetCellId: cell.id,
      baseText: cell.source,
      instruction: assist.instruction,
      usedNotebookContext: useNbContext,
      apiResult: res,
    })
    setAssist((a) => ({ ...a, pending: false, status: parsed.status, text: parsed.text, route: parsed.route, proposal: parsed.proposal, failure: parsed.failure }))
    const routeModel = typeof rec(parsed.route).resolved_model === "string" ? String(rec(parsed.route).resolved_model) : null
    if (parsed.proposal) {
      log("osiris", `AURA answered via ${routeModel ?? "model"}; a validated change for cell ${parsed.proposal.targetCellId} awaits your decision.`)
    } else if (parsed.failure) {
      log("osiris", `AURA (${parsed.failure.kind})${routeModel ? ` via ${routeModel}` : ""}: ${parsed.failure.message}`, parsed.failure.kind === "no_model" ? "info" : "error")
    } else if (routeModel) {
      log("osiris", `AURA answered via ${routeModel}.`)
    }
  }
  const acceptAssist = (cell: Cell) => {
    if (!assist.proposal) return
    const next = acceptProposal({ key: cell.id, kind: "file", title: cell.id, text: cell.source, stored: null, storedText: null, lastSave: null, draftWritten: false, readOnly: false }, assist.proposal)
    if (next === null) return
    change((n) => editCell(n, cell.id, next)); setAssist((a) => ({ ...a, proposal: null }))
    log("client", `Accepted AURA's change into cell ${cell.id}. Not run yet; it is saved with the notebook.`)
  }

  // keyboard: Ctrl/Cmd+S saves, Shift+Enter runs the selected cell
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save() }
      else if (e.shiftKey && e.key === "Enter" && selected && nb?.cells.find((c) => c.id === selected)?.type === "dnalang") { e.preventDefault(); void runCells([selected], "key") }
    }
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey)
  })

  const matches = useMemo(() => new Set(nb ? searchCells(nb, query) : []), [nb, query])
  const simLabel = typeof rec(info?.simulator).backend === "string" ? String(rec(info?.simulator).backend) : null

  // ── rendering ──
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header style={{ top: shellH }} className="sticky z-20 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-2">
          <Link href="/" className="flex items-center gap-2 font-semibold"><BookOpen className="h-5 w-5 text-primary" /> Quantum Agent Lab Notebook</Link>
          <nav className="flex flex-wrap gap-3 text-sm text-muted-foreground">
            <Link href="/ide-platform/editor" className="hover:text-foreground">Editor</Link>
            <Link href="/mission-control" className="hover:text-foreground">Mission Control</Link>
            <Link href="/?view=research" className="hover:text-foreground">Research Workbench</Link>
          </nav>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="outline" className={conn.state === "connected" ? "border-secondary text-secondary" : conn.state === "unavailable" ? "border-destructive text-destructive" : ""}>
              {conn.state === "connected" ? `Quantum Agent Lab connected · dnalang ${String(rec(info?.compiler).version ?? "?")}` : conn.state === "unavailable" ? "Quantum Agent Lab unavailable" : "Checking…"}
            </Badge>
            <Badge variant="outline">Simulator only · no QPU</Badge>
            {user && <span className="text-muted-foreground">{user.email}</span>}
            {user && <Button size="sm" variant="ghost" className="h-7" onClick={() => void signOut()}>Sign out</Button>}
          </div>
        </div>
      </header>

      {conn.state === "unavailable" && (
        <div role="alert" className="mx-auto mt-4 max-w-3xl rounded border border-destructive/50 bg-destructive/10 p-4 text-sm">
          <p className="font-medium">{conn.cause === "web" ? "This page cannot reach the notebook's web server. Quantum Agent Lab itself may be fine." : "The notebook's web server answered, but the Quantum Agent Lab service behind it did not."}</p>
          <p className="mt-1 text-muted-foreground">{conn.message} Nothing on this page runs without it; no results are made up in its place.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void refresh()}><RefreshCw className="mr-1 h-3 w-3" /> Try again</Button>
            <Link href="/?view=workbench"><Button size="sm" variant="secondary">Open Serverless Quantum Workbench</Button></Link>
          </div>
        </div>
      )}

      <div className="mx-auto grid max-w-7xl gap-4 px-4 py-4 lg:grid-cols-[260px_1fr]">
        {/* ── sidebar: identity, projects, notebooks ── */}
        {nb && <Button size="sm" variant="outline" className="lg:hidden" aria-expanded={showSidebar} onClick={() => setShowSidebar((v) => !v)}>{showSidebar ? "Hide projects and notebooks" : "Projects and notebooks"}</Button>}
        <aside className={`space-y-4 ${nb && !showSidebar ? "hidden lg:block" : ""}`}>
          {conn.state === "connected" && !user && (
            <Section title="Sign in">
              <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void (auth.step === "email" ? requestCode() : verifyCode()) }}>
                <Input aria-label="Email" type="email" placeholder="email" value={auth.email} disabled={auth.step === "code"} onChange={(e) => setAuth((a) => ({ ...a, email: e.target.value }))} className="h-8" />
                {auth.step === "code" && <Input aria-label="Sign-in code" inputMode="numeric" placeholder="code" value={auth.code} onChange={(e) => setAuth((a) => ({ ...a, code: e.target.value }))} className="h-8" />}
                <Button type="submit" size="sm" disabled={busy === "auth"}>{auth.step === "email" ? "Email me a code" : "Sign in"}</Button>
                {auth.message && <p role="status" className="text-xs text-muted-foreground">{auth.message}</p>}
              </form>
            </Section>
          )}
          {signedIn && <>
            <Section title="Project">
              <select aria-label="Project" className="w-full rounded border border-border bg-background px-2 py-1 text-sm" value={projectId ?? ""} onChange={(e) => setProjectId(e.target.value || null)}>
                {projects.length === 0 && <option value="">No projects yet</option>}
                {projects.map((p) => <option key={String(p.id)} value={String(p.id)}>{String(p.name)}</option>)}
              </select>
              <form className="mt-2 flex gap-1" onSubmit={(e) => { e.preventDefault(); void createProject() }}>
                <Input aria-label="New project name" placeholder="new project" value={newName.project} onChange={(e) => setNewName((n) => ({ ...n, project: e.target.value }))} className="h-8" />
                <Button type="submit" size="sm" variant="outline" className="h-8" disabled={busy === "project"} title="Create project"><FolderPlus className="h-4 w-4" /></Button>
              </form>
            </Section>
            {projectId && (
              <Section title="Notebooks">
                <ul className="space-y-1">
                  {files.length === 0 && <li className="text-xs text-muted-foreground">No notebooks in this project.</li>}
                  {files.map((f) => (
                    <li key={f.id}>
                      <button className={`w-full truncate rounded px-2 py-1 text-left text-sm hover:bg-muted ${open?.file.id === f.id ? "bg-muted font-medium" : ""}`} onClick={() => void openNotebook(f.id)}>
                        <FileCode2 className="mr-1 inline h-3 w-3" />{f.path.replace(/^notebooks\//, "")} <span className="text-xs text-muted-foreground">r{f.revision}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <form className="mt-2 flex gap-1" onSubmit={(e) => { e.preventDefault(); void createNotebook() }}>
                  <Input aria-label="New notebook name" placeholder="new notebook" value={newName.notebook} onChange={(e) => setNewName((n) => ({ ...n, notebook: e.target.value }))} className="h-8" />
                  <Button type="submit" size="sm" variant="outline" className="h-8" disabled={busy === "create"} title="Create notebook"><Plus className="h-4 w-4" /></Button>
                </form>
                <Button size="sm" variant="ghost" className="mt-1 h-7 text-xs" onClick={() => importRef.current?.click()}><Upload className="mr-1 h-3 w-3" /> Import .dnanb</Button>
                <input ref={importRef} type="file" accept=".dnanb,.json,application/json" aria-label="Import notebook file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importNotebook(f); e.target.value = "" }} />
              </Section>
            )}
          </>}
          <Section title="What runs here">
            <ul className="space-y-1 text-xs text-muted-foreground">
              <li>Only DNA-Lang cells beginning with an organism declaration are compiled by dnalang and executed on {simLabel ?? "the Quantum Agent Lab simulator"}.</li>
              <li>DNA sequence, CCCE, Python and SQL examples inside DNA-Lang cells are editable templates, not executable programs.</li>
              <li>Text cells: Markdown, not executed.</li>
              <li>Python, Qiskit and OpenQASM cells are not offered: no sandboxed kernel for them is connected yet.</li>
              <li>A run reads the cell from the saved revision; the receipt names notebook, revision, cell and source digest.</li>
            </ul>
          </Section>
        </aside>

        {/* ── notebook ── */}
        <main className="min-w-0 space-y-3">
          {notice && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded border border-accent/50 bg-accent/10 px-3 py-2 text-xs">
              <span>{notice}</span>
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setNotice(null)}>Dismiss notice</Button>
            </div>
          )}
          {!nb && <div className="rounded border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            {conn.state !== "connected" ? "Waiting for the Quantum Agent Lab service." : !user ? "Sign in to create and open notebooks." : "Create or open a notebook from the sidebar."}
          </div>}
          {nb && open && <>
            <div style={{ top: shellH + 49 }} className="sticky z-10 flex flex-wrap items-center gap-2 rounded border border-border bg-background/95 p-2">
              {renaming === null
                ? <button className="mr-1 max-w-[60vw] truncate rounded px-1 text-left font-medium hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" title="Rename notebook" onClick={() => setRenaming(open.file.path.replace(/^notebooks\//, "").replace(/\.dnanb$/, ""))}>
                    {nb.title} <span className="font-mono text-xs text-muted-foreground">{open.file.path}</span>
                  </button>
                : <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); void rename() }}>
                    <Input autoFocus aria-label="Rename notebook to" value={renaming} onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setRenaming(null) }} className="h-7 w-48" />
                    <Button type="submit" size="sm" className="h-7">Rename</Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setRenaming(null)}>Cancel</Button>
                  </form>}
              <Badge variant="outline" className={saveState.kind === "saved" && !dirty ? "border-secondary text-secondary" : saveState.kind === "conflict" || saveState.kind === "error" ? "border-destructive text-destructive" : "border-accent text-accent"}>
                {dirty && saveState.kind === "saved" ? SAVE_TEXT.unsaved : SAVE_TEXT[saveState.kind]} · r{open.file.revision}
              </Badge>
              <Button size="sm" variant="outline" className="h-7" onClick={() => void save()} disabled={!dirty || saveState.kind === "saving"} title="Save (Ctrl+S)"><Save className="mr-1 h-3 w-3" />Save</Button>
              <Button size="sm" variant="ghost" className="h-7" disabled={!hist?.past.length} onClick={() => { setHist((h) => (h ? undo(h) : h)); setSaveState({ kind: "unsaved" }) }} title="Undo"><Undo2 className="h-3 w-3" /></Button>
              <Button size="sm" variant="ghost" className="h-7" disabled={!hist?.future.length} onClick={() => { setHist((h) => (h ? redo(h) : h)); setSaveState({ kind: "unsaved" }) }} title="Redo"><Redo2 className="h-3 w-3" /></Button>
              <Button size="sm" className="h-7" onClick={() => void runCells(runPlan(nb, "all"), "run-all")}><ListChecks className="mr-1 h-3 w-3" />Run all</Button>
              <label className="flex items-center gap-1 text-xs">shots
                <Input aria-label="Shots" type="number" min={1} max={Number(rec(rec(info?.simulator).limits).shots ?? 100000)} value={shots} onChange={(e) => setShots(Math.max(1, Number(e.target.value) || 1))} className="h-7 w-24" />
              </label>
              <label className="flex items-center gap-1 text-xs">seed
                <Input aria-label="Seed" type="number" min={0} value={seed} onChange={(e) => setSeed(Math.max(0, Math.floor(Number(e.target.value) || 0)))} className="h-7 w-24" />
              </label>
              <div className="relative">
                <Search className="absolute left-2 top-2 h-3 w-3 text-muted-foreground" />
                <Input aria-label="Search cells" placeholder="search" value={query} onChange={(e) => setQuery(e.target.value)} className="h-7 w-36 pl-6" />
              </div>
              {query && <span className="text-xs text-muted-foreground">{matches.size} match{matches.size === 1 ? "" : "es"}</span>}
              <div className="ml-auto flex gap-1">
                <Button size="sm" variant="ghost" className="h-7" onClick={exportNotebook} title="Export"><Download className="h-3 w-3" /></Button>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => void duplicate()} title="Duplicate"><Copy className="h-3 w-3" /></Button>
                <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => void removeNotebook()} title="Delete notebook"><Trash2 className="h-3 w-3" /></Button>
              </div>
            </div>

            {runNotice && (
              <div role="status" className="flex items-center justify-between gap-2 rounded border border-border bg-muted/40 px-3 py-2 text-sm">
                <span>{runNotice}</span>
                <Button size="sm" variant="ghost" className="h-6" onClick={() => { setRunNotice(null); setRefusedFor([]) }}>Dismiss</Button>
              </div>
            )}
            {draftOffer && (
              <div role="status" className="rounded border border-accent/50 bg-accent/10 p-3 text-sm">
                This browser holds unsaved changes to this notebook (made on revision {draftOffer.baseRevision}{draftOffer.baseRevision !== open.file.revision ? `; the stored notebook is now revision ${open.file.revision}` : ""}). They are not in the store.
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => { const p = parseNotebook(draftOffer.text); if (p.ok) { change(() => p.notebook); log("client", "Restored unsaved changes from this browser. Not saved yet.") } setDraftOffer(null) }}>Restore them</Button>
                  <Button size="sm" variant="ghost" onClick={() => { clearDraft(open.file.id); setDraftOffer(null) }}>Discard</Button>
                </div>
              </div>
            )}
            {saveState.kind === "conflict" && (
              <div role="alert" className="rounded border border-destructive/50 bg-destructive/10 p-3 text-sm">
                The stored notebook is at revision {saveState.currentRevision}: it was saved from somewhere else. Your changes are still on screen and were not saved.
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => void openNotebook(open.file.id)}>Reload stored version (discard mine)</Button>
                  <Button size="sm" variant="destructive" onClick={() => void save(saveState.currentRevision)}>Overwrite with mine</Button>
                </div>
              </div>
            )}
            {saveState.kind === "error" && <p role="alert" className="text-sm text-destructive">Save failed: {saveState.message}</p>}
            {receipts.chainValid === false && <p role="alert" className="text-sm text-destructive">Quantum Agent Lab reports that its receipt chain does not verify. Treat recovered results with suspicion.</p>}

            <InsertBar onAdd={(t) => addCell(0, t)} />
            {nb.cells.map((cell, idx) => {
              const live = cellRuns[cell.id]
              const past = receipts.byCell.get(cell.id) ?? []
              const lastReceipt = past[past.length - 1]
              const shaNow = cellSha[cell.id] ?? null
              const execKind = describeCellExecutionKind(cell)
              const runView: RunView | null = live ? { state: live.state, result: live.result, message: live.message, stale: live.source !== cell.source } : null
              const counts = live?.result ? countsView(rec(live.result).simulation) : lastReceipt?.counts ? countsView({ counts: lastReceipt.counts, shots: lastReceipt.shots }) : null
              const recovered = !live && !!lastReceipt
              const recoveredStale = recovered && shaNow !== null && lastReceipt.cellSourceSha256 !== `sha256:${shaNow}`
              const isEditingText = editingText.has(cell.id)
              const inContext = contextCells.has(cell.id)
              const inlineDiags = diagnosticsOf(compiles[cell.id]?.result ?? (live?.result ? rec(live.result).compile : null)).filter((d) => d.severity === "error")
              return (
                <div key={cell.id}>
                  <section aria-label={`Cell ${idx + 1}, ${cell.type === "dnalang" ? "DNA-Lang" : "text"}${selected === cell.id ? ", selected" : ""}`} onClick={() => setSelected(cell.id)} onFocusCapture={() => setSelected(cell.id)}
                    className={`rounded border bg-card transition-colors ${selected === cell.id ? "border-primary shadow-[inset_3px_0_0_0_hsl(var(--primary))]" : "border-border"} ${query && matches.has(cell.id) ? "ring-1 ring-accent" : ""}`}>
                    <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1 text-xs">
                      <span className="font-mono text-muted-foreground">[{idx + 1}]</span>
                      <select aria-label={`Cell ${idx + 1} type`} value={cell.type} onChange={(e) => change((n) => setCellType(n, cell.id, e.target.value as Cell["type"]))} className="rounded border border-border bg-background px-1 py-0.5">
                        <option value="dnalang">DNA-Lang</option><option value="markdown">Text</option>
                      </select>
                      {execKind === "executable" && <Badge variant="outline" className="border-secondary/60 text-secondary">Executable · organism DSL</Badge>}
                      {execKind === "template" && <Badge variant="outline">Template (not executable)</Badge>}
                      {execKind === "markdown" && <Badge variant="outline" className="text-muted-foreground">Markdown (not executable)</Badge>}
                      {live && <Badge variant="outline" data-run-act={live.act} className={live.phase === "unknown" ? "border-accent text-accent" : runBadgeClass(live.state)}>{live.phase ? PHASE_TEXT[live.phase] : runStateText(live.state)}</Badge>}
                      {recovered && <Badge variant="outline">{recoveredStale ? "last run: earlier source" : `last run: r${lastReceipt.revision}`}</Badge>}
                      <div className="ml-auto flex flex-wrap gap-1">
                        {cell.type === "dnalang" && <>
                          {execKind === "executable" && <>
                            <Button size="sm" className="h-6 px-2" onClick={() => void runCells([cell.id], "click")} title="Run (Shift+Enter)"><Play className="mr-1 h-3 w-3" />Run</Button>
                            <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => void runCells(runPlan(nb, "above", cell.id), "above")}>Above</Button>
                            <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => void runCells(runPlan(nb, "below", cell.id), "below")}>Below</Button>
                            <Button size="sm" variant="ghost" className="h-6 px-2" disabled={busy === `compile:${cell.id}`} onClick={() => void compileCell(cell)}>Compile</Button>
                          </>}
                          <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => setAssist((a) => ({ ...a, cellId: a.cellId === cell.id ? null : cell.id, proposal: null, text: null, status: null, failure: null }))}><Sparkles className="mr-1 h-3 w-3" />AURA</Button>
                        </>}
                        {cell.type === "markdown" && <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => setEditingText((s) => { const n = new Set(s); if (n.has(cell.id)) n.delete(cell.id); else n.add(cell.id); return n })}><Type className="mr-1 h-3 w-3" />{isEditingText ? "Preview" : "Edit"}</Button>}
                        <Button size="sm" variant={inContext ? "secondary" : "ghost"} className="h-6 px-1.5 text-[11px]" aria-pressed={inContext} title="Include cell in AURA context" onClick={() => toggleContextCell(cell.id)}>Ctx</Button>
                        <Button size="sm" variant="ghost" className="h-6 px-1" onClick={() => duplicateOneCell(cell.id)} title="Duplicate cell"><Copy className="h-3 w-3" /></Button>
                        <Button size="sm" variant="ghost" className="h-6 px-1" disabled={idx === 0} onClick={() => change((n) => moveCell(n, cell.id, -1))} title="Move up"><ArrowUp className="h-3 w-3" /></Button>
                        <Button size="sm" variant="ghost" className="h-6 px-1" disabled={idx === nb.cells.length - 1} onClick={() => change((n) => moveCell(n, cell.id, 1))} title="Move down"><ArrowDown className="h-3 w-3" /></Button>
                        <Button size="sm" variant="ghost" className="h-6 px-1 text-destructive" onClick={() => change((n) => deleteCell(n, cell.id))} title="Delete cell"><Trash2 className="h-3 w-3" /></Button>
                      </div>
                    </div>

                    {cell.type === "markdown" && !isEditingText
                      ? <div className="px-3 py-2" onDoubleClick={() => setEditingText((s) => new Set(s).add(cell.id))}><Markdown source={cell.source} /></div>
                      : <CodeArea index={idx + 1} value={cell.source} code={cell.type === "dnalang"} onChange={(v) => change((n) => editCell(n, cell.id, v))} onSelectText={(snip) => setCellSelections((prev) => (prev[cell.id] === snip ? prev : { ...prev, [cell.id]: snip }))} />}

                    {refusedFor.includes(cell.id) && <p role="status" className="border-t border-border px-3 py-2 text-xs text-accent">Not started: another run is in progress. Run this cell again when it finishes.</p>}
                    {cell.type === "dnalang" && (live || lastReceipt) && (
                      <div className="border-t border-border px-3 py-2 text-xs">
                        {live?.message && <p role="status" className={live.state === "SUCCEEDED" || live.phase === "saving" || live.phase === "submitted" ? "" : live.phase === "unknown" ? "text-accent" : "text-destructive"}>{live.message}</p>}
                        {live && live.state !== "SUCCEEDED" && inlineDiags.length > 0 && (
                          <ul className="mt-1 list-disc pl-4 font-mono text-[11px] text-destructive">
                            {inlineDiags.slice(0, 4).map((d, di) => <li key={di}>{d.line ? `line ${d.line}: ` : ""}{d.message}</li>)}
                          </ul>
                        )}
                        {runView?.stale && <p className="text-accent">The cell changed after this run. The result belongs to the source that was run.</p>}
                        {recovered && <p className="text-muted-foreground">Recovered from the receipt chain: run {lastReceipt.runId} at {lastReceipt.ts}, revision {lastReceipt.revision}{recoveredStale ? " — the cell text has changed since" : ""}.</p>}
                        {(runView?.stale || recoveredStale) && <Badge variant="outline" className="mb-1 border-accent text-accent">Result from an older version of this cell</Badge>}
                        {counts && <div className={runView?.stale || recoveredStale ? "opacity-60" : ""}><CountsBars rows={counts.rows} total={counts.total} /></div>}
                        <Provenance live={live?.result ?? null} liveAt={live?.at ?? null} recovered={recovered ? lastReceipt : null} />
                        <div className="mt-1 flex flex-wrap gap-2">
                          {(["run", "receipt", "diagnostics", "history"] as const).map((t) => (
                            <button key={t} className={`underline-offset-2 hover:underline ${detail?.cellId === cell.id && detail.tab === t ? "font-semibold text-foreground" : "text-muted-foreground"}`} onClick={() => setDetail((d) => (d?.cellId === cell.id && d.tab === t ? null : { cellId: cell.id, tab: t }))}>
                              {t === "history" ? `history (${past.length})` : t}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {cell.type === "dnalang" && !live && !lastReceipt && compiles[cell.id] && detail?.cellId !== cell.id && (
                      <div className="border-t border-border px-3 py-1 text-xs"><button className="text-muted-foreground hover:underline" onClick={() => setDetail({ cellId: cell.id, tab: "diagnostics" })}>compiler output</button></div>
                    )}

                    {detail?.cellId === cell.id && (
                      <div className="border-t border-border p-3">
                        {detail.tab === "run" && <RunPanel run={runView} />}
                        {detail.tab === "receipt" && (runView ? <ReceiptPanel run={runView} localSha={shaNow} /> : lastReceipt ? <RecoveredReceipt run={lastReceipt} /> : null)}
                        {detail.tab === "diagnostics" && <DiagnosticsPanel compile={compiles[cell.id]?.result ?? (live?.result ? rec(live.result).compile : null)} stale={(compiles[cell.id]?.source ?? live?.source) !== cell.source} onExplain={() => setAssist((a) => ({ ...a, cellId: cell.id, action: "explain_diagnostic" }))} onJump={() => undefined} />}
                        {detail.tab === "history" && <RunHistory runs={past} picked={compare[cell.id] ?? []} onPick={(ids) => setCompare((c) => ({ ...c, [cell.id]: ids }))} currentSha={shaNow} />}
                      </div>
                    )}

                    {assist.cellId === cell.id && (
                      <div className="space-y-2 border-t border-border p-3">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-medium">AURA</span>
                          <select aria-label="AURA action" value={assist.action} onChange={(e) => setAssist((a) => ({ ...a, action: e.target.value }))} className="rounded border border-border bg-background px-1 py-0.5">
                            <option value="propose_change">Propose a change</option>
                            <option value="explain_selection">Explain selection / cell</option>
                            <option value="explain_diagnostic">Explain the compiler error</option>
                            <option value="generate_example">Generate an example</option>
                          </select>
                          <label className="flex items-center gap-1"><input type="checkbox" checked={assist.includeNotebookContext} onChange={(e) => setAssist((a) => ({ ...a, includeNotebookContext: e.target.checked }))} /> include notebook &amp; Ctx cells ({contextCells.size})</label>
                          <label className="flex items-center gap-1"><input type="checkbox" checked={assist.allowCloud} onChange={(e) => setAssist((a) => ({ ...a, allowCloud: e.target.checked }))} /> allow cloud models</label>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Context: {assist.includeNotebookContext ? `notebook "${nb.title}" (${nb.cells.length} cells, ${contextCells.size} Ctx-pinned)` : "active cell only"}
                          {cellSelections[cell.id] ? ` · highlighted selection (${cellSelections[cell.id].length} chars)` : " · full cell source"}
                        </p>
                        {!assist.action.startsWith("explain") && <Input aria-label="Instruction for AURA" placeholder="what to change" value={assist.instruction} onChange={(e) => setAssist((a) => ({ ...a, instruction: e.target.value }))} className="h-8" />}
                        <Button size="sm" disabled={assist.pending} onClick={() => void askAssist(cell)}>{assist.pending ? "Waiting for the model…" : "Ask AURA"}</Button>
                        {assist.status && !assist.failure && <p role="status" className="text-sm">{assist.status}</p>}
                        {assist.failure && (
                          <div role="status" data-aura-failure={assist.failure.kind} className="rounded border border-destructive/50 bg-destructive/10 p-2.5 text-xs">
                            <p className="font-medium text-destructive">{assist.failure.message}</p>
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              {assist.failure.canRetryCellOnly && (
                                <Button size="sm" variant="outline" className="h-7 text-xs" disabled={assist.pending} onClick={() => void askAssist(cell, false)}>
                                  Retry on active cell only
                                </Button>
                              )}
                              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAssist((a) => ({ ...a, failure: null, status: null, text: null }))}>
                                Clear message
                              </Button>
                            </div>
                          </div>
                        )}
                        {assist.text && <Section title="Model output (not verified)"><pre className="whitespace-pre-wrap break-words font-sans text-sm">{assist.text}</pre><ModelLine route={assist.route} /></Section>}
                        {assist.proposal && (
                          <div className="space-y-1.5">
                            <p className="text-xs text-muted-foreground">
                              Target cell <span className="font-mono">[{idx + 1}] {assist.proposal.targetCellId}</span> · Intended change: <span className="text-foreground">{assist.proposal.intendedChange}</span>
                            </p>
                            {assist.proposal.diagnostics.length > 0 && (
                              <ul className="list-disc pl-4 font-mono text-[11px] text-destructive">
                                {assist.proposal.diagnostics.slice(0, 4).map((d, di) => <li key={di}>{d.line ? `line ${d.line}: ` : ""}{d.message}</li>)}
                              </ul>
                            )}
                            <ProposalDiff proposal={assist.proposal} canAccept={assist.proposal.baseText === cell.source} onAccept={() => acceptAssist(cell)} onDismiss={() => setAssist((a) => ({ ...a, proposal: null }))} />
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                  <InsertBar onAdd={(t) => addCell(idx + 1, t)} />
                </div>
              )
            })}
          </>}

          <p aria-live="polite" className="sr-only">{logLines.at(-1)?.text ?? ""}</p>
          <details className="rounded border border-border p-2 text-xs">
            <summary className="cursor-pointer text-muted-foreground">Activity ({logLines.length})</summary>
            <ol className="mt-2 max-h-60 space-y-0.5 overflow-auto font-mono">
              {logLines.map((l, i) => <li key={i} className={l.level === "error" ? "text-destructive" : ""}>{l.at} {l.who === "osiris" ? "Quantum Agent Lab" : "page"}: {l.text}</li>)}
            </ol>
          </details>
        </main>
      </div>
    </div>
  )
}

function InsertBar({ onAdd }: { onAdd: (t: Cell["type"]) => void }) {
  return (
    <div className="group flex justify-center gap-2 py-0.5 opacity-40 hover:opacity-100 focus-within:opacity-100">
      <button className="rounded px-2 text-xs text-muted-foreground hover:bg-muted" onClick={() => onAdd("dnalang")}>+ DNA-Lang</button>
      <button className="rounded px-2 text-xs text-muted-foreground hover:bg-muted" onClick={() => onAdd("markdown")}>+ Text</button>
    </div>
  )
}

function CodeArea({ index, value, code, onChange, onSelectText }: { index: number; value: string; code: boolean; onChange: (v: string) => void; onSelectText: (snip: string) => void }) {
  const taRef = useRef<HTMLTextAreaElement>(null)
  const onSelectRef = useRef(onSelectText)
  onSelectRef.current = onSelectText
  const rows = Math.min(30, Math.max(3, value.split("\n").length + 1))
  const captureSelection = (el: HTMLTextAreaElement) => {
    const start = el.selectionStart ?? 0, end = el.selectionEnd ?? 0
    if (end > start) onSelectRef.current(el.value.slice(start, end))
    else if (document.activeElement === el) onSelectRef.current("")
  }
  useEffect(() => {
    const el = taRef.current
    if (!el) return
    const h = () => captureSelection(el)
    el.addEventListener("select", h)
    return () => el.removeEventListener("select", h)
  }, [])
  if (!code) {
    return (
      <textarea
        ref={taRef}
        aria-label={`Cell ${index} text source`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onSelect={(e) => captureSelection(e.currentTarget)}
        onKeyUp={(e) => captureSelection(e.currentTarget)}
        onMouseUp={(e) => captureSelection(e.currentTarget)}
        rows={rows}
        className="block w-full resize-y bg-transparent px-3 py-2 font-mono text-sm outline-none"
        spellCheck
      />
    )
  }
  return (
    <div className="relative font-mono text-sm">
      <pre aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-3 py-2">{spanTokens(paint(value)).map((t, i) => (t.className ? <span key={i} className={t.className}>{t.text}</span> : t.text))}{"\n"}</pre>
      <textarea
        ref={taRef}
        aria-label={`Cell ${index} DNA-Lang source`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onSelect={(e) => captureSelection(e.currentTarget)}
        onKeyUp={(e) => captureSelection(e.currentTarget)}
        onMouseUp={(e) => captureSelection(e.currentTarget)}
        rows={rows}
        spellCheck={false}
        className="relative block w-full resize-y whitespace-pre-wrap break-words bg-transparent px-3 py-2 text-transparent caret-foreground outline-none selection:bg-primary/30"
      />
    </div>
  )
}

function CountsBars({ rows, total }: { rows: { outcome: string; count: number; share: number }[]; total: number }) {
  return (
    <div className="mt-1 space-y-0.5" aria-label="Measurement counts">
      {rows.map((r) => (
        <div key={r.outcome} className="flex items-center gap-2">
          <span className="w-16 font-mono">{r.outcome}</span>
          <div className="h-3 flex-1 rounded bg-muted"><div className="h-3 rounded bg-primary/70" style={{ width: `${(r.share * 100).toFixed(2)}%` }} /></div>
          <span className="w-28 text-right font-mono">{r.count} ({(r.share * 100).toFixed(1)}%)</span>
        </div>
      ))}
      <p className="text-muted-foreground">{total} shots · computational-basis counts from the simulator; they do not establish state fidelity.</p>
    </div>
  )
}

function RecoveredReceipt({ run }: { run: CellRun }) {
  return (
    <Section title="Receipt (from the Quantum Agent Lab receipt chain)">
      <dl className="grid grid-cols-[140px_1fr] gap-1 font-mono text-xs">
        <dt className="text-muted-foreground">Run id</dt><dd>{run.runId}</dd>
        <dt className="text-muted-foreground">Kind</dt><dd>{run.kind}</dd>
        <dt className="text-muted-foreground">Time</dt><dd>{run.ts}</dd>
        <dt className="text-muted-foreground">Revision</dt><dd>{run.revision}</dd>
        <dt className="text-muted-foreground">Cell source</dt><dd className="break-all">{run.cellSourceSha256}</dd>
        <dt className="text-muted-foreground">Entry hash</dt><dd className="break-all">{run.receiptHash}</dd>
      </dl>
    </Section>
  )
}

function RunHistory({ runs, picked, onPick, currentSha }: { runs: CellRun[]; picked: string[]; onPick: (ids: string[]) => void; currentSha: string | null }) {
  if (!runs.length) return <p className="text-xs text-muted-foreground">No receipted runs of this cell yet.</p>
  const toggle = (id: string) => onPick(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id].slice(-2))
  const [a, b] = picked.map((id) => runs.find((r) => r.runId === id)).filter(Boolean) as CellRun[]
  const cmp = a?.counts && b?.counts ? compareCounts(a.counts, b.counts) : null
  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground">Pick two runs to compare.</p>
      <div className="overflow-x-auto"><table className="w-full">
        <thead className="text-left text-muted-foreground"><tr><th></th><th>Run</th><th>Time</th><th>Rev</th><th>Source</th><th className="text-right">Shots</th></tr></thead>
        <tbody>
          {[...runs].reverse().map((r) => (
            <tr key={r.runId}>
              <td><input type="checkbox" aria-label={`compare ${r.runId}`} checked={picked.includes(r.runId)} onChange={() => toggle(r.runId)} /></td>
              <td className="font-mono">{r.runId}</td><td>{r.ts}</td><td>{r.revision}</td>
              <td className="font-mono">{r.cellSourceSha256.replace("sha256:", "").slice(0, 10)}{currentSha && r.cellSourceSha256 === `sha256:${currentSha}` ? " (current)" : ""}</td>
              <td className="text-right">{r.shots ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      {cmp && (
        <Section title={`Comparison: ${a.runId} vs ${b.runId}`}>
          <table className="w-full font-mono">
            <thead className="text-left text-muted-foreground"><tr><th>Outcome</th><th className="text-right">A</th><th className="text-right">B</th></tr></thead>
            <tbody>{cmp.rows.map((r) => <tr key={r.outcome}><td>{r.outcome}</td><td className="text-right">{(r.a * 100).toFixed(2)}%</td><td className="text-right">{(r.b * 100).toFixed(2)}%</td></tr>)}</tbody>
          </table>
          <p className="mt-1">Total variation distance between the two count distributions: {cmp.tvd.toFixed(4)}</p>
          <p className="text-muted-foreground">{a.cellSourceSha256 === b.cellSourceSha256 ? "Same cell source in both runs: any difference comes from the seed or shot count." : "The cell source differs between the runs."}</p>
        </Section>
      )}
    </div>
  )
}

// ── browser drafts of unsaved work (this browser only; never sent anywhere) ──
const draftKey = (fileId: string) => `osiris-notebook-draft:${fileId}`
function writeDraft(fileId: string, text: string, baseRevision: number) {
  try { window.localStorage.setItem(draftKey(fileId), JSON.stringify({ text, baseRevision, at: new Date().toISOString() })) } catch { /* storage unavailable */ }
}
function clearDraft(fileId: string) { try { window.localStorage.removeItem(draftKey(fileId)) } catch { /* ignore */ } }
function readDraft(fileId: string, stored: string): { text: string; baseRevision: number } | null {
  try {
    const d = JSON.parse(window.localStorage.getItem(draftKey(fileId)) ?? "null")
    if (!d || typeof d.text !== "string" || typeof d.baseRevision !== "number" || d.text === stored) return null
    return parseNotebook(d.text).ok ? { text: d.text, baseRevision: d.baseRevision } : null
  } catch { return null }
}

/** What a result does and does not establish. Compilation, execution and scientific correctness are separate. */
function Provenance({ live, liveAt, recovered }: { live: unknown | null; liveAt: string | null; recovered: CellRun | null }) {
  const r = rec(live), sim = rec(r.simulation), b = rec(r.source_binding), rcpt = rec(r.receipt)
  const compiled = live ? rec(r.compile).ok === true : recovered ? true : null
  const executed = live ? r.status === "COMPLETED" : recovered ? true : null
  const backend = typeof sim.backend === "string" ? sim.backend : recovered ? "Quantum Agent Lab simulator (from receipt)" : null
  const ts = typeof rcpt.ts === "string" ? rcpt.ts : liveAt ?? recovered?.ts ?? null
  const receiptHash = typeof rcpt.hash === "string" ? rcpt.hash : recovered?.receiptHash ?? null
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px]">
      <dt className="text-muted-foreground">Compiled</dt><dd>{compiled === null ? "—" : compiled ? "yes (dnalang accepted it)" : "no"}</dd>
      <dt className="text-muted-foreground">Executed</dt><dd>{executed === null ? "—" : executed ? `yes, SIMULATED${backend ? ` on ${backend}` : ""}; no hardware` : "no"}</dd>
      <dt className="text-muted-foreground">Correct?</dt><dd>Not assessed. Counts show what this circuit does, not whether it does what you intended.</dd>
      <dt className="text-muted-foreground">Run</dt>
      <dd className="break-all font-mono">{live ? `${String(r.run_id ?? "—")} · r${String(b.revision ?? "—")} · ${String(sim.shots ?? rec(r.requested).shots ?? "—")} shots · seed ${String(sim.seed ?? rec(r.requested).seed ?? "—")}${ts ? ` · ${ts}` : ""}` : recovered ? `${recovered.runId} · r${recovered.revision} · ${recovered.shots ?? "?"} shots · seed ${recovered.seed ?? "?"} · ${recovered.ts}` : "—"}</dd>
      {receiptHash && <><dt className="text-muted-foreground">Receipt</dt><dd className="break-all font-mono">sha256:{receiptHash.replace(/^sha256:/, "")}</dd></>}
    </dl>
  )
}

"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { QuantumButton } from "@/components/ui/quantum-button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { ChevronRight, Dna, FileCode2, Play, Plus, RefreshCw, Save, ShieldCheck, Terminal, Trash2, X } from "lucide-react"
import { highlightDnaLang } from "@/lib/osiris/highlight"
import {
  BELL_TEMPLATE, LEGACY_EXAMPLE, LEGACY_EXAMPLE_LABEL, MAX_FILE_BYTES, SAVE_STATUS_LABEL,
  acceptProposal, applySaveResponse, diagnosticsOf, draftKey, draftOffer, editText, isDirty, parseDraft, saveStatus, utf8Bytes, validPath,
  type Diagnostic, type Draft, type EditorDocument, type Proposal, type RunState, type SaveResponse, type StoredFile,
} from "@/lib/osiris/editor-model"
import {
  CircuitPanel, CountsPanel, DiagnosticsPanel, Empty, ModelLine, ProposalDiff, ReceiptPanel, RunPanel, Section, SyntaxGuide,
  runBadgeClass, runStateText, type RunView,
} from "./panels"
import { OsirisCopilotPanel } from "@/components/workbench/osiris-copilot-panel"
import { OsirisResearchRadarPanel } from "@/components/workbench/osiris-research-radar"
import { OsirisZenodoPublishModal, type ZenodoDepositSuccess } from "@/components/workbench/osiris-zenodo-publish-modal"

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {})

const KEYWORDS = new Set(["organism", "meta", "gene", "on", "genome", "fitness", "wait", "echo", "cleave", "barrier", "dna", "metrics", "true", "false"])
const GATES = new Set(["helix", "bond", "twist", "fold", "splice", "h", "x", "y", "z", "s", "t", "sx", "rx", "ry", "rz", "cx", "cz", "swap"])
const TYPES = new Set(["angle", "duration", "int"])
const paint = (code: string) => highlightDnaLang(code, {
  word: (w) => { const l = w.toLowerCase(); return KEYWORDS.has(l) ? "text-primary font-medium" : GATES.has(w) ? "text-secondary" : TYPES.has(l) ? "text-accent" : undefined },
  string: "text-chart-5", comment: "text-muted-foreground italic", number: "text-chart-4",
})

interface ApiOk extends Rec { ok: true }
interface ApiFail { ok: false; status: number; kind: string; error: string }
async function api(action: string | null, payload: Rec = {}): Promise<ApiOk | ApiFail> {
  try {
    const res = await fetch("/api/osiris/editor", action === null ? { cache: "no-store" } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...payload }), cache: "no-store",
    })
    const data = rec(await res.json().catch(() => null))
    if (res.ok && data.ok === true) return data as ApiOk
    return { ok: false, status: res.status, kind: typeof data.kind === "string" ? data.kind : "ERROR", error: typeof data.error === "string" ? data.error : `Request failed (HTTP ${res.status}).` }
  } catch {
    return { ok: false, status: 0, kind: "NETWORK", error: "This page could not reach its own server." }
  }
}

async function sha256Hex(text: string): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
  } catch { return null }
}

const storedFile = (row: Rec): StoredFile => ({ id: String(row.id), projectId: String(row.project_id), path: String(row.path), revision: Number(row.revision), contentSha256: String(row.content_sha256) })

const scratchDoc = (): EditorDocument => ({ key: "scratch", kind: "scratch", title: "scratch.dna", text: BELL_TEMPLATE, stored: null, storedText: null, lastSave: null, draftWritten: false, readOnly: false })
const legacyDoc = (): EditorDocument => ({ key: "legacy", kind: "legacy", title: "legacy-example (read-only)", text: LEGACY_EXAMPLE, stored: null, storedText: null, lastSave: null, draftWritten: false, readOnly: true })

interface LogEvent { ts: string; source: "client" | "osiris"; level: "info" | "error"; text: string }
interface CompileState { result: unknown; text: string }
interface RunRecord { state: RunState; result: unknown | null; message: string | null; text: string | null; sha: string | null }
interface Project { id: string; name: string }
interface FileRow { id: string; path: string; revision: number }

export default function EditorPage() {
  const [info, setInfo] = useState<Rec | null>(null)
  const [connection, setConnection] = useState<{ state: "checking" | "connected" | "unavailable"; message: string }>({ state: "checking", message: "Checking the OSIRIS service…" })
  const [user, setUser] = useState<{ id: string; email: string | null } | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [projectId, setProjectId] = useState<string>("")
  const [files, setFiles] = useState<FileRow[]>([])
  const [docs, setDocs] = useState<EditorDocument[]>([scratchDoc()])
  const [activeKey, setActiveKey] = useState("scratch")
  const [compiles, setCompiles] = useState<Record<string, CompileState>>({})
  const [runs, setRuns] = useState<Record<string, RunRecord>>({})
  const [offers, setOffers] = useState<Record<string, { draft: Draft; stale: boolean }>>({})
  const [events, setEvents] = useState<LogEvent[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [panel, setPanel] = useState("diagnostics")
  const [shots, setShots] = useState(2000)
  const [auth, setAuth] = useState({ email: "", code: "", step: "email" as "email" | "code", message: "" })
  const [newName, setNewName] = useState({ project: "", file: "" })
  const [assist, setAssist] = useState<{ action: string; instruction: string; allowCloud: boolean; pending: boolean; text: string | null; route: unknown; status: string | null; proposal: Proposal | null; forKey: string | null }>(
    { action: "explain_selection", instruction: "", allowCloud: false, pending: false, text: null, route: null, status: null, proposal: null, forKey: null })
  const [copilotPrompt, setCopilotPrompt] = useState<string | null>(null)
  const [zenodoModalOpen, setZenodoModalOpen] = useState(false)
  const [lastZenodoDoi, setLastZenodoDoi] = useState<ZenodoDepositSuccess | null>(null)
  const [localSha, setLocalSha] = useState<string | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const gutterRef = useRef<HTMLDivElement>(null)
  const docsRef = useRef(docs)
  docsRef.current = docs

  const active = docs.find((d) => d.key === activeKey) ?? docs[0]
  const status = saveStatus(active)
  const compile = compiles[active.key] ?? null
  const run = runs[active.key] ?? null
  const files_ = rec(info?.files)
  const filesConfigured = files_.configured === true
  const localStandIn = files_.target === "local-stand-in"
  const compilerVersion = typeof rec(info?.compiler).version === "string" ? (rec(info?.compiler).version as string) : null
  const limits = rec(rec(info?.simulator).limits)
  const maxShots = typeof limits.shots === "number" ? limits.shots : 100000

  const log = useCallback((source: LogEvent["source"], text: string, level: LogEvent["level"] = "info") => {
    setEvents((prev) => [...prev.slice(-199), { ts: new Date().toISOString().slice(11, 19), source, level, text }])
  }, [])
  const updateDoc = useCallback((key: string, fn: (d: EditorDocument) => EditorDocument) => setDocs((prev) => prev.map((d) => (d.key === key ? fn(d) : d))), [])

  // ── connection and session ──
  const refreshInfo = useCallback(async () => {
    const res = await api(null)
    if (res.ok) {
      setInfo(rec(res.info)); setConnection({ state: "connected", message: "" })
      const u = rec(res.user)
      setUser(typeof u.id === "string" ? { id: u.id, email: typeof u.email === "string" ? u.email : null } : null)
    } else {
      setInfo(null); setUser(null); setConnection({ state: "unavailable", message: res.error })
    }
  }, [])
  useEffect(() => { void refreshInfo() }, [refreshInfo])

  const loadProjects = useCallback(async () => {
    const res = await api("projects.list")
    if (!res.ok) { log("osiris", `Projects could not be listed: ${res.error}`, "error"); if (res.status === 401) setUser(null); return }
    const list = (Array.isArray(res.projects) ? (res.projects as Rec[]) : []).map((p) => ({ id: String(p.id), name: String(p.name) }))
    setProjects(list)
    setProjectId((current) => {
      if (current && list.some((p) => p.id === current)) return current
      const wanted = new URLSearchParams(window.location.search).get("project")
      return list.find((p) => p.id === wanted)?.id ?? list[0]?.id ?? ""
    })
  }, [log])
  useEffect(() => { if (user) void loadProjects(); else { setProjects([]); setProjectId(""); setFiles([]) } }, [user, loadProjects])

  const loadFiles = useCallback(async (pid: string) => {
    if (!pid) { setFiles([]); return }
    const res = await api("files.list", { project_id: pid })
    if (!res.ok) { log("osiris", `Files could not be listed: ${res.error}`, "error"); return }
    setFiles((Array.isArray(res.files) ? (res.files as Rec[]) : []).map((f) => ({ id: String(f.id), path: String(f.path), revision: Number(f.revision) })))
  }, [log])
  useEffect(() => { void loadFiles(projectId) }, [projectId, loadFiles])

  // ── sign-in ──
  const requestCode = async () => {
    setBusy("auth")
    const res = await api("auth.request", { email: auth.email })
    setBusy(null)
    if (!res.ok) { setAuth((a) => ({ ...a, message: res.error })); return }
    setAuth((a) => ({ ...a, step: "code", message: localStandIn ? "Local stand-in: no email is sent. Read the code from the stand-in's outbox.log file." : "A code was requested from the auth service. This page cannot confirm that the email was delivered." }))
    log("osiris", "Sign-in code requested.")
  }
  const verifyCode = async () => {
    setBusy("auth")
    const res = await api("auth.verify", { email: auth.email, code: auth.code.trim() })
    setBusy(null)
    if (!res.ok) { setAuth((a) => ({ ...a, message: res.error })); return }
    setAuth({ email: "", code: "", step: "email", message: "" })
    log("osiris", "Signed in.")
    await refreshInfo()
  }
  const signOut = async () => {
    if (docsRef.current.some(isDirty) && !window.confirm("Some files have unsaved changes. Sign out anyway? Local drafts stay in this browser.")) return
    await api("auth.signout")
    setUser(null); setDocs((prev) => prev.filter((d) => d.kind !== "file")); setActiveKey("scratch")
    log("client", "Signed out.")
  }

  // ── files ──
  const openFile = async (id: string) => {
    if (docsRef.current.some((d) => d.key === id)) { setActiveKey(id); return }
    const res = await api("files.open", { file_id: id })
    if (!res.ok) { log("osiris", `Open failed: ${res.error}`, "error"); return }
    const row = rec(res.file), content = String(row.content ?? ""), stored = storedFile(row)
    setDocs((prev) => [...prev.filter((d) => d.key !== id), { key: id, kind: "file", title: stored.path, text: content, stored, storedText: content, lastSave: null, draftWritten: false, readOnly: false }])
    setActiveKey(id)
    log("osiris", `Opened ${stored.path} at stored revision ${stored.revision}.`)
    let draft: Draft | null = null
    try { draft = parseDraft(window.localStorage.getItem(draftKey(id))) } catch { /* storage unavailable */ }
    const offer = draftOffer(draft, { revision: stored.revision, text: content })
    setOffers((prev) => { const next = { ...prev }; if (offer) next[id] = offer; else delete next[id]; return next })
  }
  const createProject = async () => {
    const name = newName.project.trim()
    if (!name) return
    const res = await api("projects.create", { name })
    if (!res.ok) { log("osiris", `Project was not created: ${res.error}`, "error"); return }
    setNewName((n) => ({ ...n, project: "" }))
    log("osiris", `Project "${name}" created.`)
    await loadProjects(); setProjectId(String(rec(res.project).id))
  }
  const createFile = async () => {
    const path = newName.file.trim()
    if (!validPath(path)) { log("client", "File path must be relative, with segments of letters, digits, '_', '-' and '.', separated by '/'.", "error"); return }
    const content = active.kind === "scratch" ? active.text : BELL_TEMPLATE
    const res = await api("files.create", { project_id: projectId, path, content })
    if (!res.ok) { log("osiris", `File was not created: ${res.error}`, "error"); return }
    setNewName((n) => ({ ...n, file: "" }))
    log("osiris", `Created ${path} (revision 1) from ${active.kind === "scratch" ? "the scratch buffer" : "the Bell template"}.`)
    await loadFiles(projectId); await openFile(String(rec(res.file).id))
  }
  const deleteFile = async (f: FileRow) => {
    if (!window.confirm(`Delete ${f.path}? This removes the stored file permanently; earlier revisions are not kept.`)) return
    const res = await api("files.delete", { file_id: f.id })
    if (!res.ok) { log("osiris", `Delete failed: ${res.error}`, "error"); return }
    try { window.localStorage.removeItem(draftKey(f.id)) } catch { /* ignore */ }
    setDocs((prev) => prev.filter((d) => d.key !== f.id)); setActiveKey((k) => (k === f.id ? "scratch" : k))
    log("osiris", `Deleted ${f.path}.`)
    await loadFiles(projectId)
  }

  const save = useCallback(async (key: string, overwriteRevision?: number) => {
    const doc = docsRef.current.find((d) => d.key === key)
    if (!doc) return
    if (doc.kind !== "file" || !doc.stored) { log("client", doc.readOnly ? "This document is read-only." : "The scratch buffer is not stored. Sign in and create a file to save it.", "error"); return }
    if (utf8Bytes(doc.text) > MAX_FILE_BYTES) { log("client", "Not saved: the file is larger than 64 KiB.", "error"); return }
    const sent = doc.text, base = overwriteRevision ?? doc.stored.revision
    setBusy("save")
    const res = await api("files.save", { file_id: doc.stored.id, base_revision: base, content: sent })
    setBusy(null)
    let response: SaveResponse
    if (!res.ok) response = { status: "ERROR", message: res.error }
    else if (res.status === "SAVED") response = { status: "SAVED", file: storedFile(rec(res.file)) }
    else if (res.status === "CONFLICT") response = { status: "CONFLICT", currentRevision: Number(rec(res.current).revision) }
    else response = { status: "ERROR", message: "OSIRIS did not confirm the save." }
    updateDoc(key, (d) => applySaveResponse(d, sent, response))
    if (response.status === "SAVED") {
      try { window.localStorage.removeItem(draftKey(key)) } catch { /* ignore */ }
      setOffers((prev) => { const next = { ...prev }; delete next[key]; return next })
      log("osiris", `Saved ${doc.title} as revision ${response.file.revision} (SHA-256 ${response.file.contentSha256.slice(0, 12)}…).`)
      void loadFiles(doc.stored.projectId)
    } else if (response.status === "CONFLICT") {
      log("osiris", `Not saved: ${doc.title} is stored at revision ${response.currentRevision}, newer than the revision ${base} this tab loaded.`, "error")
    } else {
      log("osiris", `Save failed, nothing was stored: ${response.message}`, "error")
      if (!res.ok && res.status === 401) setUser(null)
    }
  }, [loadFiles, log, updateDoc])

  const reloadStored = async (key: string) => {
    const res = await api("files.open", { file_id: key })
    if (!res.ok) { log("osiris", `Reload failed: ${res.error}`, "error"); return }
    const row = rec(res.file), content = String(row.content ?? ""), stored = storedFile(row)
    updateDoc(key, (d) => ({ ...d, text: content, stored, storedText: content, lastSave: null, draftWritten: false }))
    try { window.localStorage.removeItem(draftKey(key)) } catch { /* ignore */ }
    log("osiris", `Loaded stored revision ${stored.revision} of ${stored.path}; the text that was in the editor was discarded.`)
  }

  // Ctrl/Cmd+S, and a warning before leaving with unsaved changes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save(activeKey) } }
    const onLeave = (e: BeforeUnloadEvent) => { if (docsRef.current.some(isDirty)) e.preventDefault() }
    window.addEventListener("keydown", onKey); window.addEventListener("beforeunload", onLeave)
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("beforeunload", onLeave) }
  }, [activeKey, save])

  // Local draft of unsaved changes: this browser only, and labelled as such.
  useEffect(() => {
    if (active.kind !== "file" || !active.stored || !isDirty(active) || active.draftWritten) return
    const { key, text, stored } = active
    const timer = setTimeout(() => {
      try {
        window.localStorage.setItem(draftKey(key), JSON.stringify({ text, baseRevision: stored.revision, savedAt: new Date().toISOString() }))
        updateDoc(key, (d) => (d.text === text ? { ...d, draftWritten: true } : d))
      } catch { /* storage unavailable: the status stays "Unsaved changes" */ }
    }, 600)
    return () => clearTimeout(timer)
  }, [active, updateDoc])

  useEffect(() => { let live = true; void sha256Hex(run?.text ?? "").then((h) => { if (live) setLocalSha(run?.text == null ? null : h) }); return () => { live = false } }, [run?.text])

  // ── compiler and simulator ──
  const validate = async () => {
    const key = active.key, text = active.text
    setBusy("compile"); setPanel("diagnostics")
    log("client", `Validation requested for ${active.title}.`)
    const res = await api("compile", { source: text })
    setBusy(null)
    if (!res.ok) { log("osiris", `Validation did not run: ${res.error}`, "error"); return }
    setCompiles((prev) => ({ ...prev, [key]: { result: res.result, text } }))
    const errors = diagnosticsOf(res.result).filter((d) => d.severity === "error")
    log("osiris", rec(res.result).ok === true ? `Compiler accepted ${active.title}.` : `Compiler rejected ${active.title}: ${errors.length} error(s). Nothing was lowered.`, rec(res.result).ok === true ? "info" : "error")
  }

  const simulate = async () => {
    const doc = active
    if (doc.kind === "legacy") return
    if (doc.kind === "file" && isDirty(doc)) { log("client", "Save first: a project file is simulated from a stored revision, not from unsaved text.", "error"); return }
    const key = doc.key, text = doc.text
    setBusy("run"); setPanel("run")
    setRuns((prev) => ({ ...prev, [key]: { state: "RUNNING", result: null, message: "Waiting for OSIRIS. The request is synchronous: it is not queued and cannot be cancelled.", text, sha: null } }))
    log("client", doc.stored ? `Simulation requested for ${doc.title}, stored revision ${doc.stored.revision}, ${shots} shots.` : `Simulation requested for the scratch buffer (not a stored file), ${shots} shots.`)
    const res = doc.stored ? await api("run.file", { file_id: doc.stored.id, revision: doc.stored.revision, shots }) : await api("run.scratch", { source: text, shots })
    setBusy(null)
    let record: RunRecord
    if (!res.ok) {
      record = { state: res.status === 503 || res.status === 0 ? "UNAVAILABLE" : "FAILED", result: null, message: res.error, text, sha: null }
      log("osiris", `Simulation did not run: ${res.error}`, "error")
    } else {
      const result = rec(res.result), st = result.status
      if (st === "COMPLETED") { record = { state: "SUCCEEDED", result, message: null, text, sha: null }; log("osiris", `Simulation ${String(result.run_id)} completed (SIMULATED). Receipt ${String(rec(result.receipt).hash).slice(0, 12)}….`) }
      else if (st === "REVISION_MISMATCH") { record = { state: "REJECTED", result: null, message: `Nothing was executed: the stored file is now at revision ${String(rec(result.current).revision)}, not the revision this tab holds. Reload the file.`, text, sha: null }; log("osiris", "Simulation refused: stored revision changed.", "error") }
      else if (st === "REJECTED") { record = { state: "REJECTED", result, message: "Rejected before execution (compile errors or a simulator limit). Nothing was run.", text, sha: null }; setCompiles((prev) => ({ ...prev, [key]: { result: result.compile, text } })); log("osiris", "Simulation rejected before execution.", "error") }
      else { record = { state: "FAILED", result, message: "A stage after admission failed. There are no results.", text, sha: null }; log("osiris", `Simulation ${String(result.run_id)} failed.`, "error") }
    }
    setRuns((prev) => ({ ...prev, [key]: record }))
  }

  // ── assistance ──
  const askAssist = async (override?: { action: string; diagnostic?: string }) => {
    const action = override?.action ?? assist.action
    const ta = textareaRef.current
    const selection = ta ? active.text.slice(ta.selectionStart, ta.selectionEnd) : ""
    if (action === "explain_selection" && !selection.trim()) { setAssist((a) => ({ ...a, status: "Select some text in the editor first.", text: null, proposal: null })); return }
    const base = active.text, key = active.key
    setAssist((a) => ({ ...a, action, pending: true, status: null, text: null, route: null, proposal: null, forKey: key })); setPanel("assist")
    log("client", `Assistance requested (${action})${assist.allowCloud ? ", cloud models allowed" : ", local models only"}.`)
    const res = await api("assist", { assist_action: action, source: base, selection, diagnostic: override?.diagnostic, instruction: assist.instruction, allow_cloud: assist.allowCloud })
    if (!res.ok) { setAssist((a) => ({ ...a, pending: false, status: res.error })); log("osiris", `Assistance failed: ${res.error}`, "error"); return }
    const r = rec(res.result)
    if (r.status !== "ANSWERED") { setAssist((a) => ({ ...a, pending: false, status: "No model is available for this request. Editing, saving, validation and simulation do not depend on it.", route: r.route })); log("osiris", "Assistance unavailable: no model answered.", "error"); return }
    const route = rec(r.route)
    const proposal: Proposal | null = typeof r.proposed_source === "string" && action !== "explain_selection" && action !== "explain_diagnostic"
      ? { baseText: base, proposedText: r.proposed_source, compiles: typeof r.proposal_compiles === "boolean" ? r.proposal_compiles : null, model: typeof route.resolved_model === "string" ? route.resolved_model : null, leftDevice: typeof route.left_device === "boolean" ? route.left_device : null }
      : null
    setAssist((a) => ({ ...a, pending: false, text: typeof r.text === "string" ? r.text : null, route: r.route, proposal, status: null }))
    log("osiris", `Assistance answered by ${String(route.resolved_model)}${proposal ? "; a change is proposed and awaits your decision" : ""}.`)
  }
  const acceptAssist = () => {
    if (!assist.proposal || assist.forKey !== active.key) return
    const next = acceptProposal(active, assist.proposal)
    if (next === null) return
    updateDoc(active.key, (d) => editText(d, next))
    setAssist((a) => ({ ...a, proposal: null }))
    log("client", "Proposed change accepted into the editor. It is not saved and nothing was run.")
  }

  const closeTab = (key: string) => {
    const doc = docs.find((d) => d.key === key)
    if (!doc || key === "scratch") return
    if (isDirty(doc) && !window.confirm(`${doc.title} has unsaved changes. Close it? A local draft stays in this browser.`)) return
    setDocs((prev) => prev.filter((d) => d.key !== key)); if (activeKey === key) setActiveKey("scratch")
  }
  const showLegacy = () => { setDocs((prev) => (prev.some((d) => d.key === "legacy") ? prev : [...prev, legacyDoc()])); setActiveKey("legacy") }
  const openTemplate = () => { updateDoc("scratch", (d) => ({ ...d, text: BELL_TEMPLATE })); setActiveKey("scratch") }
  const jumpTo = (line: number) => {
    const ta = textareaRef.current
    if (!ta) return
    const offset = active.text.split("\n").slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0)
    ta.focus(); ta.setSelectionRange(offset, offset); ta.scrollTop = Math.max(0, (line - 4) * 24)
  }
  const syncScroll = () => {
    const ta = textareaRef.current
    if (!ta) return
    if (overlayRef.current) { overlayRef.current.scrollTop = ta.scrollTop; overlayRef.current.scrollLeft = ta.scrollLeft }
    if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop
  }

  const compileStale = compile !== null && compile.text !== active.text
  const errorLines = useMemo(() => new Set(compile && !compileStale ? diagnosticsOf(compile.result).filter((d) => d.severity === "error" && d.line !== null).map((d) => d.line as number) : []), [compile, compileStale])
  const runView: RunView | null = run ? { state: run.state, result: run.result, message: run.message, stale: run.text !== null && run.text !== active.text } : null
  const runState: RunState = busy === "compile" ? "COMPILING" : run?.state ?? "IDLE"
  const offer = offers[active.key]
  const conflict = active.lastSave?.outcome === "conflict" ? active.lastSave.currentRevision : null
  const lineCount = active.text.split("\n").length
  const canSimulate = connection.state === "connected" && active.kind !== "legacy" && busy === null && !(active.kind === "file" && isDirty(active))
  const statusClass = status === "saved-remote" ? "border-secondary text-secondary" : status === "save-failed" || status === "conflict" ? "border-destructive text-destructive" : ""

  return (
    <div className="h-[calc(100vh-120px)] flex flex-col bg-background">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-border bg-card">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/ide-platform" aria-label="Back to the IDE platform"><Button variant="ghost" size="sm"><ChevronRight className="h-4 w-4 rotate-180" /></Button></Link>
          <Dna className="h-5 w-5 text-primary" />
          <span className="font-semibold">DNA-Lang Genome Editor</span>
          <Badge variant="outline" title="Reported by the connected OSIRIS service">
            {connection.state === "connected" ? (compilerVersion ? `compiler: dnalang ${compilerVersion}` : "compiler version not reported") : connection.state === "checking" ? "checking OSIRIS…" : "OSIRIS not connected"}
          </Badge>
          <Badge variant="outline" className={statusClass} aria-live="polite">{SAVE_STATUS_LABEL[status]}{active.stored && status === "saved-remote" ? ` · revision ${active.stored.revision}` : ""}</Badge>
          <Badge variant="outline" className={runBadgeClass(runState)} aria-live="polite">{runStateText(runState)}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => void save(active.key)} disabled={active.kind !== "file" || !isDirty(active) || busy !== null} title="Save to the project (Ctrl+S)">
            <Save className="h-4 w-4 mr-1" />Save
          </Button>
          <Button variant="outline" size="sm" onClick={() => void validate()} disabled={connection.state !== "connected" || busy !== null}>
            {busy === "compile" ? <RefreshCw className="h-4 w-4 mr-1 animate-spin" /> : <ShieldCheck className="h-4 w-4 mr-1" />}Validate
          </Button>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">shots
            <Input type="number" min={1} max={maxShots} value={shots} onChange={(e) => setShots(Math.max(1, Math.min(maxShots, Math.floor(Number(e.target.value) || 1))))} className="h-8 w-24" />
          </label>
          <QuantumButton size="sm" variant="compliance" onClick={() => void simulate()} disabled={!canSimulate}
            title={active.kind === "file" && isDirty(active) ? "Save first: a project file is simulated from a stored revision" : "Run on the OSIRIS noiseless simulator"}>
            {busy === "run" ? <RefreshCw className="h-4 w-4 mr-1 animate-spin" /> : <Play className="h-4 w-4 mr-1" />}Simulate
          </QuantumButton>
          <Button variant="outline" size="sm" onClick={() => setZenodoModalOpen(true)}>
            Publish DOI
          </Button>
          {lastZenodoDoi?.doi && (
            <Badge variant="outline" className="border-cyan-500/60 font-mono text-[10px] text-cyan-400">
              DOI: {lastZenodoDoi.doi}
            </Badge>
          )}
          <Button variant="outline" size="sm" disabled title={typeof rec(info?.hardware).reason === "string" ? `Unavailable: ${rec(info?.hardware).reason}` : "Unavailable: not connected"}>Hardware: unavailable</Button>
        </div>
      </div>

      {connection.state === "unavailable" && (
        <div role="alert" className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm flex flex-wrap items-center gap-2">
          <span>OSIRIS is not connected: {connection.message} You can still edit the scratch buffer; saving, validation and simulation are unavailable here.</span>
          <Button variant="ghost" size="sm" className="h-6" onClick={() => void refreshInfo()}>Retry</Button>
          <Link href="/?view=workbench"><Button variant="secondary" size="sm" className="h-6">Open Serverless Quantum Workbench</Button></Link>
        </div>
      )}

      <ResizablePanelGroup direction="horizontal" className="flex-1">
        {/* Explorer */}
        <ResizablePanel defaultSize={18} minSize={12} maxSize={30}>
          <div className="h-full overflow-auto border-r border-border bg-card/50 p-2 space-y-3 text-sm">
            <div>
              <div className="mb-1 text-xs font-medium uppercase text-muted-foreground">Account</div>
              {user ? (
                <div className="space-y-1">
                  <div className="break-all text-xs">{user.email ?? user.id}</div>
                  {localStandIn && <div className="text-xs text-accent">Local stand-in store, not the hosted project.</div>}
                  <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void signOut()}>Sign out</Button>
                </div>
              ) : !filesConfigured ? (
                <p className="text-xs text-muted-foreground">{connection.state === "connected" ? "Sign-in and project files are not configured on this OSIRIS service. The scratch buffer still validates and simulates." : "Unavailable while OSIRIS is not connected."}</p>
              ) : (
                <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); void (auth.step === "email" ? requestCode() : verifyCode()) }}>
                  <Input aria-label="Email" type="email" placeholder="email" value={auth.email} disabled={auth.step === "code"} onChange={(e) => setAuth((a) => ({ ...a, email: e.target.value }))} className="h-8" />
                  {auth.step === "code" && <Input aria-label="Sign-in code" inputMode="numeric" placeholder="code" value={auth.code} onChange={(e) => setAuth((a) => ({ ...a, code: e.target.value }))} className="h-8" />}
                  <div className="flex gap-1">
                    <Button type="submit" size="sm" className="h-7 text-xs" disabled={busy === "auth"}>{auth.step === "email" ? "Email me a code" : "Sign in"}</Button>
                    {auth.step === "code" && <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setAuth((a) => ({ ...a, step: "email", code: "", message: "" }))}>Back</Button>}
                  </div>
                  {auth.message && <p role="status" className="text-xs text-muted-foreground">{auth.message}</p>}
                </form>
              )}
            </div>

            {user && (
              <div>
                <div className="mb-1 text-xs font-medium uppercase text-muted-foreground">Project</div>
                {projects.length > 0 ? (
                  <select aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full rounded border border-border bg-background px-2 py-1 text-sm">
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                ) : <p className="text-xs text-muted-foreground">You own no projects yet.</p>}
                <form className="mt-1 flex gap-1" onSubmit={(e) => { e.preventDefault(); void createProject() }}>
                  <Input aria-label="New project name" placeholder="new project" value={newName.project} onChange={(e) => setNewName((n) => ({ ...n, project: e.target.value }))} className="h-7 text-xs" />
                  <Button type="submit" variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label="Create project"><Plus className="h-3 w-3" /></Button>
                </form>
              </div>
            )}

            <div>
              <div className="mb-1 text-xs font-medium uppercase text-muted-foreground">Files</div>
              <button className={`w-full flex items-center gap-1 rounded px-2 py-1 text-left hover:bg-muted/50 ${activeKey === "scratch" ? "bg-primary/20 text-primary" : "text-muted-foreground"}`} onClick={() => setActiveKey("scratch")}>
                <FileCode2 className="h-3 w-3" />scratch.dna <span className="text-xs">(not stored)</span>
              </button>
              {user && projectId && <>
                {files.map((f) => (
                  <div key={f.id} className={`group flex items-center rounded hover:bg-muted/50 ${activeKey === f.id ? "bg-primary/20 text-primary" : "text-muted-foreground"}`}>
                    <button className="flex-1 flex items-center gap-1 px-2 py-1 text-left break-all" onClick={() => void openFile(f.id)}>
                      <FileCode2 className="h-3 w-3 shrink-0" />{f.path}
                    </button>
                    <button className="p-1 opacity-60 hover:opacity-100" aria-label={`Delete ${f.path}`} onClick={() => void deleteFile(f)}><Trash2 className="h-3 w-3" /></button>
                  </div>
                ))}
                <form className="mt-1 flex gap-1" onSubmit={(e) => { e.preventDefault(); void createFile() }}>
                  <Input aria-label="New file path" placeholder="src/bell.dna" value={newName.file} onChange={(e) => setNewName((n) => ({ ...n, file: e.target.value }))} className="h-7 text-xs" />
                  <Button type="submit" variant="ghost" size="sm" className="h-7 w-7 p-0" aria-label="Create file"><Plus className="h-3 w-3" /></Button>
                </form>
                <p className="mt-2 text-xs text-muted-foreground">Project files are rows in the OSIRIS workspace store. This is not a folder on a computer and not a Git checkout.</p>
              </>}
            </div>
          </div>
        </ResizablePanel>

        <ResizableHandle />

        {/* Editor and activity log */}
        <ResizablePanel defaultSize={50}>
          <ResizablePanelGroup direction="vertical">
            <ResizablePanel defaultSize={72}>
              <div className="h-full flex flex-col">
                <div role="tablist" aria-label="Open files" className="flex items-center gap-1 overflow-x-auto px-2 py-1 border-b border-border bg-muted/30">
                  {docs.map((d) => (
                    <div key={d.key} className={`flex items-center gap-2 px-3 py-1 rounded-t border border-border border-b-0 text-sm whitespace-nowrap ${d.key === activeKey ? "bg-card" : "bg-transparent text-muted-foreground"}`}>
                      <button role="tab" aria-selected={d.key === activeKey} className="flex items-center gap-1" onClick={() => setActiveKey(d.key)}>
                        <FileCode2 className="h-3 w-3 text-primary" />{d.title}
                        {isDirty(d) && <span className="text-accent" aria-label="unsaved changes" title="Unsaved changes">●</span>}
                      </button>
                      {d.key !== "scratch" && <button className="hover:bg-muted rounded p-0.5" aria-label={`Close ${d.title}`} onClick={() => closeTab(d.key)}><X className="h-3 w-3" /></button>}
                    </div>
                  ))}
                </div>

                {active.kind === "legacy" && <div role="note" className="border-b border-accent/40 bg-accent/10 px-3 py-1 text-xs">{LEGACY_EXAMPLE_LABEL} It is shown for reference and cannot be edited, saved or simulated. Validate it to see the compiler&apos;s own error.</div>}
                {offer && (
                  <div role="status" className="flex flex-wrap items-center gap-2 border-b border-accent/40 bg-accent/10 px-3 py-1 text-xs">
                    This browser holds an unsaved draft of this file from {offer.draft.savedAt.slice(0, 19).replace("T", " ")} UTC{offer.stale ? `, made against revision ${offer.draft.baseRevision} (the stored file has moved on)` : ""}.
                    <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => { updateDoc(active.key, (d) => editText(d, offer.draft.text)); setOffers((p) => { const n = { ...p }; delete n[active.key]; return n }); log("client", "Local draft restored into the editor. It is not saved to the project.") }}>Restore draft</Button>
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => { try { window.localStorage.removeItem(draftKey(active.key)) } catch { /* ignore */ } setOffers((p) => { const n = { ...p }; delete n[active.key]; return n }) }}>Discard draft</Button>
                  </div>
                )}
                {conflict !== null && (
                  <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-destructive/40 bg-destructive/10 px-3 py-1 text-xs">
                    Not saved. The stored file is at revision {conflict}; this tab loaded revision {active.stored?.revision}. Your text is still here.
                    <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => void reloadStored(active.key)}>Load stored revision (discard mine)</Button>
                    <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => { if (window.confirm(`Replace stored revision ${conflict} with the text in this tab?`)) void save(active.key, conflict) }}>Overwrite with mine</Button>
                  </div>
                )}
                {active.lastSave?.outcome === "failed" && <div role="alert" className="border-b border-destructive/40 bg-destructive/10 px-3 py-1 text-xs">Save failed, nothing was stored: {active.lastSave.message}</div>}

                <div className="flex-1 relative overflow-hidden">
                  <div className="absolute inset-0 flex">
                    <div ref={gutterRef} aria-hidden className="w-12 bg-muted/30 border-r border-border text-right pr-2 pt-2 font-mono text-xs text-muted-foreground select-none overflow-hidden">
                      {Array.from({ length: lineCount }, (_, i) => (
                        <div key={i} className={`leading-6 ${errorLines.has(i + 1) ? "bg-destructive/30 text-destructive font-bold" : ""}`}>{i + 1}</div>
                      ))}
                    </div>
                    <div className="flex-1 relative">
                      <div ref={overlayRef} aria-hidden className="absolute inset-0 p-2 font-mono text-sm leading-6 overflow-hidden pointer-events-none whitespace-pre" dangerouslySetInnerHTML={{ __html: paint(active.text) + "\n" }} />
                      <textarea
                        ref={textareaRef} value={active.text} readOnly={active.readOnly} wrap="off"
                        aria-label={`Source of ${active.title}${active.readOnly ? " (read-only)" : ""}`}
                        onChange={(e) => updateDoc(active.key, (d) => editText(d, e.target.value))} onScroll={syncScroll}
                        className="absolute inset-0 p-2 font-mono text-sm leading-6 bg-transparent text-transparent caret-foreground resize-none overflow-auto whitespace-pre focus:outline-none"
                        spellCheck={false}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </ResizablePanel>

            <ResizableHandle />

            <ResizablePanel defaultSize={28}>
              <div className="h-full flex flex-col bg-card/50">
                <div className="flex items-center gap-2 px-3 py-1 border-b border-border">
                  <Terminal className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm font-medium">Activity</span>
                  <span className="text-xs text-muted-foreground">what this page asked for and what OSIRIS answered</span>
                  {events.length > 0 && <Button variant="ghost" size="sm" className="ml-auto h-6 text-xs" onClick={() => setEvents([])}>Clear</Button>}
                </div>
                <div className="flex-1 p-3 font-mono text-xs overflow-auto" role="log" aria-live="polite">
                  {events.length === 0 ? <span className="text-muted-foreground">Nothing has happened yet. Entries appear only when an operation is requested.</span> : events.map((e, i) => (
                    <div key={i} className={e.level === "error" ? "text-destructive" : ""}>
                      <span className="text-muted-foreground">{e.ts} [{e.source}]</span> {e.text}
                    </div>
                  ))}
                </div>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>

        <ResizableHandle />

        {/* Results */}
        <ResizablePanel defaultSize={32} minSize={22}>
          <div className="h-full border-l border-border bg-card/50">
            <Tabs value={panel} onValueChange={setPanel} className="h-full flex flex-col">
              <TabsList className="w-full justify-start overflow-x-auto rounded-none border-b border-border bg-transparent px-2">
                {[["diagnostics", "Diagnostics"], ["circuit", "Circuit"], ["run", "Run"], ["counts", "Counts"], ["receipt", "Receipt"], ["copilot", "Copilot"], ["research", "Research"], ["assist", "Assist"], ["syntax", "Syntax"]].map(([v, l]) => (
                  <TabsTrigger key={v} value={v} className="text-xs">{l}</TabsTrigger>
                ))}
              </TabsList>
              <TabsContent value="diagnostics" className="flex-1 p-3 overflow-auto">
                <DiagnosticsPanel compile={compile?.result ?? null} stale={compileStale} onJump={jumpTo}
                  onExplain={(d: Diagnostic) => void askAssist({ action: "explain_diagnostic", diagnostic: `${d.stage}: ${d.message}` })} />
              </TabsContent>
              <TabsContent value="circuit" className="flex-1 p-3 overflow-auto"><CircuitPanel compile={compile?.result ?? null} stale={compileStale} /></TabsContent>
              <TabsContent value="run" className="flex-1 p-3 overflow-auto space-y-3">
                <RunPanel run={runView} />
                <Section title="Available backends">
                  <p className="text-sm">Simulator: {typeof rec(info?.simulator).backend === "string" ? String(rec(info?.simulator).backend) : "not connected"}</p>
                  <p className="text-sm">Hardware: unavailable{typeof rec(info?.hardware).reason === "string" ? ` — ${String(rec(info?.hardware).reason)}` : ""}.</p>
                  <p className="text-sm">Evolution: unavailable — compiling does not run an evolutionary search, and this service exposes none.</p>
                  {info && <p className="mt-1 text-xs text-muted-foreground">Simulator limits: {String(limits.qubits)} qubits, {String(limits.operations)} operations, depth {String(limits.depth)}, {String(limits.shots)} shots, {String(limits.source_bytes)} source bytes.</p>}
                </Section>
              </TabsContent>
              <TabsContent value="counts" className="flex-1 p-3 overflow-auto"><CountsPanel run={runView} /></TabsContent>
              <TabsContent value="receipt" className="flex-1 p-3 overflow-auto"><ReceiptPanel run={runView} localSha={localSha} /></TabsContent>
              <TabsContent value="copilot" className="flex-1 p-3 overflow-hidden">
                <OsirisCopilotPanel
                  activeFile={active.title}
                  activeSource={active.text}
                  externalPrompt={copilotPrompt}
                  onClearExternalPrompt={() => setCopilotPrompt(null)}
                  onApplyPatch={(updatedContent, summary) => {
                    if (active.readOnly) return
                    updateDoc(active.key, (d) => editText(d, updatedContent))
                    log("client", `Copilot patch applied to ${active.title}: ${summary}`)
                  }}
                />
              </TabsContent>
              <TabsContent value="research" className="flex-1 p-3 overflow-hidden">
                <OsirisResearchRadarPanel
                  activeFile={active.title}
                  activeSource={active.text}
                  onCiteInEditor={(citationComment) => {
                    if (active.readOnly) return
                    updateDoc(active.key, (d) => editText(d, `${citationComment}\n${d.text}`))
                    log("client", `Inserted citation into ${active.title}.`)
                  }}
                  onAskCopilot={(prompt) => {
                    setCopilotPrompt(prompt)
                    setPanel("copilot")
                  }}
                />
              </TabsContent>
              <TabsContent value="assist" className="flex-1 p-3 overflow-auto space-y-3">
                <Section title="Assistance (optional)">
                  <p className="mb-2 text-xs text-muted-foreground">Answered by a model that OSIRIS selects. It can explain or propose; it cannot change, save or run anything.</p>
                  <select aria-label="Assistance action" value={assist.action} onChange={(e) => setAssist((a) => ({ ...a, action: e.target.value }))} className="w-full rounded border border-border bg-background px-2 py-1 text-sm">
                    <option value="explain_selection">Explain the selected text</option>
                    <option value="propose_change">Propose a change to this file</option>
                    <option value="generate_example">Generate a supported example</option>
                  </select>
                  {assist.action !== "explain_selection" && <Input aria-label="Instruction" placeholder={assist.action === "propose_change" ? "what to change" : "what the example should do"} value={assist.instruction} onChange={(e) => setAssist((a) => ({ ...a, instruction: e.target.value }))} className="mt-2 h-8" />}
                  <label className="mt-2 flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={assist.allowCloud} onChange={(e) => setAssist((a) => ({ ...a, allowCloud: e.target.checked }))} />
                    Allow a cloud model (the source text leaves this machine)
                  </label>
                  <Button size="sm" className="mt-2" disabled={assist.pending || connection.state !== "connected" || active.kind === "legacy"} onClick={() => void askAssist()}>{assist.pending ? "Waiting for the model…" : "Ask"}</Button>
                </Section>
                {assist.status && <p role="status" className="text-sm">{assist.status}</p>}
                {assist.text && <Section title="Model output (not verified)"><pre className="whitespace-pre-wrap break-words font-sans text-sm">{assist.text}</pre><ModelLine route={assist.route} /></Section>}
                {assist.proposal && <ProposalDiff proposal={assist.proposal} canAccept={assist.forKey === active.key && acceptProposal(active, assist.proposal) !== null} onAccept={acceptAssist} onDismiss={() => setAssist((a) => ({ ...a, proposal: null }))} />}
                {!assist.text && !assist.status && !assist.pending && <Empty>No request has been made.</Empty>}
              </TabsContent>
              <TabsContent value="syntax" className="flex-1 p-3 overflow-auto"><SyntaxGuide compilerVersion={compilerVersion} onUseTemplate={openTemplate} onShowLegacy={showLegacy} /></TabsContent>
            </Tabs>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
      <OsirisZenodoPublishModal
        open={zenodoModalOpen}
        onClose={() => setZenodoModalOpen(false)}
        activeFile={active.title}
        activeSource={active.text}
        defaultProjectId={projectId}
        onPublished={(res) => {
          setLastZenodoDoi(res)
          log("client", `Zenodo ${res.environment} ${res.status} #${res.depositionId}${res.doi ? ` (DOI ${res.doi})` : ""}.`)
        }}
      />
    </div>
  )
}

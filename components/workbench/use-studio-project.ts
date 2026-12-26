"use client"

import { useNativeNeon } from "@/components/neon-mode"
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  activeText, appendNote, checkedProject, checkpoint, circuitFile, copyProject, currentTrace,
  importStudioFile, MAX_PROJECT_BYTES, nameFile, ORIGINAL, originalProject, selectFile, type StudioProject,
} from "@/lib/horus/studio-project"
import {
  listHistory, readRevision, sameScope, saveRevision, StudioConflict, type HistoryPage,
  type HistoryRow, type HistorySource, type Scope, type StudioHead, type StudioTrace,
} from "@/lib/horus/studio-history"
import type { StarterCircuitFile } from "./workbench-catalog"

type Options = {
  source: string
  activeCircuit: StarterCircuitFile
  busy: boolean
  canReplace: (label: string) => boolean
  openFile: (file: StarterCircuitFile, isCircuit: boolean) => void
  identity?: (Scope & { role?: string }) | null
  trace?: StudioTrace | null
}

type Panel = "capture" | "convert" | "new" | "file" | "rename" | "notes" | "history" | "save" | "import" | "export"
type Session = { project: StudioProject; saved: StudioProject | null; head: StudioHead | null }
const message = (e: unknown) => e instanceof Error ? e.message : "Unable to complete this project action."

function download(filename: string, contents: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: filename.endsWith(".json") ? "application/json" : "text/plain" }))
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function editorFile(project: StudioProject): StarterCircuitFile {
  return {
    id: "file:" + project.id + ":" + project.active,
    filename: project.active,
    source: activeText(project),
    title: project.title,
    subtitle: project.origin,
    language: project.active.endsWith(".qasm") ? "openqasm" : "dna-lang",
    qubits: 0,
  }
}

export function useStudioProject({ source, activeCircuit, busy, canReplace, openFile, identity, trace }: Options) {
  const native = useNativeNeon()
  const [session, setSession] = useState<Session | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [history, setHistory] = useState<HistoryPage | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [selection, setSelection] = useState<[number, number] | null>(null)
  const pending = useRef(0)
  const retry = useRef<{ project: StudioProject; snapshot: StudioProject; key: string; copy: boolean; scope: Scope; trace?: StudioTrace } | null>(null)
  // Workbench owns the active text. There is no second mutable editor or mirror effect.
  const project = useMemo(() => session && checkpoint(session.project, source), [session, source])
  const dirty = !!project && (!session?.saved || JSON.stringify(project) !== JSON.stringify(session.saved))
  const head = session?.head
  const liveTrace = useMemo(() => project ? currentTrace(project, trace) : undefined, [project, trace])
  const scopeKey = [identity?.owner, identity?.orgId, identity?.workspaceId].join("/")
  const latest = useRef({ project, source, scopeKey, activeCircuit, busy })
  useLayoutEffect(() => {
    latest.current = { project, source, scopeKey, activeCircuit, busy }
  }, [project, source, scopeKey, activeCircuit, busy])

  const show = useCallback((next: Panel | null) => {
    ++pending.current
    setPanel(next)
    setLoading(false)
    setHistory(null)
    setError("")
  }, [])
  const openCapture = useCallback(() => show("capture"), [show])
  const close = useCallback(() => {
    show(null)
    retry.current = null
    setSession(null)
    setConflict(false)
  }, [show])

  function focusFile(next: StudioProject) {
    openFile(editorFile(next), circuitFile(next.active))
  }

  function replace(next: StudioProject, nextHead: StudioHead | null = null, retainingEditor = false) {
    if (busy || latest.current.busy || latest.current.project !== project || latest.current.source !== source ||
        latest.current.activeCircuit !== activeCircuit || latest.current.scopeKey !== scopeKey) {
      throw Error("Your editor or account changed. Review it before opening another project.")
    }
    if (project ? dirty && !window.confirm("Replace this unsaved project with " + next.title + "?")
      : !retainingEditor && !canReplace(next.title)) return false
    retry.current = null
    setSession({ project: next, saved: nextHead ? next : null, head: nextHead })
    setConflict(false)
    focusFile(next)
    show(null)
    return true
  }

  function attempt(fn: () => void) {
    setError("")
    try { fn(); return true } catch (e) { setError(message(e)); return false }
  }

  function change(next: StudioProject) {
    if (busy || loading || !session) return
    setSession({ ...session, project: next })
    if (next.active !== project?.active) focusFile(next)
    show(null)
  }

  function openProject(raw: unknown) {
    try { return replace(copyProject(raw)) }
    catch (e) { setError(message(e)); return false }
  }

  function importSource(file: StarterCircuitFile) {
    try { return replace(originalProject(file.title, file.subtitle || file.filename, file.source, file.filename)) }
    catch (e) { setError(message(e)); return false }
  }

  function startProject() {
    return attempt(() => {
      const next = originalProject(activeCircuit.title, "Workbench · " + activeCircuit.filename, source, activeCircuit.filename)
      replace(next, null, true)
    })
  }

  function openConvert() {
    const editor = document.querySelector<HTMLTextAreaElement>('[data-testid="dna-code-editor"] textarea, [data-testid="studio-text-editor"]')
    setSelection(editor && editor.dataset.folded !== "true" && editor.selectionEnd > editor.selectionStart
      ? [editor.selectionStart, editor.selectionEnd] : null)
    show("convert")
  }

  function converted(draft: StudioProject) {
    if (panel === "convert" && project) change(draft)
    else replace(draft)
  }

  async function read(task: () => Promise<() => void>) {
    const id = ++pending.current
    setLoading(true)
    setError("")
    try {
      const apply = await task()
      if (pending.current !== id) return
      if (latest.current.scopeKey !== scopeKey) throw Error("Account changed. Reopen history.")
      apply()
    } catch (e) {
      if (pending.current !== id) return
      setHistory(null)
      setError(message(e))
    } finally {
      if (pending.current === id) setLoading(false)
    }
  }

  function importFile(file: File) {
    return read(async () => {
      if (file.size > MAX_PROJECT_BYTES) throw Error("Choose a file up to 2 MiB.")
      const next = importStudioFile(file.name, await file.arrayBuffer())
      return () => replace(next)
    })
  }

  function openHistory(kind: HistorySource = "workspace", id?: string, more = false) {
    const previous = more ? history : undefined
    show("history")
    return read(async () => {
      if (native && kind !== "device" && !identity) {
        throw Error("Sign in to view saved revisions and captures. Choose This browser for local projects.")
      }
      if (kind === "workspace" && !identity) throw Error("Sign in to view saved revisions. Use Previous account or This browser to import older projects.")
      const page = await listHistory(kind, identity, id, previous ?? undefined)
      if (native && kind === "legacy" && page.scope?.owner !== identity?.owner) {
        throw Error("Account changed. Reopen history.")
      }
      return () => setHistory(page)
    })
  }

  function openRevision(row: HistoryRow) {
    if (!history) return
    return read(async () => {
      const result = await readRevision(history, row)
      // An archived revision or legacy import is a fork and cannot advance the original head.
      return () => history.id || !result.head
        ? replace(copyProject(result.project)) : replace(result.project, result.head)
    })
  }

  function markSaved(snapshot: StudioProject, savedHead?: StudioHead) {
    setSession(current => current?.project.id === snapshot.id
      ? { ...current, saved: snapshot, head: savedHead ?? current.head } : current)
  }

  function save() {
    if (loading || busy) return
    if (!project && !startProject()) return
    show("save")
  }

  async function commit(copy: boolean) {
    if (busy || loading || !project) return
    const id = ++pending.current
    setLoading(true)
    setError("")
    try {
      const scope = identity
      if (!scope) throw Error("Sign in before saving a revision.")
      if (id !== pending.current) return
      if (latest.current.scopeKey !== scopeKey || latest.current.project !== project ||
          (!copy && head && !sameScope(scope, head))) throw Error("Account or editor changed. Review before saving.")
      const previous = retry.current
      const reuse = previous && previous.copy === copy && previous.project === project &&
        sameScope(scope, previous.scope) && JSON.stringify(previous.trace) === JSON.stringify(liveTrace)
      const key = reuse ? previous.key : crypto.randomUUID()
      const snapshot = reuse ? previous.snapshot : copy ? copyProject(project) : checkedProject(project)
      retry.current = { project, snapshot, key, copy, scope, trace: liveTrace }
      const savedHead = await saveRevision(scope, snapshot, copy ? null : head ?? null, key, liveTrace)
      if (id !== pending.current) return
      if (latest.current.scopeKey !== scopeKey || (copy && latest.current.project !== project)) {
        throw Error("Account or editor changed during save. Check project history before retrying.")
      }
      retry.current = null
      setConflict(false)
      if (copy) {
        setSession({ project: snapshot, saved: snapshot, head: savedHead })
        focusFile(snapshot)
      } else markSaved(snapshot, savedHead)
      show(null)
    } catch (e) {
      if (id !== pending.current) return
      if (e instanceof StudioConflict) setConflict(true)
      setError(message(e))
    } finally {
      if (id === pending.current) setLoading(false)
    }
  }

  const exportProject = () => show("export")
  const exportFile = (all: boolean) => attempt(() => {
    if (!project) return
    if (all) download("project-" + project.id.slice(0, 8) + ".horus.json", JSON.stringify(checkedProject(project)))
    else download(project.active, activeText(project))
    show(null)
  })

  return {
    project, active: !!project, source, dirty, header: head, trace: liveTrace, startProject,
    readOnly: project?.active === ORIGINAL, isCircuit: !project || circuitFile(project.active),
    busy: busy || loading, loading, error, conflict, panel, selection,
    signedIn: !!identity, canSave: !!identity && identity.role !== "viewer",
    show, close, openCapture, openImport: () => show("import"), openConvert, openProject, importSource,
    importFile, openHistory, openRevision, save, commit, markSaved,
    captureLabel: native ? "Captures" : "Previous account",
    history: (history?.source === "workspace" && (!identity || !history.scope || !sameScope(identity, history.scope))) ||
      (native && history?.source === "legacy" && history.scope?.owner !== identity?.owner) ? null : history,
    openNotes: () => show("notes"), exportProject, exportFile, converted,
    switchFile: (name: string) => attempt(() => { if (project) change(selectFile(project, name)) }),
    nameFile: (name: string) => attempt(() => { if (project) change(nameFile(project, name, panel === "file")) }),
    rename: (title: string) => attempt(() => { if (project) change(checkedProject({ ...project, title: title.trim() })) }),
    note: (text: string) => attempt(() => { if (project) change(appendNote(project, text)) }),
  }
}

export type StudioController = ReturnType<typeof useStudioProject>

"use client"

import { useEffect, useRef, type FormEvent, type ReactNode } from "react"
import {
  ArrowDownToLine, ArrowUpFromLine, BookOpen, ChevronRight, CirclePlus, FileCode2, FilePlus2, FileText,
  FolderOpen, History, LockKeyhole, NotebookPen, Pencil, Save, Sparkles, X,
} from "lucide-react"
import { circuitFile, ORIGINAL, readoutWarning } from "@/lib/horus/studio-project"
import { sha256Hex, type CompileResult } from "@/lib/quantum/engine"
import { HorusCapture } from "./horus-capture"
import type { StudioController } from "./use-studio-project"
export { useStudioProject } from "./use-studio-project"
export type { StudioController } from "./use-studio-project"

type Props = { studio: StudioController }
const button = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-2 text-xs font-medium text-foreground transition hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
const solid = "inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
const small = "inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
const field = "min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-ring sm:text-sm"
const icon = "size-4 shrink-0"
const headings = {
  capture: "Capture a source", convert: "Convert file or selection", new: "New file", file: "Rename file",
  rename: "Rename project", notes: "Project notes", history: "Project history", save: "Save a revision",
  import: "Import a project or file", export: "Export a local copy",
}

export function StudioExplorer({ studio: s, newAction }: Props & { newAction?: ReactNode }) {
  const p = s.project
  return (
    <section aria-label="Studio project explorer" className="wb-explorer grid min-w-0 gap-2 border-b border-border pb-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h2 className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <FolderOpen className={icon + " text-primary"} aria-hidden /> Project
        </h2>
        <button type="button" className={small} onClick={() => s.openHistory()} aria-label="Project history" disabled={s.busy}>
          <History className={icon} aria-hidden /> History
        </button>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <button type="button" className={button + " !px-1"} onClick={s.openCapture} disabled={s.busy}>
          <CirclePlus className="size-3.5" aria-hidden /> Capture
        </button>
        <button type="button" className={button + " !px-1"} onClick={s.openImport} disabled={s.busy}>
          <ArrowUpFromLine className="size-3.5" aria-hidden /> Import
        </button>
        <div className="wb-create" role="group" aria-label="Create project">
          {newAction}
          {!p && <button type="button" aria-label="Start from editor" title="Create project from the current editor"
            onClick={s.startProject} disabled={s.busy || !s.source.trim()}>
            <FilePlus2 className={icon} aria-hidden /> From editor
          </button>}
        </div>
      </div>
      {p && <>
        <button type="button" className="flex min-h-9 min-w-0 items-center gap-2 text-left text-sm font-semibold hover:text-primary"
          onClick={() => s.show("rename")} title={p.title} aria-label={"Rename project " + p.title} disabled={s.busy}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{p.title}</span><Pencil className="size-3.5 shrink-0" aria-hidden />
        </button>
        <div className="flex min-w-0 items-center justify-between gap-1 text-xs text-muted-foreground">
          <span role="status" data-testid="studio-project-state">{s.dirty ? "Unsaved" : "Saved"}{s.header && " · r" + s.header.revision}</span>
          <button type="button" className={small} onClick={() => s.show("new")} disabled={s.busy}>
            <FilePlus2 className={icon} aria-hidden /> New file
          </button>
        </div>
        <h3 className="wb-group-title">Project files</h3>
        <div role="group" aria-label="Project files" className="grid min-w-0 gap-0.5">
          {[...Object.keys(p.files), ORIGINAL].map(name => {
            const Icon = name === ORIGINAL ? LockKeyhole : circuitFile(name) ? FileCode2 : FileText
            return <button key={name} type="button" title={name} aria-pressed={p.active === name}
              className="flex min-h-10 min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-xs text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-primary/10 aria-pressed:font-semibold aria-pressed:text-primary"
              disabled={s.busy} onClick={() => s.switchFile(name)}>
              <Icon className={icon} aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
            </button>
          })}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button type="button" className={button + " !px-1"} disabled={s.busy} onClick={s.save}><Save className={icon} aria-hidden /> Save</button>
          <button type="button" className={button + " !px-1"} disabled={s.busy} onClick={s.exportProject}><ArrowDownToLine className={icon} aria-hidden /> Export</button>
        </div>
      </>}
      {!s.panel && s.error && <p role="alert" className="break-words text-xs text-destructive">{s.error}</p>}
    </section>
  )
}

export function StudioFileBar({ studio: s, compiled }: Props & { compiled?: CompileResult | null }) {
  const p = s.project
  if (!p) return null
  const warning = s.isCircuit && readoutWarning(compiled)
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1 border-b border-border bg-card px-2 py-1" data-testid="studio-file-bar">
      <div className="flex min-w-0 flex-col sm:flex-row sm:items-center">
        <button type="button" className={small + " !min-w-0 !shrink !justify-start !font-mono !text-primary"}
          title={p.active} aria-label={s.readOnly ? "Original source" : "Rename file " + p.active}
          disabled={s.busy || s.readOnly} onClick={() => s.show("file")}>
          <span className="[overflow-wrap:anywhere]">{p.active}</span>
          {s.readOnly ? <LockKeyhole className={icon} aria-hidden /> : <Pencil className="size-3 shrink-0" aria-hidden />}
        </button>
        <span className="shrink-0 px-2 text-xs text-muted-foreground">{s.readOnly ? "Read only" : s.dirty ? "Unsaved" : "Saved"}</span>
      </div>
      <button type="button" className={small} onClick={s.openConvert} disabled={s.busy || !s.source.trim()}>
        <Sparkles className={icon} aria-hidden /> Convert
      </button>
      <button type="button" className={small} onClick={s.openNotes} disabled={s.busy}>
        <NotebookPen className={icon} aria-hidden /> Notes
      </button>
      {warning && <p className="col-span-full px-2 pb-1 text-xs leading-5 text-amber-800 dark:text-amber-300" role="status">{warning}</p>}
    </div>
  )
}

export function StudioTextEditor({ studio: s, onChange }: Props & { onChange: (text: string) => void }) {
  return (
    <textarea data-testid="studio-text-editor" value={s.source} aria-label={"File editor for " + s.project?.active}
      readOnly={s.readOnly} onChange={e => onChange(e.currentTarget.value)}
      autoComplete="off" autoCapitalize="off" spellCheck={false}
      className="block min-h-72 w-full flex-1 resize-y rounded-b-md border border-border bg-card p-4 font-mono text-base leading-6 text-foreground outline-none focus:ring-2 focus:ring-inset focus:ring-ring sm:text-sm"
      rows={17} />
  )
}

function HistoryPanel({ studio: s }: Props) {
  const history = s.history
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        {([["workspace","Workspace"],["legacy","Previous account"],["device","This browser"]] as const).map(([source, label]) =>
          <button key={source} type="button" className={button + " aria-pressed:border-primary aria-pressed:text-primary"}
            aria-pressed={history?.source === source} onClick={() => s.openHistory(source)}>{label}</button>)}
      </div>
      {history && <>
        <p className="text-sm text-muted-foreground">
          {history.source !== "workspace" ? "Import a previous Studio project as a local copy. The original stays in its previous store."
            : history.id ? "Open a past revision as a new local copy. Saving it creates a separate project."
            : "Open the latest revision or inspect earlier versions."}
        </p>
        <div role="group" aria-label={history.id ? "Revisions" : "Saved projects"} className="grid gap-2">
          {history.rows.map(row => (
            <div key={row.id + "-" + row.revision} className="flex min-w-0 items-center gap-1 rounded-lg border border-border px-2">
              <button type="button" className="min-h-12 min-w-0 flex-1 py-2 text-left hover:text-primary"
                disabled={s.busy} onClick={() => s.openRevision(row)}>
                <span className="block [overflow-wrap:anywhere] text-sm font-medium">{row.title}</span>
                <span className="block text-xs text-muted-foreground">
                  {row.updatedAt.slice(0, 10)}{history.source === "workspace" && " · r" + row.revision}
                  {row.traceSha256 && " · Simulation"}
                </span>
                {row.entrySha256 && <code className="block [overflow-wrap:anywhere] text-xs text-muted-foreground" title={row.entrySha256}>
                  SHA-256 {row.entrySha256.slice(0, 14)}…
                </code>}
              </button>
              {history.source === "workspace" && !history.id && (
                <button type="button" className={small} onClick={() => s.openHistory("workspace", row.id)}
                  aria-label={"Revisions of " + row.title}><History className={icon} aria-hidden /> Versions</button>
              )}
              <ChevronRight className={icon + " text-muted-foreground"} aria-hidden />
            </div>
          ))}
          {!history.rows.length && <p className="rounded-md bg-muted p-3 text-sm">No saved projects here yet.</p>}
        </div>
        {history.next != null && <button type="button" className={button} onClick={() => s.openHistory(history.source, history.id, true)}>Load more</button>}
      </>}
    </>
  )
}

function StudioForm({ studio: s }: Props) {
  const p = s.project
  const panel = s.panel
  const label = panel === "rename" ? "Project name" : panel === "notes" ? "Add a note" : "Filename"
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget).get("value") ?? "")
    if (panel === "rename") s.rename(value)
    else if (panel === "notes") s.note(value)
    else s.nameFile(value)
  }
  if (!p) return null
  return (
    <form className="grid min-w-0 gap-3" onSubmit={submit}>
      {panel === "notes" && <>
        <div className="grid min-w-0 gap-1 rounded-md bg-muted p-3 text-xs">
          <b className="inline-flex items-center gap-2"><BookOpen className={icon} aria-hidden /> {p.title}</b>
          <span className="break-words text-muted-foreground">{p.origin}</span>
          <code className="break-all">Source SHA-256 {sha256Hex(p.source)}</code>
          {s.header && <code className="break-all">Revision {s.header.revision} · SHA-256 {s.header.entrySha256}</code>}
          {p.reference && <span>Imported reference only. No execution has been verified.</span>}
        </div>
        <div className="max-h-[32dvh] space-y-2 overflow-auto">
          {p.messages.map((m, i) => (
            <div key={i} className="rounded-lg border border-border p-3 text-sm">
              <b className="text-xs text-primary">{m.role === "user" ? "Note" : "HORUS [ASSERTED]"}</b>
              <p className="mt-1 whitespace-pre-wrap break-words">{m.text}</p>
            </div>
          ))}
        </div>
      </>}
      <label className="grid min-w-0 gap-1.5 text-sm">
        {label}
        {panel === "notes" ? <textarea name="value" className={field} rows={3} required /> :
          <input name="value" className={field} required autoComplete="off" maxLength={panel === "rename" ? 240 : 125}
            defaultValue={panel === "file" ? p.active : panel === "rename" ? p.title : ""} placeholder="notes.md" />}
      </label>
      {(panel === "file" || panel === "new") && <p className="text-xs text-muted-foreground">.dna, .qasm, .md, .txt, .json or .py</p>}
      <button type="submit" className={solid} disabled={s.busy}>{panel === "new" ? "Create file" : panel === "notes" ? "Add note" : "Rename"}</button>
    </form>
  )
}

export function StudioDialogs({ studio: s }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const panel = s.panel
  useEffect(() => {
    const node = dialog.current
    if (panel && node && !node.open) node.showModal()
    return () => node?.close()
  }, [panel])
  if (!panel) return null
  const p = s.project
  const saving = panel === "save" && s.loading
  const dismiss = () => { if (!saving) s.show(null) }
  return (
    <dialog ref={dialog} aria-label={headings[panel]}
      onCancel={e => { e.preventDefault(); dismiss() }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[min(36rem,94vw)] max-w-none overflow-auto rounded-xl border border-border bg-card p-0 text-foreground shadow-xl backdrop:bg-slate-950/50">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-2">
        <h2 className="text-base font-semibold">{headings[panel]}</h2>
        <button type="button" className={small} aria-label="Close project dialog" disabled={saving} onClick={dismiss}>
          <X className={icon} aria-hidden />
        </button>
      </div>
      <div key={panel} className="grid min-w-0 gap-4 p-4 sm:p-5">
        {(panel === "capture" || panel === "convert") && <HorusCapture
          source={panel === "convert" ? s.source : undefined} parent={panel === "convert" ? p : null}
          selection={panel === "convert" ? s.selection : null} onDraft={s.converted} />}
        {panel === "import" && <>
          <p className="text-sm text-muted-foreground">
            Choose a .horus.json snapshot up to 2 MiB or a UTF-8 text file up to 300,000 bytes. Files open locally as a new project.
          </p>
          <label className="grid gap-2 text-sm font-medium">
            Project or source file
            <input type="file" className={field} accept=".json,.dna,.qasm,.txt,.py,.md" disabled={s.busy}
              onChange={e => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ""
                if (file) void s.importFile(file)
              }} />
          </label>
        </>}
        {panel === "history" && <HistoryPanel studio={s} />}
        {panel === "save" && p && <>
          {!s.canSave ? <>
            <p className="text-sm">{s.signedIn ? "Your workspace membership is read-only." : "Sign in to your workspace to save revisions."} You can still download this project.</p>
            <button type="button" className={solid} onClick={s.exportProject}>Export a local copy</button>
          </> : <>
          <p className="break-words text-sm">
            Save <strong>{p.title}</strong> to your signed-in workspace with the original passage,
            {" "}{Object.keys(p.files).length} files and {p.messages.length} notes or messages.
            {s.trace && " A matching browser simulation will be included."}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={solid} disabled={s.busy || s.conflict} onClick={() => s.commit(false)}>
              {s.loading ? "Saving…" : "Save revision"}
            </button>
            {(s.header || s.conflict) && <button type="button" className={button} disabled={s.busy} onClick={() => s.commit(true)}>Save a copy</button>}
            <button type="button" className={button} disabled={s.busy} onClick={() => s.openHistory()}>Review history</button>
          </div>
          </>}
        </>}
        {panel === "export" && p && <>
          <p className="text-sm text-muted-foreground">Files are unencrypted. Project exports include the original passage, files and private notes. Review before sharing.</p>
          <button type="button" className={solid} onClick={() => s.exportFile(true)}>Export .horus.json</button>
          <button type="button" className={button} onClick={() => s.exportFile(false)}>
            <span className="min-w-0 [overflow-wrap:anywhere]">Download {p.active}</span>
          </button>
        </>}
        {["new", "file", "rename", "notes"].includes(panel) && <StudioForm studio={s} />}
        {s.loading && !saving && <p role="status" className="text-sm text-muted-foreground">Opening…</p>}
        {s.error && <p role="alert" className="break-words text-sm text-destructive">{s.error}</p>}
      </div>
    </dialog>
  )
}

"use client"

import { useState } from "react"
import { Download, FileInput, FolderOpen, Play, Upload } from "lucide-react"

export type LabFile = { path: string; content: string }
const safeName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/

export function downloadText({ path, content }: LabFile, mime = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type: mime + ";charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = path
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function testCommand(path: string) {
  if (!safeName.test(path)) return
  if (path.endsWith(".py")) return "python3 " + path
  if (path.endsWith(".ts")) return "tsc --noEmit " + path
  if (path.endsWith(".qasm") || path.endsWith(".dna")) return "qal-qasm " + path
}

type Props = {
  source: string
  filename: string
  read: (path: string) => void
  file: LabFile | null
  stage: (files: LabFile[]) => void
  run: (command: string) => void
  onDirty: (dirty: boolean) => void
  blocked: boolean
}

export function TerminalEditor({ source, filename, read, file, stage, run, onDirty, blocked }: Props) {
  const original = { path: safeName.test(filename) ? filename : "circuit.qasm", content: source }
  const [draft, setDraft] = useState<LabFile>(original)
  const [base, setBase] = useState<LabFile>(original)
  const [dismissed, setDismissed] = useState<LabFile | null>(null)
  const { path, content } = draft
  const valid = safeName.test(path)
  const command = testCommand(path)
  function edit(next: LabFile) {
    setDraft(next)
    onDirty(next.content !== base.content || next.path !== base.path)
  }
  function open(next: LabFile) {
    if ((content !== base.content || (path !== base.path && content)) &&
      !window.confirm("Replace the current draft? Download any edits you want to keep first.")) return
    setBase(next)
    setDraft(next)
    onDirty(false)
    setDismissed(file)
  }
  return (
    <div className="tl-editor">
      <div className="tl-row">
        <input className="tl-filename" value={path} aria-label="Workspace filename" aria-invalid={!valid}
          spellCheck={false} placeholder="example.py" autoComplete="off" autoCapitalize="none" maxLength={96}
          onChange={event => edit({ ...draft, path: event.target.value })} />
        <button className="tl-btn" type="button" title="Read a file from /workspace"
          disabled={blocked || !valid} onClick={() => read(path)}><FolderOpen size={15} />Read</button>
      </div>
      {!valid && <p className="tl-error" role="alert">Use a flat filename starting with a letter or digit. Only letters, digits, periods, underscores and hyphens are allowed.</p>}
      <div className="tl-row tl-wrap">
        <button className="tl-btn" type="button" onClick={() => open({ path: "main.py", content: "" })}>New file</button>
        <button className="tl-btn" type="button" title={filename} onClick={() => open(original)}>
          <FileInput size={14} />From editor
        </button>
        <button type="button" className="tl-btn tl-push" title="Download draft" aria-label="Download draft"
          disabled={!valid} onClick={() => downloadText(draft)}><Download size={15} /></button>
      </div>
      {file && file !== dismissed && (
        <div className="tl-row tl-wrap tl-notice" role="status">
          <span className="tl-truncate">{file.path} received</span>
          <button type="button" className="tl-btn" onClick={() => open(file)}>Open draft</button>
          <button type="button" className="tl-btn" onClick={() => setDismissed(file)}>Dismiss</button>
        </div>
      )}
      <textarea className="tl-code" value={content} aria-label="Terminal file draft" wrap="off" spellCheck={false}
        autoCapitalize="off" autoCorrect="off" placeholder="Write Python, TypeScript or OpenQASM 3…"
        onChange={event => edit({ ...draft, content: event.target.value })} />
      <p className="tl-hint">Review the write to save your draft in <code>/workspace</code>. Tests read the file on disk. The Workbench source stays unchanged.</p>
      <div className="tl-row tl-wrap">
        <button type="button" className="tl-btn tl-primary" disabled={blocked || !valid}
          onClick={() => stage([draft])}><Upload size={15} />Review write</button>
        {command && <button type="button" className="tl-btn" title={command} disabled={blocked}
          onClick={() => run(command)}><Play size={14} />{path.endsWith(".py") ? "Run file" : "Check file"}</button>}
      </div>
    </div>
  )
}

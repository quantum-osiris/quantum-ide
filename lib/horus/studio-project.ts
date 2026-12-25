import { isStudioProject } from "./captures.ts"
import { studioDraft } from "./studio-draft.js"
import { parseJsonStrict } from "../osiris/jcs.ts"
import { sha256Hex, type CompileResult } from "../quantum/engine.ts"
import type { CaptureMode } from "./capture-draft.ts"

export type StudioProject = {
  schema: "horus.studio/1"
  id: string
  title: string
  origin: string
  source: string
  files: Record<string, string>
  active: string
  messages: { role: "user" | "assistant"; text: string }[]
  reference?: { original: string; forSource: string; distribution: Record<string, unknown> | unknown[] }
}

export const MAX_PROJECT_BYTES = 2 * 1024 * 1024
export const ORIGINAL = "source.txt"
export const circuitFile = (name: string) => /\.(dna|qasm)$/.test(name)
export const activeText = (p: StudioProject) => p.active === ORIGINAL ? p.source : p.files[p.active]
const utf8 = new TextEncoder()

export function checkedProject(value: unknown): StudioProject {
  if (!isStudioProject(value)) throw Error("Invalid project. Check filenames, text, the 128-file limit and the 2 MiB project limit.")
  const project = value as StudioProject
  return { ...project, active: project.active ?? Object.keys(project.files)[0] ?? ORIGINAL }
}

// Discard any account, execution or ownership fields supplied by an external snapshot.
// Distribution references are portable data. They are never treated as execution evidence.
export function copyProject(value: unknown): StudioProject {
  const { schema, title, origin, source, files, active, messages, reference } = checkedProject(value)
  return checkedProject({
    schema, id: crypto.randomUUID(), title, origin, source, files, active,
    messages: messages.map(({ role, text }) => ({ role, text })),
    ...(reference ? { reference: {
      original: reference.original, forSource: reference.forSource, distribution: reference.distribution,
    } } : {}),
  })
}

export function originalProject(title: string, origin: string, source: string, name?: string): StudioProject {
  return checkedProject({
    schema: "horus.studio/1", id: crypto.randomUUID(), title, origin, source, messages: [],
    files: name ? { [name]: source } : {}, active: name ?? ORIGINAL,
  })
}

export function importStudioFile(filename: string, bytes: ArrayBuffer): StudioProject {
  if (bytes.byteLength > MAX_PROJECT_BYTES) throw Error("Choose a file up to 2 MiB.")
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  if (/\.horus\.json$/i.test(filename)) {
    return copyProject(parseJsonStrict(text, { maxBytes: MAX_PROJECT_BYTES }))
  }
  const name = filename === ORIGINAL ? "notes.txt" : filename
  if (!text.trim() || bytes.byteLength > 300_000) throw Error("Import a non-empty text source up to 300,000 UTF-8 bytes.")
  return originalProject(filename, filename, text, name)
}

// The sole live buffer belongs to Workbench. Only checkpoint its active file, never source.txt.
export function checkpoint(project: StudioProject, source: string): StudioProject {
  if (project.active === ORIGINAL || activeText(project) === source) return project
  const next = { ...project, files: { ...project.files, [project.active]: source } }
  if (circuitFile(project.active)) delete next.reference
  return next
}

export function selectFile(project: StudioProject, name: string) {
  if (name !== ORIGINAL && !Object.hasOwn(project.files, name)) throw Error("This file is no longer in the project.")
  return checkedProject({ ...project, active: name })
}

export function nameFile(project: StudioProject, filename: string, rename = false): StudioProject {
  const name = filename.trim()
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}\.(py|dna|md|txt|json|qasm)$/.test(name)
      || name.includes("..") || name.toLowerCase() === ORIGINAL) {
    throw Error("Use letters, digits, underscores, periods or dashes and a .dna, .qasm, .md, .txt, .py or .json extension. source.txt is reserved.")
  }
  if (rename && project.active === ORIGINAL) throw Error("The original passage cannot be renamed.")
  if (rename && name === project.active) return project
  if (Object.hasOwn(project.files, name)) throw Error("A file with this name already exists.")
  const files = { ...project.files }
  files[name] = rename ? activeText(project) : ""
  if (rename) delete files[project.active]
  return checkedProject({ ...project, files, active: name })
}

function addDraftFile(files: Record<string, string>, name: string, content: string) {
  let target = name
  for (let i = 2; Object.hasOwn(files, target); i++) target = name.replace(/\./, "-" + i + ".")
  files[target] = content
  return target
}

export function convertPassage(
  full: string, mode: CaptureMode, start = 0, end = full.length, parent?: StudioProject,
): StudioProject {
  if (utf8.encode(full).length > 300_000 || !Number.isInteger(start) || !Number.isInteger(end)
    || start < 0 || end > full.length || start >= end) throw Error("Choose a passage up to 300,000 UTF-8 bytes.")
  const excerpt = full.slice(start, end)
  const draft = studioDraft(excerpt, mode)
  const project = parent ?? originalProject(draft.title, "Pasted passage", full)
  const files = { ...project.files }
  const original = parent?.active ?? ORIGINAL
  let ref = original
  if (parent || start || end !== full.length) {
    const name = addDraftFile(files, "excerpt.txt", excerpt)
    const first = full.slice(0, start).split(/\r\n?|\n/).length
    const last = full.slice(0, end - 1).split(/\r\n?|\n/).length
    ref = name + " · " + original + " L" + first + (first === last ? "" : "–L" + last)
  }
  const active = addDraftFile(files, draft.name, draft.content)
  const text = draft.explanation + "\nCreated " + active + " from " + ref + "."
  return checkedProject({ ...project, files, active, messages: [...project.messages, { role: "assistant", text }] })
}

export function appendNote(project: StudioProject, text: string): StudioProject {
  if (!text.trim()) throw Error("Write a note first.")
  return checkedProject({ ...project, messages: [...project.messages, { role: "user", text }] })
}

export function readoutWarning(compiled?: CompileResult | null) {
  if (!compiled?.ok) return null
  const measured = compiled.gates.filter(gate => gate.op === "measure")
  if (compiled.language === "dna-lang" && measured.some((gate, i) => gate.qubits[0] !== i && gate.flatClbit == null)) {
    return "Check measurement order. Counts use qubit order. For CLI slot mapping, import the OpenQASM exported by horus capture."
  }
  if (measured.some(gate => gate.flatClbit != null && gate.flatClbit !== gate.qubits[0])) {
    return "Counts use qubit order. Check classical bit assignments in OpenQASM before comparing results."
  }
  return null
}

export function currentTrace<T extends { sourceSha256: string; file: string }>(project: StudioProject, trace?: T | null) {
  return trace && project.active === trace.file && circuitFile(project.active)
    && trace.sourceSha256 === sha256Hex(activeText(project)) ? trace : undefined
}

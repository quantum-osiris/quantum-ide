"use client"

import { useEffect, useState } from "react"
import { BookOpen, Check, Download, FileText, Search, Terminal } from "lucide-react"
import { packCapsule } from "@/lib/quantum/capsule-zip"
import { manuscript, readBenchmark } from "@/lib/terminal-lab/research-manuscript"
import { DIGEST, MAX_DOWNLOAD, MAX_LEDGER, type PaperSource, type RecordType } from "@/lib/terminal-lab/research"
import "./terminal-research.css"

type Files = Array<{ path: string, content: string }>
type Stage = { onStage: (files: Files) => void, stageDisabled?: boolean }
type Provenance = { doi: string, key: string, sha256: string }
type Artifact = { bytes: ArrayBuffer, sha256: string, verified: string }

const reasons: Record<string, string> = {
  UNAUTHORIZED: "Sign in to your Neon workspace to search Zenodo.",
  FORBIDDEN: "This workspace cannot access the research service.",
  CHECKSUM_MISMATCH: "SHA-256 mismatch. The download was rejected.",
  ZENODO_RATE_LIMITED: "Zenodo is rate limiting requests. Try again later.",
  ZENODO_NOT_FOUND: "Record unavailable. Check the DOI and record number.",
  RECORD_UNAVAILABLE: "That record is unavailable for citation.",
  INVALID_RESEARCH_REQUEST: "Check your query or file details. Use public data only.",
  ARTIFACT_CHANGED: "The record changed. Repeat the search before downloading.",
  ARTIFACT_TOO_LARGE: "Select a file up to 3 MiB.",
}

async function request(body: Record<string, string>) {
  const res = await fetch("/api/horus/terminal/research", {
    method: "POST", credentials: "same-origin", redirect: "error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (!res?.ok) {
    const message = await res?.json().catch(() => null)
    throw Error(reasons[message?.error] ?? "Zenodo could not be reached. Please retry.")
  }
  return res
}

function saveFile(filename: string, bytes: ArrayBuffer) {
  const a = document.createElement("a")
  a.download = filename
  a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
}

function FileReaderPanel({ source, onImport }: {
  source: PaperSource
  onImport: (data: ArrayBuffer, provenance: Provenance) => void
}) {
  const [key, setKey] = useState(source.files[0].key)
  const [pin, setPin] = useState("")
  const [item, setItem] = useState<Artifact>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const file = source.files.find(f => f.key === key)!
  const expected = file.sha256 ?? pin.trim()
  const large = file.size > MAX_DOWNLOAD
  async function download() {
    setBusy(true)
    setError("")
    setItem(undefined)
    try {
      const response = await request({ action: "download", id: source.id, doi: source.doi, key, expected })
      const bytes = await response.arrayBuffer()
      const hash = await crypto.subtle.digest("SHA-256", bytes)
      const sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("")
      if (bytes.byteLength !== file.size || sha256 !== response.headers.get("X-Artifact-SHA256") ||
          (expected && expected.toLowerCase() !== sha256)) throw Error(reasons.CHECKSUM_MISMATCH)
      const verified = response.headers.get("X-Verified-By") === "zenodo" ? "Zenodo" : expected ? "your pin" : ""
      setItem({ bytes, sha256, verified })
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not fetch the file.")
    } finally { setBusy(false) }
  }
  function save() {
    const name = "zenodo-" + source.id + "-" + key.replace(/[^a-z0-9_.-]/gi, "_")
    if (item) saveFile(/\.(csv|json|txt|pdf|zip)$/i.test(name) ? name : name + ".bin", item.bytes)
  }
  return <div className="trs-block">
    <select aria-label="Zenodo file" value={key} disabled={busy}
      onChange={e => { setKey(e.target.value); setItem(undefined); setPin(""); setError("") }}>
      {source.files.map(f => <option key={f.key} value={f.key}>{f.key} · {Math.ceil(f.size / 1024)} KiB</option>)}
    </select>
    {large ? <p>Choose a file up to 3 MiB.</p> : <>
      {file.sha256 ? <code>Zenodo SHA-256 {file.sha256}</code> :
        <label>Expected SHA-256
          <input aria-label="Expected SHA-256" placeholder="Optional independent digest" autoComplete="off"
            disabled={busy} value={pin} onChange={e => { setPin(e.target.value); setItem(undefined); setError("") }} />
        </label>}
      <button type="button" disabled={busy || (!!expected && !DIGEST.test(expected))} onClick={download}>
        <Download size={14} />{busy ? "Checking…" : expected ? "Fetch and verify" : "Fetch and hash"}
      </button>
      {error && <p role="alert">{error}</p>}
      {item && <>
        <p role="status">{item.verified ? "SHA-256 verified against " + item.verified : "SHA-256 calculated only. Provide an independent digest to verify."}</p>
        <code>{item.sha256}</code>
        <div className="trs-row">
          <button type="button" onClick={save}>Save file</button>
          {item.verified && /\.(json|csv)$/i.test(key) && file.size <= MAX_LEDGER &&
            <button type="button" onClick={() => onImport(item.bytes, { doi: source.doi, key, sha256: item.sha256 })}>Import benchmark</button>}
        </div>
      </>}
    </>}
  </div>
}

function Review({ files, onStage, stageDisabled }: { files: Files } & Stage) {
  const [path, setPath] = useState(files[0].path)
  function download() {
    saveFile("manuscript.zip", packCapsule(Object.fromEntries(files.map(f => [f.path, f.content]))).buffer)
  }
  return <div className="trs-panel">
    <label>Review draft
      <select value={path} onChange={e => setPath(e.target.value)}>
        {files.map(f => <option key={f.path}>{f.path}</option>)}
      </select>
    </label>
    <pre tabIndex={0}>{files.find(f => f.path === path)?.content}</pre>
    <div className="trs-row">
      <button type="button" className="trs-primary" disabled={stageDisabled} onClick={() => onStage(files)}><Terminal size={14} />Stage {files.length} files</button>
      <button type="button" onClick={download}><Download size={14} />ZIP</button>
    </div>
    {stageDisabled && <p>Connect to Linux and wait for active tasks to finish before staging.</p>}
    <p>Review each file before approving the terminal write. Nothing is published to Zenodo.</p>
  </div>
}

const blank = { title: "", author: "", aim: "", method: "", discussion: "" }

export function TerminalResearch({ onStage, onDirty, stageDisabled }: Stage & { onDirty?: (dirty: boolean) => void }) {
  const [paper, showPaper] = useState(false)
  const [query, setQuery] = useState("")
  const [type, setType] = useState<RecordType>("all")
  const [results, setResults] = useState<PaperSource[]>()
  const [sources, setSources] = useState<PaperSource[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [draft, setDraft] = useState(blank)
  const [json, setJson] = useState("")
  const [artifact, setArtifact] = useState<Provenance>()
  const [files, setFiles] = useState<Files>()

  const dirty = sources.length > 0 || !!json || Object.values(draft).some(Boolean)
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])

  function changed() { setFiles(undefined); setError("") }
  function toggle(source: PaperSource) {
    changed()
    setSources(current => current.some(s => s.id === source.id)
      ? current.filter(s => s.id !== source.id) : [...current, source])
  }
  async function search() {
    setBusy(true)
    setError("")
    setResults(undefined)
    try {
      const res = await request({ action: "search", query, type })
      setResults((await res.json()).records)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Search failed.")
    } finally { setBusy(false) }
  }
  function importLedger(bytes: ArrayBuffer, origin?: Provenance, source?: PaperSource) {
    if (json && !window.confirm("Replace the current benchmark?")) return
    try {
      const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
      readBenchmark(raw)
      if (source && !sources.some(s => s.id === source.id)) {
        if (sources.length === 10) throw Error("Remove a source to cite the imported file.")
        toggle(source)
      }
      changed()
      setJson(raw)
      setArtifact(origin)
      showPaper(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cannot import this benchmark.")
    }
  }
  function generate() {
    changed()
    try {
      setFiles(manuscript({ ...draft, sources, ledger: json.trim() ? readBenchmark(json) : undefined, artifact }))
    } catch (e) {
      setError(e instanceof Error ? e.message : "Check the draft fields.")
    }
  }
  return <section className="terminal-research" aria-label="Research and drafting">
    <div className="trs-row">
      <button type="button" aria-pressed={!paper} onClick={() => { showPaper(false); setError("") }}>
        <BookOpen size={14} />Zenodo
      </button>
      <button type="button" aria-pressed={paper} onClick={() => { showPaper(true); setError("") }}>
        <FileText size={14} />Manuscript · {sources.length}
      </button>
    </div>
    {sources.length > 0 && <details>
      <summary>Selected references ({sources.length}/10)</summary>
      {sources.map(source => <div className="trs-row" key={source.id}>
        <span className="trs-fill">{source.title}</span>
        <button type="button" onClick={() => toggle(source)}>Remove</button>
      </div>)}
    </details>}
    {!paper ? <>
      <form className="trs-block" onSubmit={e => { e.preventDefault(); void search() }}>
        <label>Public Zenodo search
          <input type="search" placeholder="Topic, DOI or record ID" disabled={busy} value={query} required maxLength={240}
            onChange={e => setQuery(e.target.value)} />
        </label>
        <div className="trs-row">
          <select className="trs-fill" aria-label="Record type" disabled={busy} value={type} onChange={e => setType(e.target.value as RecordType)}>
            <option value="all">All records</option>
            <option value="preprint">Preprints</option>
            <option value="dataset">Datasets</option>
          </select>
          <button type="submit" className="trs-primary" disabled={busy || !query.trim()}>
            <Search size={14} />{busy ? "Searching…" : "Search"}
          </button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      {!results && !busy && <p>Zenodo receives your search terms. Add DOI references to draft a review, or open Manuscript to start with experimental data.</p>}
      {results && <p role="status">{results.length ? results.length + " citable records shown." : "No matching DOI records. Try a broader query."}</p>}
      {results?.map(s => {
        const added = sources.some(source => source.id === s.id)
        return <article key={s.id} className="trs-panel">
          <p>{[s.kind, s.date, s.authors.length > 1 ? s.authors[0] + " et al." : s.authors[0]].filter(Boolean).join(" · ")}</p>
          <strong>{s.title}</strong>
          <a href={"https://doi.org/" + s.doi} target="_blank" rel="noopener noreferrer">{s.doi}</a>
          {s.summary && <details><summary>Description</summary><p>{s.summary}</p></details>}
          {s.files.length > 0 && <details><summary>Artifacts ({s.files.length})</summary>
            <FileReaderPanel source={s} onImport={(bytes, origin) => importLedger(bytes, origin, s)} />
          </details>}
          <button type="button" aria-pressed={added} onClick={() => toggle(s)} disabled={!added && sources.length === 10}>
            {added && <Check size={14} />}{added ? "Included in manuscript" : "Add reference"}
          </button>
        </article>
      })}
    </> : <>
      <form className="trs-block" onSubmit={e => { e.preventDefault(); generate() }}>
        <label>Title<input required value={draft.title} maxLength={240} onChange={e => { changed(); setDraft({ ...draft, title: e.target.value }) }} /></label>
        <label>Author<input required value={draft.author} placeholder="Family name, given name" maxLength={160}
          onChange={e => { changed(); setDraft({ ...draft, author: e.target.value }) }} /></label>
        {(["aim", "method", "discussion"] as const).map(key => <label key={key}>
          {{ aim: "Research question", method: "Methodology", discussion: "Interpretation and limitations (optional)" }[key]}
          <textarea required={key !== "discussion"} rows={key === "method" ? 3 : 2} maxLength={4000} value={draft[key]}
            placeholder={key === "method" ? "Protocol, controls, sampling and uncertainty" : ""}
            onChange={e => { changed(); setDraft({ ...draft, [key]: e.target.value }) }} />
        </label>)}
        <details open={!!artifact || !sources.length}>
          <summary>Experimental data {json ? "· loaded" : "· JSON or CSV"}</summary>
          <p>Import a BlueQubit CPU receipt or up to 128 rows (160 KiB). Label each DRY-RUN, SIM or HW. Use null for missing measurements.</p>
          <code>{'[{"tier":"SIM","metric":"fidelity","value":null,"uncertainty":null,"n":0,"seed":42}]'}</code>
          <p>For CSV, use the same column names with one observation per line. Optional fields include run and note.</p>
          <input type="file" accept=".json,.csv,application/json,text/csv" aria-label="Import benchmark JSON or CSV" onChange={async e => {
            const file = e.target.files?.[0]
            e.target.value = ""
            if (!file) return
            if (file.size > MAX_LEDGER) { setError("Choose a file up to 160 KiB."); return }
            try { importLedger(await file.arrayBuffer()) } catch { setError("Cannot open the file.") }
          }} />
          {artifact && <p>Verified file {artifact.key} · {artifact.doi}. Editing removes the source verification.</p>}
          <textarea rows={4} aria-label="Benchmark JSON or CSV" placeholder="Paste JSON or CSV" value={json} spellCheck={false}
            onChange={e => { changed(); setJson(e.target.value); setArtifact(undefined) }} />
        </details>
        <p>HORUS extracts relevant passages from the selected public descriptions. Check claims against the originals before publication.</p>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="trs-primary"><FileText size={14} />Build draft</button>
      </form>
      {files && <Review files={files} onStage={onStage} stageDisabled={stageDisabled} />}
    </>}
  </section>
}

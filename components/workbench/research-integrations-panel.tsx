"use client"

import { useLayoutEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { ArrowDownToLine, ExternalLink, GitBranch, Search, ShieldCheck } from "lucide-react"
import { compileSource } from "@/lib/quantum/engine"
import { jcsCanonicalize, jcsSha256Hex } from "@/lib/osiris/jcs"

const REPOSITORIES = [
  "quantum-osiris/osiris-cli",
  "quantum-osiris/dnalang-core",
  "quantum-osiris/quantum-osiris-portfolio",
] as const

const WORKFLOW = `name: OSIRIS source integrity\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  verify-source:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - name: Install osiris-cli\n        run: pip install osiris-cli\n      - name: Verify source (simulation / static checks only)\n        run: osiris verify adaptive_qec.dna --dry-run`

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:IBM_QUANTUM_TOKEN|QUANTINUUM(?:_NEXUS)?_TOKEN|IONQ_API_KEY|BLUEQUBIT_API_KEY|GITHUB_TOKEN|ZENODO_TOKEN)\s*[:=]\s*["']?[^\s"'`]+/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ya29\.[A-Za-z0-9_.-]{20,}|AIza[0-9A-Za-z_-]{25,}|sk-[A-Za-z0-9_-]{20,})\b/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~-]{20,}/gi,
]

function redactCredentialText(value: string): { value: string; redactions: number } {
  let text = value
  let redactions = 0
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match) => {
      redactions += 1
      if (/^[^:=]+\s*[:=]/.test(match)) return `${match.split(/[:=]/, 1)[0]}=[REDACTED]`
      return "[REDACTED_CREDENTIAL]"
    })
  }
  return { value: text, redactions }
}

function saveJson(filename: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }))
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

interface SearchResult {
  id: string
  source: "zenodo" | "github"
  title: string
  summary: string
  url: string
  doi?: string
  stars?: number
  provenance?: string
}

export function ResearchIntegrationsPanel({
  activeSource,
  activeFilename,
  receiptSha256,
  tab,
  onTabChange,
  importDisabled,
  onLoadSource,
}: {
  activeSource: string
  activeFilename: string
  receiptSha256: string | null
  tab: "github" | "zenodo"
  onTabChange: (tab: "github" | "zenodo") => void
  importDisabled: boolean
  onLoadSource: (source: string, filename: string, origin: string) => boolean
}) {
  const [repository, setRepository] = useState<(typeof REPOSITORIES)[number]>(REPOSITORIES[0])
  const [files, setFiles] = useState<Array<{ path: string; size?: number }>>([])
  const [query, setQuery] = useState("quantum error correction")
  const [results, setResults] = useState<SearchResult[]>([])
  const [fallback, setFallback] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [fileSource, setFileSource] = useState<string | null>(null)

  // A delayed GitHub response must never replace a different file or a later edit.
  const pendingFile = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pendingFile.current?.abort(), [
    activeFilename, activeSource, repository, tab, importDisabled,
  ])

  const redacted = useMemo(() => redactCredentialText(activeSource), [activeSource])
  const safeCompile = useMemo(() => compileSource(redacted.value), [redacted.value])
  const safeFilename = /^[A-Za-z0-9_.-]{1,100}\.(?:dna|qasm)$/i.test(activeFilename) ? activeFilename : "active-circuit.dna"

  const refreshFiles = async () => {
    setLoading(true)
    setNotice(null)
    setFileSource(null)
    try {
      const response = await fetch(`/api/osiris/public-github?repo=${encodeURIComponent(repository)}`, { cache: "no-store" })
      const body = (await response.json()) as { files?: Array<{ path: string; size?: number }>; source?: string; error?: string }
      if (!response.ok) throw new Error(body.error ?? "Repository listing failed")
      setFiles(body.files ?? [])
      setFileSource(body.source ?? null)
      if (body.source === "LOCAL_FIXTURE_FALLBACK") setNotice("Public API unavailable or rate-limited. Showing bundled local examples, not remote repository files.")
    } catch {
      setFiles([])
      setNotice("Repository list could not be fetched. Try again when GitHub is reachable.")
    } finally {
      setLoading(false)
    }
  }

  const loadFile = async (path: string) => {
    const controller = new AbortController()
    pendingFile.current = controller
    setLoading(true)
    setNotice(null)
    try {
      const response = await fetch(`/api/osiris/public-github?repo=${encodeURIComponent(repository)}&path=${encodeURIComponent(path)}`, { cache: "no-store", signal: controller.signal })
      const body = (await response.json()) as { content?: string; source?: string; error?: string; path?: string }
      controller.signal.throwIfAborted()
      if (!response.ok || typeof body.content !== "string") throw new Error(body.error ?? "File import failed")
      const imported = redactCredentialText(body.content)
      const filename = (body.path ?? path).split("/").at(-1) ?? "imported-circuit.dna"
      if (!onLoadSource(imported.value, filename, body.source ?? "public GitHub")) {
        setNotice("Import canceled. Your editor is unchanged.")
        return
      }
      setNotice(imported.redactions > 0 ? `Imported after redacting ${imported.redactions} credential-like value(s).` : `Loaded ${filename} from ${body.source === "LOCAL_FIXTURE_FALLBACK" ? "a local example fixture" : repository}.`)
    } catch {
      setNotice(controller.signal.aborted
        ? "Import canceled because the workspace changed."
        : "The file could not be imported. No remote code was executed.")
    } finally {
      pendingFile.current = null
      setLoading(false)
    }
  }

  const searchPublicResearch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    setNotice(null)
    try {
      const response = await fetch(`/api/osiris/public-research?q=${encodeURIComponent(query)}&limit=6`, { cache: "no-store" })
      const body = (await response.json()) as { zenodo?: SearchResult[]; github?: SearchResult[]; fallback?: SearchResult[]; sources?: { zenodo?: string }; error?: string }
      if (!response.ok) throw new Error(body.error ?? "Research search failed")
      setResults(tab === "zenodo" ? (body.zenodo ?? []) : (body.github ?? []))
      setFallback(tab === "zenodo" ? (body.fallback ?? []) : [])
      if (!(body.zenodo?.length || body.github?.length)) setNotice("No live records returned. Curated ledger entries, if shown, are marked as local evidence rather than live API results.")
    } catch {
      setResults([])
      setFallback([])
      setNotice("Public search is unavailable. Retry when the service is reachable.")
    } finally {
      setLoading(false)
    }
  }

  const exportGithubBundle = () => {
    if (!safeCompile.ok) {
      setNotice("The redacted active source does not compile; no export was generated.")
      return
    }
    const workflowName = safeFilename
    const workflow = WORKFLOW.replaceAll("adaptive_qec.dna", workflowName)
    const provenance = {
      schema: "osiris.github-provenance-bundle.v1",
      source_sha256: safeCompile.sourceSha256,
      openqasm3_sha256: safeCompile.qasmSha256,
      receipt_sha256: redacted.redactions === 0 ? receiptSha256 : null,
      credential_redactions: redacted.redactions,
      execution_class: "CLASSICAL_SIMULATOR",
      hardware: false,
      note: "Bundle preparation is not a GitHub commit, pull request, hardware dispatch, or QPU verification.",
    }
    const payload = {
      schema: "osiris.github-export-bundle.v1",
      files: {
        [workflowName]: redacted.value,
        "openqasm/active.qasm": safeCompile.openqasm3,
        ".github/workflows/osiris-verify.yml": workflow,
      },
      provenance,
      provenance_sha256: jcsSha256Hex(provenance),
    }
    void jcsCanonicalize(payload)
    saveJson("osiris-github-provenance-bundle.json", payload)
    setNotice(redacted.redactions ? `Exported with ${redacted.redactions} redaction(s); the prior receipt hash was omitted because source bytes changed.` : "Exported provenance bundle. Review the included workflow before enabling it in a repository.")
  }

  const exportZenodoManifest = () => {
    const safeTitle = `OSIRIS research deposit: ${safeFilename}`.slice(0, 150)
    const metadata = {
      upload_type: "dataset",
      title: safeTitle,
      publication_date: new Date().toISOString().slice(0, 10),
      description: "Researcher-prepared metadata draft. Add the actual dataset and verify all claims before depositing.",
      creators: [{ name: "Researcher Name" }],
      keywords: ["quantum computing", "OpenQASM 3.0", "provenance"],
      related_identifiers: receiptSha256 && redacted.redactions === 0 ? [{ identifier: `urn:sha256:${receiptSha256}`, relation: "isSupplementTo", scheme: "url" }] : [],
      notes: "Draft only. Zenodo assigns a DOI only after an authorized deposit; this file does not create a record.",
    }
    saveJson("zenodo.json", metadata)
    setNotice("Downloaded a Zenodo metadata draft. No record was deposited and no DOI was minted.")
  }

  const visibleResults = results.length ? results : fallback

  return (
    <section data-testid="research-integrations-panel" className="@container h-full min-w-0 overflow-y-auto rounded-xl border border-border bg-card text-card-foreground">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border px-4 py-4 sm:px-5">
        <div><p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-primary">Public research &amp; provenance</p><h2 className="mt-1 text-lg font-semibold tracking-tight">GitHub &amp; Zenodo</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">Public APIs are read-only. Exports contain redacted source and no provider credentials.</p></div>
        <div className="flex gap-1 rounded-md border border-border bg-muted/50 p-1" role="group" aria-label="Research integration view">
          <button type="button" onClick={() => { onTabChange("github"); setResults([]); setFallback([]) }} aria-pressed={tab === "github"} className={`rounded px-3 py-1.5 text-xs font-medium ${tab === "github" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>GitHub</button>
          <button type="button" onClick={() => { onTabChange("zenodo"); setResults([]); setFallback([]) }} aria-pressed={tab === "zenodo"} className={`rounded px-3 py-1.5 text-xs font-medium ${tab === "zenodo" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>Zenodo</button>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-5 p-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(260px,0.82fr)] @2xl:p-5">
        {tab === "github" ? (
          <section className="min-w-0">
            <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Allowlisted public repository
              <select value={repository} onChange={(event) => { setRepository(event.target.value as (typeof REPOSITORIES)[number]); setFiles([]); setFileSource(null) }} className="h-10 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm text-foreground">
                {REPOSITORIES.map((repo) => <option key={repo} value={repo}>{repo}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => void refreshFiles()} disabled={loading} className="mt-3 inline-flex min-h-9 items-center gap-2 rounded-md border border-border px-3 text-xs font-medium hover:bg-muted disabled:opacity-50"><GitBranch className="size-3.5" />{loading ? "Loading…" : "Browse .dna / .qasm files"}</button>
            {fileSource && <p className="mt-2 font-mono text-[10px] text-muted-foreground">SOURCE: {fileSource}</p>}
            <ul className="mt-3 flex max-h-72 flex-col gap-1 overflow-y-auto">
              {files.map((file) => <li key={file.path}><button type="button" onClick={() => void loadFile(file.path)} disabled={loading || importDisabled} className="flex min-h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md px-2 text-left text-xs hover:bg-muted disabled:opacity-50"><span className="truncate font-mono">{file.path}</span><span className="shrink-0 text-muted-foreground">Import</span></button></li>)}
            </ul>
            {files.length === 0 && <p className="mt-3 text-xs leading-5 text-muted-foreground">Select a repository and browse. Local fixtures appear only when the GitHub API is unavailable or rate-limited.</p>}
          </section>
        ) : (
          <section className="min-w-0">
            <form onSubmit={(event) => void searchPublicResearch(event)} className="flex gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-3"><Search className="size-4 shrink-0 text-muted-foreground" /><span className="sr-only">Search Zenodo and GitHub</span><input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={160} className="min-w-0 flex-1 bg-transparent py-2.5 text-sm outline-none" /></label>
              <button type="submit" disabled={loading} className="rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:opacity-50">{loading ? "Searching…" : "Search"}</button>
            </form>
            <ul className="mt-3 flex max-h-72 flex-col gap-2 overflow-y-auto">
              {visibleResults.map((item) => {
                const allowed = item.url.startsWith("https://zenodo.org/") || item.url.startsWith("https://github.com/") || item.url.startsWith("https://doi.org/")
                return <li key={item.id} className="rounded-md border border-border bg-background p-3"><div className="flex items-start justify-between gap-2"><a href={allowed ? item.url : undefined} target="_blank" rel="noreferrer" className="text-sm font-medium hover:underline">{item.title}</a><span className="shrink-0 rounded border border-border px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">{item.provenance ?? "PUBLIC API"}</span></div><p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">{item.summary}</p>{item.doi && <p className="mt-1 font-mono text-[10px] text-muted-foreground">{item.doi}</p>}</li>
              })}
            </ul>
            {visibleResults.length === 0 && <p className="mt-3 text-xs text-muted-foreground">Search Zenodo and GitHub public metadata. Local evidence ledger fallback is labeled separately.</p>}
          </section>
        )}

        <aside className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4">
          <div className="flex items-start gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-700" /><p className="text-xs leading-5 text-muted-foreground">Credential-like source text is redacted before exports. If any redaction occurs, an existing receipt hash is omitted because the exported bytes differ.</p></div>
          <div className="grid gap-2">
            <button type="button" onClick={exportGithubBundle} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-foreground px-3 text-xs font-semibold text-background"><ArrowDownToLine className="size-3.5" /> Export GitHub provenance bundle</button>
            <button type="button" onClick={exportZenodoManifest} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-border bg-background px-3 text-xs font-medium"><ArrowDownToLine className="size-3.5" /> Download Zenodo metadata draft</button>
          </div>
          <p className="break-all font-mono text-[10px] text-muted-foreground">Active file: {safeFilename}{receiptSha256 && redacted.redactions === 0 ? ` · receipt ${receiptSha256.slice(0, 12)}…` : " · receipt not attached"}</p>
          {safeCompile.ok ? <p className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">QASM ISA SHA-256 · {safeCompile.qasmSha256.slice(0, 16)}…</p> : <p className="text-xs text-amber-700">Active source needs a valid compile before export.</p>}
          {notice && <p role="status" className="text-xs leading-5 text-foreground">{notice}</p>}
          <Link href="/verify" className="inline-flex items-center gap-1 self-start text-xs font-medium text-primary hover:underline">Open Verify &amp; Ledger <ExternalLink className="size-3" /></Link>
        </aside>
      </div>
    </section>
  )
}

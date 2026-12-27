"use client"

import { useLayoutEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { ArrowDownToLine, ExternalLink, GitBranch, GitPullRequest, Search, ShieldCheck } from "lucide-react"
import { compileSource, sha256Hex } from "@/lib/quantum/engine"
import { describeSourceStatus, type ResearchSourceStatus } from "@/lib/osiris/research-radar"
import { jcsCanonicalize, jcsSha256Hex } from "@/lib/osiris/jcs"
import {
  GITHUB_REPOSITORIES as REPOSITORIES, bindChange, prepareChange, redactCredentialText,
  safeCircuitName, suggestedDraft, type GitHubDraft, type PublicRepository,
} from "@/lib/horus/github-preparation"

const WORKFLOW = `name: OSIRIS source integrity\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  verify-source:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - name: Install osiris-cli\n        run: pip install osiris-cli\n      - name: Verify source (simulation / static checks only)\n        run: osiris verify adaptive_qec.dna --dry-run`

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
  const [defaultBranch, setDefaultBranch] = useState<string | null>(null)
  const pendingListing = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pendingListing.current?.abort(), [repository, tab])

  // A delayed GitHub response must never replace a different file or a later edit.
  const pendingFile = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => pendingFile.current?.abort(), [
    activeFilename, activeSource, repository, tab, importDisabled,
  ])

  const redacted = useMemo(() => redactCredentialText(activeSource), [activeSource])
  const safeCompile = useMemo(() => compileSource(redacted.value), [redacted.value])
  const safeFilename = safeCircuitName(activeFilename)
  const isCircuit = /\.(dna|qasm)$/i.test(activeFilename)
  const exportable = isCircuit && safeCompile.ok
  const currentReceipt = exportable && !redacted.redactions && receiptSha256 && /^[0-9a-f]{64}$/.test(receiptSha256) ? receiptSha256 : null
  const sourceScope = useMemo(() => redacted.redactions ? sha256Hex(activeSource) : safeCompile.sourceSha256, [activeSource, redacted.redactions, safeCompile.sourceSha256])

  const refreshFiles = async () => {
    const controller = new AbortController()
    pendingListing.current = controller
    setLoading(true)
    setNotice(null)
    setFileSource(null)
    try {
      const response = await fetch(`/api/osiris/public-github?repo=${encodeURIComponent(repository)}`, { cache: "no-store", signal: controller.signal })
      const body = (await response.json()) as { files?: Array<{ path: string; size?: number }>; source?: string; branch?: string; error?: string }
      controller.signal.throwIfAborted()
      if (!response.ok) throw new Error(body.error ?? "Repository listing failed")
      setFiles(body.files ?? [])
      setDefaultBranch(body.source === "LIVE_PUBLIC_API" && typeof body.branch === "string" ? body.branch : null)
      setFileSource(body.source ?? null)
      if (body.source === "LOCAL_FIXTURE_FALLBACK") setNotice("Public API unavailable or rate-limited. Showing bundled local examples, not remote repository files.")
    } catch {
      if (controller.signal.aborted) return
      setFiles([])
      setDefaultBranch(null)
      setNotice("Repository list could not be fetched. Try again when GitHub is reachable.")
    } finally {
      pendingListing.current = null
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
      const body = (await response.json()) as { zenodo?: SearchResult[]; github?: SearchResult[]; fallback?: SearchResult[]; status?: { zenodo?: ResearchSourceStatus; github?: ResearchSourceStatus }; error?: string }
      if (!response.ok) throw new Error(body.error ?? "Research search failed")
      const live = [...(body.zenodo ?? []), ...(body.github ?? [])]
      setResults(live)
      setFallback(body.fallback ?? [])
      setNotice([
        describeSourceStatus("Zenodo", body.status?.zenodo),
        describeSourceStatus("GitHub", body.status?.github),
        !live.length && body.fallback?.length ? "Showing pinned ledger entries, which are marked LOCAL_LEDGER and are not live results." : null,
      ].filter(Boolean).join(" ") || null)
    } catch {
      setResults([])
      setFallback([])
      setNotice("Public search is unavailable. Retry when the service is reachable.")
    } finally {
      setLoading(false)
    }
  }

  const exportGithubBundle = (change: ReturnType<typeof prepareChange> | null) => {
    if (!exportable) {
      setNotice("Select a DNA-Lang or OpenQASM file that compiles after redaction.")
      return
    }
    const workflowName = safeFilename
    const template = change ? WORKFLOW.replace("branches: [main]", "branches: [" + JSON.stringify(change.base_branch) + "]") : WORKFLOW
    const workflow = template.replaceAll("adaptive_qec.dna", workflowName)
    const provenance = {
      schema: "osiris.github-provenance-bundle.v1",
      source_sha256: safeCompile.sourceSha256,
      openqasm3_sha256: safeCompile.qasmSha256,
      receipt_sha256: currentReceipt,
      credential_redactions: redacted.redactions,
      execution_class: "CLASSICAL_SIMULATOR",
      hardware: false,
      note: "Bundle preparation is not a GitHub commit, pull request, hardware dispatch, or QPU verification.",
    }
    const files = {
      [workflowName]: redacted.value,
      "openqasm/active.qasm": safeCompile.openqasm3,
      ".github/workflows/osiris-verify.yml": workflow,
    }
    const provenanceSha256 = jcsSha256Hex(provenance)
    const payload = {
      schema: "osiris.github-export-bundle.v1",
      files,
      provenance,
      provenance_sha256: provenanceSha256,
      ...(change ? bindChange(change, files, provenanceSha256) : {}),
    }
    void jcsCanonicalize(payload)
    saveJson("osiris-github-provenance-bundle.json", payload)
    const count = redacted.redactions + (change?.credential_redactions ?? 0)
    setNotice([
      change ? "Downloaded the local commit and PR draft with the bundle. Nothing was pushed." : "Downloaded the provenance bundle.",
      count ? count + " credential-like value(s) removed." : "",
      redacted.redactions ? "The source changed during redaction, so the receipt hash was omitted." : "",
      "Review the files and workflow before use.",
    ].filter(Boolean).join(" "))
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
      related_identifiers: currentReceipt ? [{ identifier: `urn:sha256:${currentReceipt}`, relation: "isSupplementTo", scheme: "url" }] : [],
      notes: "Draft only. Zenodo assigns a DOI only after an authorized deposit; this file does not create a record.",
    }
    saveJson("zenodo.json", metadata)
    setNotice("Downloaded a Zenodo metadata draft. No record was deposited and no DOI was minted.")
  }

  const visibleResults = results.length ? results : fallback

  return (
    <section data-testid="research-integrations-panel" className="@container h-full min-w-0 overflow-y-auto rounded-xl border border-border bg-card text-card-foreground">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border px-4 py-4 sm:px-5">
        <div><p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-primary">Public research &amp; provenance</p><h2 className="mt-1 text-lg font-semibold tracking-tight">GitHub &amp; Zenodo</h2><p className="mt-1 text-xs leading-5 text-muted-foreground">Public APIs are read-only. Prepare changes locally and review exports before sharing.</p></div>
        <div className="flex gap-1 rounded-md border border-border bg-muted/50 p-1" role="group" aria-label="Research integration view">
          <button type="button" onClick={() => { onTabChange("github"); setResults([]); setFallback([]) }} aria-pressed={tab === "github"} className={`rounded px-3 py-1.5 text-xs font-medium ${tab === "github" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>GitHub</button>
          <button type="button" onClick={() => { onTabChange("zenodo"); setResults([]); setFallback([]) }} aria-pressed={tab === "zenodo"} className={`rounded px-3 py-1.5 text-xs font-medium ${tab === "zenodo" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"}`}>Zenodo</button>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-5 p-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(260px,0.82fr)] @2xl:p-5">
        {tab === "github" ? (
          <section className="min-w-0">
            <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Allowlisted public repository
              <select value={repository} onChange={(event) => { setRepository(event.target.value as (typeof REPOSITORIES)[number]); setFiles([]); setFileSource(null); setDefaultBranch(null); setNotice(null) }} className="h-10 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm text-foreground">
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
            {visibleResults.length === 0 && <p className="mt-3 text-xs text-muted-foreground">Search Zenodo and GitHub public metadata. Pinned ledger entries that match are labeled separately.</p>}
          </section>
        )}

        <aside className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <div className="flex items-start gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-700" /><p className="text-xs leading-5 text-muted-foreground">Recognized credentials are removed from source and draft text. When source bytes change, the export omits the receipt link.</p></div>
          <div className="grid gap-2">
            <GitHubExport
              key={JSON.stringify([repository, activeFilename, sourceScope])}
              repository={repository} filename={safeFilename} defaultBranch={defaultBranch}
              sourceSha256={safeCompile.sourceSha256} canPrepare={tab === "github" && exportable}
              disabled={!exportable} onExport={exportGithubBundle}
            />
            <button type="button" onClick={exportZenodoManifest} disabled={!isCircuit} className="disabled:opacity-50 inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-border bg-background px-3 text-xs font-medium"><ArrowDownToLine className="size-3.5" /> Download Zenodo metadata draft</button>
          </div>
          <p className="break-all font-mono text-[10px] text-muted-foreground">Active file: {isCircuit ? safeFilename : "Non-circuit file"}{currentReceipt ? ` · receipt ${currentReceipt.slice(0, 12)}…` : " · receipt not attached"}</p>
          {exportable ? <p className="inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">QASM ISA SHA-256 · {safeCompile.qasmSha256.slice(0, 16)}…</p> : <p className="text-xs text-amber-800 dark:text-amber-300">Select a valid .dna or .qasm file to prepare a GitHub export.</p>}
          {notice && <p role="status" className="text-xs leading-5 text-foreground">{notice}</p>}
          <Link href="/verify" className="inline-flex items-center gap-1 self-start text-xs font-medium text-primary hover:underline">Open Verify &amp; Ledger <ExternalLink className="size-3" /></Link>
        </aside>
      </div>
    </section>
  )
}

type GitHubExportProps = {
  repository: PublicRepository
  filename: string
  sourceSha256: string
  defaultBranch: string | null
  canPrepare: boolean
  disabled: boolean
  onExport: (change: ReturnType<typeof prepareChange> | null) => void
}

// A draft is scoped to the active repository and exact editor bytes by the parent key.
// It stays in this panel and only leaves the browser in a user-requested download.
function GitHubExport({
  repository, filename, sourceSha256, defaultBranch, canPrepare, disabled, onExport,
}: GitHubExportProps) {
  const [localDraft, setDraft] = useState<GitHubDraft | null>(null)
  const draft = canPrepare ? localDraft : null
  const update = (field: keyof GitHubDraft, value: string) => {
    if (draft) setDraft({ ...draft, [field]: value })
  }
  let prepared: ReturnType<typeof prepareChange> | null = null
  let error = ""
  if (draft) {
    try { prepared = prepareChange(repository, draft) }
    catch (cause) { error = cause instanceof Error ? cause.message : "Review the draft fields." }
  }
  const fieldClass = "w-full min-w-0 rounded-md border border-input bg-background px-2 py-2 text-sm font-normal text-foreground focus-visible:outline-2 focus-visible:outline-ring"
  return (
    <>
      {canPrepare && <button type="button" className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-border bg-card px-3 text-xs font-medium hover:bg-muted"
        aria-expanded={!!draft} onClick={() => setDraft(draft ? null : suggestedDraft(filename, sourceSha256, defaultBranch))}>
        <GitPullRequest className="size-4 shrink-0" aria-hidden />
        {draft ? "Remove draft from export" : "Prepare commit & PR"}
      </button>}
      {draft && (
        <fieldset className="grid min-w-0 gap-2.5 text-xs font-medium" aria-label="Local GitHub change draft">
          <p className="break-words font-normal leading-5 text-muted-foreground">
            Prepare <strong>{filename}</strong> for <strong>{repository}</strong>. Editing the circuit or changing repositories clears this draft.
          </p>
          {(["base", "head", "message", "title"] as const).map(field => (
            <label className="grid min-w-0 gap-1" key={field}>
              {{ base: "Base branch", head: "Change branch", message: "Commit message", title: "PR title" }[field]}
              <input className={fieldClass} type="text" autoComplete="off" value={draft[field]} maxLength={120}
                onChange={event => update(field, event.target.value)} />
            </label>
          ))}
          <label className="grid min-w-0 gap-1">
            PR description
            <textarea className={fieldClass} autoComplete="off" value={draft.body} rows={4} maxLength={4000}
              onChange={event => update("body", event.target.value)} />
          </label>
          {error && <p role="alert" className="leading-5 text-destructive">{error}</p>}
          {prepared && <>
            <details className="rounded-md border border-border bg-background px-2.5 py-2.5">
              <summary className="cursor-pointer">Preview export</summary>
              <div className="mt-2 space-y-2 break-words font-normal leading-5">
                <p className="break-all font-mono">{prepared.head_branch} → {prepared.base_branch}</p>
                <p><strong>Commit</strong> {prepared.commit_message}</p>
                <p><strong>PR</strong> {prepared.pull_request.title}</p>
                <p className="whitespace-pre-wrap">{prepared.pull_request.body}</p>
                <p className="break-all font-mono text-muted-foreground">Source SHA-256 {sourceSha256}</p>
              </div>
            </details>
            {prepared.credential_redactions > 0 && <p role="status" className="text-amber-800 dark:text-amber-300">
              {prepared.credential_redactions} credential-like value(s) removed from the draft.
            </p>}
          </>}
          <p className="font-normal leading-5 text-muted-foreground">The download includes the circuit, OpenQASM and a workflow template. Verify branch names before use. GitHub stays unchanged.</p>
        </fieldset>
      )}
      <button type="button" onClick={() => onExport(prepared)} disabled={disabled || !!error}
        className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-foreground px-3 py-2 text-xs font-semibold text-background disabled:opacity-50">
        <ArrowDownToLine className="size-3.5 shrink-0" aria-hidden />
        {draft ? "Download bundle with commit & PR draft" : "Export GitHub provenance bundle"}
      </button>
    </>
  )
}

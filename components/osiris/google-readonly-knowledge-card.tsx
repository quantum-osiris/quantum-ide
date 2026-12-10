"use client"

import { useEffect, useState } from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Input } from "@/components/ui/input"
import { BookOpen, Check, Copy, Download, FileCode2, Search, ShieldCheck } from "lucide-react"

interface DriveFileSummary {
  id: string
  name: string
  mimeType: string
  modifiedTime: string
  isNotebook: boolean
  blockedSecretName: boolean
}

interface ImportReceiptView {
  schema: string
  file_id: string
  source_name: string
  mime_type: string
  is_notebook: boolean
  detected_format: string
  byte_length: number
  content_sha256: string
  redactions_applied: number
  execution_class: string
  hardware: boolean
  learnable: boolean
  training_eligible: boolean
  imported_at_utc: string
}

interface ImportedArtifactState {
  content: string
  extractedCircuitSource: string | null
  receipt: ImportReceiptView
  receipt_sha256: string
}

export function GoogleReadonlyKnowledgeCard() {
  const [serverConfigured, setServerConfigured] = useState(false)
  const [ephemeralToken, setEphemeralToken] = useState("")
  const [searchQuery, setSearchQuery] = useState("")
  const [busy, setBusy] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [files, setFiles] = useState<DriveFileSummary[]>([])
  const [imported, setImported] = useState<ImportedArtifactState | null>(null)
  const [copiedFlag, setCopiedFlag] = useState(false)

  useEffect(() => {
    let active = true
    fetch("/api/osiris/integrations/google-readonly", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { serverConfigured?: boolean } | null) => {
        if (active && data) {
          setServerConfigured(Boolean(data.serverConfigured))
        }
      })
      .catch(() => {
        /* offline / guest fallback */
      })
    return () => {
      active = false
    }
  }, [])

  async function runQuery(action: "list" | "notebooks") {
    setBusy(true)
    setErrorText(null)
    try {
      const resp = await fetch("/api/osiris/integrations/google-readonly", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          accessToken: ephemeralToken.trim() || undefined,
          query: searchQuery.trim() || undefined,
          pageSize: 15,
        }),
      })
      const payload = (await resp.json().catch(() => null)) as {
        error?: string
        files?: DriveFileSummary[]
      } | null
      if (!resp.ok) {
        setErrorText(payload?.error ?? `Google read-only request failed (HTTP ${resp.status})`)
        return
      }
      setFiles(Array.isArray(payload?.files) ? payload.files : [])
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Network error querying Google Drive")
    } finally {
      setBusy(false)
    }
  }

  async function handleImport(fileId: string) {
    setBusy(true)
    setErrorText(null)
    setCopiedFlag(false)
    try {
      const resp = await fetch("/api/osiris/integrations/google-readonly", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import",
          accessToken: ephemeralToken.trim() || undefined,
          fileId,
        }),
      })
      const payload = (await resp.json().catch(() => null)) as
        | (ImportedArtifactState & { error?: string })
        | null
      if (!resp.ok || !payload?.receipt) {
        setErrorText(payload?.error ?? `Import failed (HTTP ${resp.status})`)
        return
      }
      setImported({
        content: payload.content,
        extractedCircuitSource: payload.extractedCircuitSource,
        receipt: payload.receipt,
        receipt_sha256: payload.receipt_sha256,
      })
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Network error importing Drive file")
    } finally {
      setBusy(false)
    }
  }

  async function copyContent(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedFlag(true)
      setTimeout(() => setCopiedFlag(false), 2000)
    } catch {
      setErrorText("Clipboard write was blocked by browser permissions.")
    }
  }

  return (
    <GlassCard depth={2} className="border-cyan-500/30 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-muted text-cyan-400">
            <BookOpen className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-semibold">Google Drive &amp; Colab Notebooks (Read-Only Import)</h3>
            <div className="flex flex-wrap items-center gap-1.5 mt-1">
              <Badge variant="outline" className="text-[11px] font-mono">
                drive.readonly
              </Badge>
              <Badge variant="outline" className="text-[11px] font-mono">
                notebooks.readonly
              </Badge>
              <Badge variant="outline" className="text-[11px] font-mono text-emerald-400 border-emerald-500/40">
                RFC 8785 Receipt · Zero DB Token Persistence
              </Badge>
            </div>
          </div>
        </div>
        {serverConfigured ? (
          <Badge className="bg-emerald-500/15 text-emerald-300 border-emerald-500/30">
            <ShieldCheck className="h-3 w-3 mr-1" />
            Server OAuth Ready
          </Badge>
        ) : (
          <Badge variant="outline">Ephemeral Token Mode</Badge>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        Import Google Docs, Markdown research notes, Colab <code className="font-mono">.ipynb</code> notebooks, OpenQASM 3.0, or{" "}
        <code className="font-mono">{"dna::}{::lang"}</code> circuits over read-only HTTP GET. Secret-shaped filenames are blocked before download, leaked tokens are scrubbed, and every import mints a canonical RFC 8785 SHA-256 receipt (<code className="font-mono">training_eligible=false</code>).
      </p>

      <div className="grid md:grid-cols-2 gap-3">
        <label htmlFor="google-readonly-ephemeral-token" className="space-y-1 block">
          <span className="text-[11px] font-mono text-muted-foreground">
            {serverConfigured
              ? "Optional Override Access Token (server refresh token active)"
              : "Ephemeral Read-Only OAuth Access Token (not saved to database)"}
          </span>
          <Input
            id="google-readonly-ephemeral-token"
            aria-label="Google read-only OAuth access token"
            type="password"
            autoComplete="new-password"
            value={ephemeralToken}
            onChange={(e) => setEphemeralToken(e.target.value)}
            placeholder="Paste short-lived read-only access token"
            className="h-8 text-xs font-mono"
          />
        </label>

        <label htmlFor="google-readonly-query" className="space-y-1 block">
          <span className="text-[11px] font-mono text-muted-foreground">
            Filename or Notebook Filter
          </span>
          <div className="flex gap-2">
            <Input
              id="google-readonly-query"
              aria-label="Search Google Drive or Colab notebooks"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="e.g. qec, heron, .ipynb, .dna"
              className="h-8 text-xs font-mono"
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy || (!serverConfigured && !ephemeralToken.trim())}
              onClick={() => {
                void runQuery("list")
              }}
            >
              <Search className="h-3.5 w-3.5 mr-1" />
              Drive
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || (!serverConfigured && !ephemeralToken.trim())}
              onClick={() => {
                void runQuery("notebooks")
              }}
            >
              <FileCode2 className="h-3.5 w-3.5 mr-1" />
              Notebooks
            </Button>
          </div>
        </label>
      </div>

      {errorText && <p className="text-xs text-destructive font-mono">{errorText}</p>}

      {files.length > 0 && (
        <div className="rounded-lg border border-border/60 divide-y divide-border/40 max-h-56 overflow-y-auto">
          {files.map((file) => (
            <div
              key={file.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="font-mono truncate">{file.name}</div>
                <div className="text-[11px] text-muted-foreground font-mono">
                  {file.mimeType} {file.modifiedTime ? `· ${file.modifiedTime}` : ""}
                </div>
              </div>
              {file.blockedSecretName ? (
                <Badge variant="outline" className="text-amber-400 border-amber-500/40 font-mono text-[10px]">
                  Blocked (Secret Filename)
                </Badge>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs gap-1"
                  disabled={busy}
                  onClick={() => {
                    void handleImport(file.id)
                  }}
                >
                  <Download className="h-3 w-3" />
                  Import
                </Button>
              )}
            </div>
          ))}
        </div>
      )}

      {imported && (
        <div className="rounded-lg border border-cyan-800/60 bg-slate-950/60 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span className="text-cyan-300">
              {imported.receipt.source_name} · {imported.receipt.detected_format} ({imported.receipt.byte_length} B)
            </span>
            <span className="text-emerald-300">
              receipt sha256: {imported.receipt_sha256.slice(0, 16)}…
            </span>
          </div>
          <div className="text-[10px] font-mono text-muted-foreground flex flex-wrap gap-3">
            <span>content_sha256: {imported.receipt.content_sha256.slice(0, 16)}…</span>
            <span>redactions: {imported.receipt.redactions_applied}</span>
            <span>class: {imported.receipt.execution_class}</span>
            <span>training_eligible: false</span>
          </div>
          <pre className="max-h-48 overflow-auto rounded bg-background/80 p-2 text-[11px] font-mono whitespace-pre-wrap">
            {imported.content.slice(0, 4000)}
          </pre>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 text-xs gap-1"
              onClick={() => {
                void copyContent(imported.extractedCircuitSource ?? imported.content)
              }}
            >
              {copiedFlag ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copiedFlag
                ? "Copied"
                : imported.extractedCircuitSource
                  ? "Copy Extracted Circuit"
                  : "Copy Imported Markdown"}
            </Button>
          </div>
        </div>
      )}
    </GlassCard>
  )
}

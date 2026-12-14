"use client"

import { useState } from "react"
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
  Upload,
  X,
} from "lucide-react"
import { useEscapeKey } from "@/hooks/use-escape-key"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

export interface ZenodoDepositSuccess {
  depositionId: number
  doi: string | null
  status: "draft" | "published"
  environment: "sandbox" | "production"
  url: string
  manifestSha256: string
  uploadedFiles: Array<{ name: string; sha256: string; attempts: number }>
}

export function OsirisZenodoPublishModal({
  open,
  onClose,
  activeFile,
  activeSource,
  defaultOrgId = "",
  defaultProjectId = "",
  receiptSha256,
  onPublished,
}: {
  open: boolean
  onClose: () => void
  activeFile: string
  activeSource: string
  defaultOrgId?: string
  defaultProjectId?: string
  receiptSha256?: string | null
  onPublished?: (result: ZenodoDepositSuccess) => void
}) {
  const [orgId, setOrgId] = useState(defaultOrgId)
  const [projectId, setProjectId] = useState(defaultProjectId)
  const [dispositionId, setDispositionId] = useState("")
  const [environment, setEnvironment] = useState<"sandbox" | "production">("sandbox")
  const [publishImmediately, setPublishImmediately] = useState(false)
  const [title, setTitle] = useState(() => `OSIRIS Quantum Artifact: ${activeFile}`)
  const [description, setDescription] = useState(() =>
    receiptSha256
      ? `Reproducible quantum circuit and RFC 8785 Evidence Receipt (receipt_sha256: ${receiptSha256}) exported from Quantum Agent Lab (OSIRIS).`
      : "Reproducible quantum circuit and SHA-256 provenance manifest exported from Quantum Agent Lab (OSIRIS).",
  )
  const [uploadType, setUploadType] = useState<"software" | "dataset" | "publication">("software")
  const [creatorName, setCreatorName] = useState("")
  const [affiliation, setAffiliation] = useState("")
  const [orcid, setOrcid] = useState("")
  const [keywordsText, setKeywordsText] = useState("quantum-computing, openqasm3, dna-lang, osiris")
  const [license, setLicense] = useState("MIT")
  const [confirmProduction, setConfirmProduction] = useState(false)

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ZenodoDepositSuccess | null>(null)

  useEscapeKey(open && !submitting, onClose)

  if (!open) return null

  const needsTier3Approval = environment === "production" && publishImmediately

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setResult(null)

    const trimmedOrg = (orgId || defaultOrgId).trim()
    const trimmedProject = (projectId || defaultProjectId).trim()
    const trimmedDisp = dispositionId.trim()

    if (!trimmedOrg || !trimmedProject) {
      setError("Organization UUID and Project UUID are required.")
      return
    }
    if (!creatorName.trim()) {
      setError("Primary creator name (e.g. 'Lovelace, Ada') is required.")
      return
    }
    if (environment === "production" && !trimmedDisp) {
      setError("Production Zenodo deposits require a linked VERIFIED disposition UUID.")
      return
    }
    if (needsTier3Approval && !confirmProduction) {
      setError("Check the permanent DOI confirmation box before signing the Tier 3 approval token.")
      return
    }

    setSubmitting(true)
    try {
      let approvalToken: string | undefined

      if (needsTier3Approval) {
        const approvalRes = await fetch("/api/osiris/approvals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            orgId: trimmedOrg,
            zenodoPublish: {
              projectId: trimmedProject,
              ...(trimmedDisp ? { dispositionId: trimmedDisp } : {}),
              environment,
              publishImmediately,
              title: title.trim(),
            },
          }),
        })
        const approvalBody = (await approvalRes.json().catch(() => null)) as {
          approvalToken?: string
          error?: string
        } | null
        if (!approvalRes.ok || !approvalBody?.approvalToken) {
          setError(approvalBody?.error ?? `Tier 3 approval signing failed (${approvalRes.status})`)
          return
        }
        approvalToken = approvalBody.approvalToken
      }

      const keywords = keywordsText
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean)

      const depositRes = await fetch("/api/osiris/zenodo/deposit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          orgId: trimmedOrg,
          projectId: trimmedProject,
          ...(trimmedDisp ? { dispositionId: trimmedDisp } : {}),
          environment,
          publishImmediately,
          ...(approvalToken ? { approvalToken } : {}),
          sourceOverride: activeSource,
          metadata: {
            title: title.trim(),
            description: description.trim(),
            uploadType,
            creators: [
              {
                name: creatorName.trim(),
                ...(affiliation.trim() ? { affiliation: affiliation.trim() } : {}),
                ...(orcid.trim() ? { orcid: orcid.trim() } : {}),
              },
            ],
            keywords: keywords.length > 0 ? keywords : ["quantum-computing", "osiris"],
            license: license.trim() || "MIT",
          },
        }),
      })

      const depositBody = (await depositRes.json().catch(() => null)) as
        | (ZenodoDepositSuccess & { error?: string; draftUrl?: string })
        | null

      if (!depositRes.ok || !depositBody || typeof depositBody.depositionId !== "number") {
        const draftHint = depositBody?.draftUrl ? ` (Draft saved at ${depositBody.draftUrl})` : ""
        setError((depositBody?.error ?? `Zenodo deposit failed (${depositRes.status})`) + draftHint)
        return
      }

      setResult(depositBody)
      onPublished?.(depositBody)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error submitting Zenodo deposition")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Publish to Zenodo DOI"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-border bg-card p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <BookOpen className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-base font-semibold">Publish Artifact to Zenodo (DOI Pipeline)</h2>
              <p className="text-xs text-muted-foreground">
                Bundles <span className="font-mono">{activeFile}</span> + sealed{" "}
                <span className="font-mono">osiris-provenance.json</span> SHA-256 manifest
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Zenodo publish modal"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          {/* Environment selector */}
          {receiptSha256 && (
            <div
              data-testid="zenodo-bound-receipt-banner"
              className="rounded-md border border-cyan-500/35 bg-cyan-950/25 px-2.5 py-1.5 font-mono text-[11px] text-cyan-200"
            >
              Bound RFC 8785 Evidence Receipt SHA-256: <code className="break-all">{receiptSha256}</code>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setEnvironment("sandbox")
                setConfirmProduction(false)
              }}
              className={`rounded-md border p-2.5 text-left transition ${
                environment === "sandbox"
                  ? "border-cyan-500 bg-cyan-950/30 text-foreground"
                  : "border-border bg-muted/20 text-muted-foreground"
              }`}
            >
              <div className="font-semibold">Zenodo Sandbox (Recommended)</div>
              <div className="mt-0.5 font-mono text-[10px]">sandbox.zenodo.org · safe testing</div>
            </button>
            <button
              type="button"
              onClick={() => setEnvironment("production")}
              className={`rounded-md border p-2.5 text-left transition ${
                environment === "production"
                  ? "border-amber-500 bg-amber-950/30 text-foreground"
                  : "border-border bg-muted/20 text-muted-foreground"
              }`}
            >
              <div className="font-semibold">Zenodo Production (Tier 3)</div>
              <div className="mt-0.5 font-mono text-[10px]">zenodo.org · permanent citable DOI</div>
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div>
              <label className="text-muted-foreground">Organization UUID</label>
              <Input
                value={orgId}
                onChange={(e) => setOrgId(e.target.value)}
                placeholder="org UUID"
                className="mt-1 h-8 font-mono text-xs"
              />
            </div>
            <div>
              <label className="text-muted-foreground">Project UUID</label>
              <Input
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                placeholder={defaultProjectId || "project UUID"}
                className="mt-1 h-8 font-mono text-xs"
              />
            </div>
            <div>
              <label className="text-muted-foreground">
                Verified Disposition UUID {environment === "production" ? "(required)" : "(optional)"}
              </label>
              <Input
                value={dispositionId}
                onChange={(e) => setDispositionId(e.target.value)}
                placeholder="verified_dispositions UUID"
                className="mt-1 h-8 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="text-muted-foreground">Title</label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mt-1 h-8 text-xs"
              />
            </div>
            <div>
              <label className="text-muted-foreground">Upload Type</label>
              <select
                value={uploadType}
                onChange={(e) => setUploadType(e.target.value as "software" | "dataset" | "publication")}
                className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
              >
                <option value="software">software</option>
                <option value="dataset">dataset</option>
                <option value="publication">publication</option>
              </select>
            </div>
          </div>

          <div>
            <label className="text-muted-foreground">Abstract / Description</label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="mt-1 text-xs"
            />
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div>
              <label className="text-muted-foreground">Creator Name</label>
              <Input
                value={creatorName}
                onChange={(e) => setCreatorName(e.target.value)}
                placeholder="Family, Given"
                className="mt-1 h-8 text-xs"
              />
            </div>
            <div>
              <label className="text-muted-foreground">Affiliation (optional)</label>
              <Input
                value={affiliation}
                onChange={(e) => setAffiliation(e.target.value)}
                placeholder="Agile Defense Systems"
                className="mt-1 h-8 text-xs"
              />
            </div>
            <div>
              <label className="text-muted-foreground">ORCID (optional)</label>
              <Input
                value={orcid}
                onChange={(e) => setOrcid(e.target.value)}
                placeholder="0000-0000-0000-0000"
                className="mt-1 h-8 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="text-muted-foreground">Keywords (comma-separated)</label>
              <Input
                value={keywordsText}
                onChange={(e) => setKeywordsText(e.target.value)}
                className="mt-1 h-8 text-xs"
              />
            </div>
            <div>
              <label className="text-muted-foreground">License</label>
              <Input
                value={license}
                onChange={(e) => setLicense(e.target.value)}
                className="mt-1 h-8 text-xs"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 pt-1">
            <input
              type="checkbox"
              checked={publishImmediately}
              onChange={(e) => setPublishImmediately(e.target.checked)}
            />
            <span>Publish immediately and mint DOI (unchecked = save editable draft with prereserved DOI)</span>
          </label>

          {needsTier3Approval && (
            <div className="space-y-2 rounded-md border border-amber-600/60 bg-amber-950/30 p-3 text-amber-200">
              <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Tier 3 Production Publication Gate</span>
              </div>
              <p className="text-[11px]">
                Minting a DOI on <span className="font-mono">zenodo.org</span> is permanent and publicly archived. Submitting will request a single-use HMAC-SHA256 approval token bound to this project, disposition, and title.
              </p>
              <label className="flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  checked={confirmProduction}
                  onChange={(e) => setConfirmProduction(e.target.checked)}
                />
                <span>I confirm this artifact is verified and authorize permanent DOI publication.</span>
              </label>
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-md border border-red-800/70 bg-red-950/30 p-2.5 text-red-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div role="status" className="space-y-1.5 rounded-md border border-emerald-700/60 bg-emerald-950/30 p-3 text-emerald-200">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                <span>
                  Zenodo {result.environment} {result.status} (#{result.depositionId})
                </span>
              </div>
              {result.doi && <div className="font-mono text-[11px]">DOI: {result.doi}</div>}
              <div className="font-mono text-[11px]">
                Manifest SHA-256: {result.manifestSha256.slice(0, 24)}…
              </div>
              <div className="font-mono text-[10px] text-emerald-300/80">
                Files: {result.uploadedFiles.map((f) => `${f.name} (${f.attempts}x)`).join(", ")}
              </div>
              <a
                href={result.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-cyan-300 underline"
              >
                Open Zenodo Record <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Close
            </Button>
            <Button type="submit" size="sm" disabled={submitting} className="gap-1.5">
              <Upload className="h-3.5 w-3.5" />
              {submitting
                ? "Uploading with retry..."
                : needsTier3Approval
                  ? "Sign Tier 3 Token & Publish DOI"
                  : publishImmediately
                    ? "Publish to Sandbox"
                    : "Create Zenodo Draft"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}

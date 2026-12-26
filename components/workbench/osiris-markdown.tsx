"use client"

import { useEffect, useMemo, useState } from "react"
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  Columns2,
  Copy,
  Cpu,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from "lucide-react"
import { HARDWARE_TARGET_BACKENDS } from "@/lib/workbench/preflight-readiness"
import { parseMarkdownBlocks, type InlineSpan, type MarkdownBlock } from "@/lib/osiris/markdown-blocks"
import {
  isVerifiableFenceLanguage,
  proposalApplyIsSafe,
  type CodeProposalVerification,
} from "@/lib/osiris/code-proposal-verify"
import { buildSideBySideRows, summarizeDiffStats } from "@/lib/osiris/diff-hunks"
import { lineDiff } from "@/lib/osiris/editor-model"
import {
  classifyCitationUrlProvenance,
  provenanceBadgeLabel,
  type ResearchProvenance,
  type VerifiedCitationContext,
} from "@/lib/osiris/research-radar"
import { runSimulationJob } from "@/lib/quantum/sim-client"

function flattenSpansText(spans: InlineSpan[]): string {
  return spans
    .map((sp) => {
      switch (sp.kind) {
        case "text":
        case "code":
          return sp.text
        case "bold":
        case "italic":
          return flattenSpansText(sp.children)
        case "link":
          return sp.label
      }
    })
    .join("")
    .trim()
}

function provenancePillClass(p: ResearchProvenance): string {
  switch (p) {
    case "VERIFIED_ZENODO_API":
      return "border-cyan-500/40 bg-cyan-950/60 text-cyan-200"
    case "VERIFIED_GITHUB_API":
      return "border-emerald-500/40 bg-emerald-950/60 text-emerald-200"
    case "LOCAL_LEDGER":
      return "border-violet-500/40 bg-violet-950/60 text-violet-200"
    case "UNVERIFIED_MODEL_CITATION":
      return "border-amber-500/45 bg-amber-950/60 text-amber-200"
  }
}

function renderInlineSpans(
  spans: InlineSpan[],
  keyPrefix: string,
  opts?: {
    enableCitationBadges?: boolean
    verifiedCitations?: VerifiedCitationContext | null
  },
) {
  return spans.map((sp, idx) => {
    const key = `${keyPrefix}-${idx}`
    switch (sp.kind) {
      case "text":
        return <span key={key}>{sp.text}</span>
      case "code":
        return (
          <code
            key={key}
            className="rounded border border-cyan-500/25 bg-[#0a1220] px-1 py-0.5 font-mono text-xs text-cyan-200"
          >
            {sp.text}
          </code>
        )
      case "bold":
        return (
          <strong key={key} className="font-semibold text-slate-100">
            {renderInlineSpans(sp.children, key, opts)}
          </strong>
        )
      case "italic":
        return (
          <em key={key} className="italic text-slate-200">
            {renderInlineSpans(sp.children, key, opts)}
          </em>
        )
      case "link": {
        const external = sp.href.startsWith("http://") || sp.href.startsWith("https://")
        const provenance = opts?.enableCitationBadges
          ? classifyCitationUrlProvenance(sp.href, opts.verifiedCitations)
          : null
        return (
          <span key={key} className="inline-flex flex-wrap items-center gap-1">
            <a
              href={sp.href}
              target={external ? "_blank" : undefined}
              rel={external ? "noreferrer noopener" : undefined}
              className="break-all text-cyan-300 underline decoration-cyan-500/50 underline-offset-2 hover:text-cyan-200"
            >
              {sp.label}
            </a>
            {provenance && (
              <span
                data-testid="citation-provenance-badge"
                data-provenance={provenance}
                className={`inline-flex items-center rounded border px-1 py-0.5 font-mono text-xs font-semibold uppercase tracking-wide ${provenancePillClass(provenance)}`}
              >
                {provenanceBadgeLabel(provenance)}
              </span>
            )}
          </span>
        )
      }
    }
  })
}

function formatSignedDelta(delta: number | null): string {
  if (delta === null) return "0"
  return delta > 0 ? `+${delta}` : String(delta)
}

function CodeBlockCard({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="max-w-full min-w-0 overflow-hidden rounded-md border border-border bg-well">
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[#182234] bg-[#0c121e] px-2.5 py-1 font-mono text-xs text-slate-400">
        <span className="uppercase tracking-wider text-cyan-300">{language}</span>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${language} code block`}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-cyan-200"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="max-h-56 overflow-auto p-2.5 font-mono text-xs leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  )
}

export interface VerifiedCodeProposalCardProps {
  language: string
  code: string
  baseSource: string
  activeFile?: string
  onApplyProposal?: (code: string, verification: CodeProposalVerification) => void
  onOpenThreeWayDiff?: (code: string, verification: CodeProposalVerification) => void
}

export function VerifiedCodeProposalCard({
  language,
  code,
  baseSource,
  activeFile,
  onApplyProposal,
  onOpenThreeWayDiff,
}: VerifiedCodeProposalCardProps) {
  const [copied, setCopied] = useState(false)
  const [checked, setChecked] = useState<{
    code: string
    baseSource: string
    language: string
    result: CodeProposalVerification
  } | null>(null)
  // A changed editor buffer immediately invalidates the previous Apply decision,
  // including the render before the next worker request starts.
  const verification = checked?.code === code && checked.baseSource === baseSource && checked.language === language
    ? checked.result
    : null
  const [inlineDiffOpen, setInlineDiffOpen] = useState(false)
  const [appliedSnapshot, setAppliedSnapshot] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const setVerification = (result: CodeProposalVerification) => setChecked({ code, baseSource, language, result })
    void runSimulationJob({
      kind: "verify_proposal",
      source: code,
      baseSource,
    })
      .then((run) => {
        if (!cancelled) {
          setVerification(run.result)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setVerification({
            kind: "PARSE_ERROR",
            parseOk: false,
            language: language.toLowerCase().includes("dna") ? "dna-lang" : "openqasm",
            proposalSha256: "",
            baseSha256: "",
            method: "worker_error",
            maxDeviation: null,
            reason: err instanceof Error ? err.message : "Worker verification failed.",
            diagnostics: [],
            before: null,
            after: null,
            depthDelta: null,
            twoQubitDelta: null,
            decomposedNative2QDelta: null,
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [code, baseSource, language])

  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const diffStats = useMemo(
    () => (inlineDiffOpen ? summarizeDiffStats(lineDiff(baseSource, code)) : null),
    [inlineDiffOpen, baseSource, code],
  )
  const splitRows = useMemo(
    () => (inlineDiffOpen ? buildSideBySideRows(baseSource, code) : []),
    [inlineDiffOpen, baseSource, code],
  )

  const isVerifying = verification === null
  const isParseError = verification?.kind === "PARSE_ERROR"
  const isIdentical = verification?.kind === "IDENTICAL"
  const isSafeEquiv = verification ? proposalApplyIsSafe(verification.kind) : false
  const actionsDisabled = isVerifying || isParseError

  const bannerStyle = isVerifying
    ? "border-[#1d2a40] bg-[#0b1220] text-slate-300"
    : isParseError
      ? "border-rose-500/40 bg-rose-950/55 text-rose-200"
      : isSafeEquiv
        ? "border-emerald-500/40 bg-emerald-950/50 text-emerald-200"
        : "border-amber-500/40 bg-amber-950/50 text-amber-200"

  const targetLabel = activeFile ? ` to ${activeFile}` : ""

  const renderVerdictTitle = () => {
    if (!verification) return "⟳ VERIFYING IN Quantum Agent Lab WORKER…"
    switch (verification.kind) {
      case "PARSE_ERROR":
        return "✕ COMPILER GATE REJECTED · PARSE_ERROR"
      case "IDENTICAL":
        return "✓ PARSE OK · IDENTICAL TO ACTIVE BUFFER"
      case "UNITARY_EQUIVALENT":
        return `✓ PARSE OK · UNITARY_EQUIVALENT (max |ΔU| = ${verification.maxDeviation?.toExponential(2) ?? "0.00e+0"})`
      case "CPTP_CHANNEL_EQUIVALENT":
        return `✓ PARSE OK · CPTP_CHANNEL_EQUIVALENT (max |ΔJ| = ${verification.maxDeviation?.toExponential(2) ?? "0.00e+0"})`
      case "STATE_SPECIFIC_AGREEMENT":
        return `✓ PARSE OK · STATE_SPECIFIC_AGREEMENT (max |Δψ| = ${verification.maxDeviation?.toExponential(2) ?? "0.00e+0"})`
      case "BASE_PARSE_ERROR":
        return "⚠ PARSE OK · REPAIRS BROKEN EDITOR BUFFER"
      case "NON_EQUIVALENT":
        return "⚠ PARSE OK · NON_EQUIVALENT (Channel / Circuit Change)"
      case "UNVERIFIED":
        return "⚠ PARSE OK · UNVERIFIED (>12Q / Tier-2 Construct)"
    }
  }

  const renderMetricsSummary = () => {
    if (!verification) return null
    if (verification.before && verification.after) {
      const { before, after, depthDelta, twoQubitDelta, decomposedNative2QDelta } = verification
      const showDecomposed =
        before.threeQubitGates > 0 || after.threeQubitGates > 0
      return (
        <span className="font-mono text-xs opacity-95">
          Depth {before.depth} → {after.depth} ({formatSignedDelta(depthDelta)}) ·{" "}
          {showDecomposed
            ? `Decomposed 2Q ${before.decomposedNative2Q} → ${after.decomposedNative2Q} (${formatSignedDelta(decomposedNative2QDelta)})`
            : `2Q ${before.twoQubitGates} → ${after.twoQubitGates} (${formatSignedDelta(twoQubitDelta)})`}
        </span>
      )
    }
    if (verification.after && verification.parseOk) {
      return (
        <span className="font-mono text-xs opacity-95">
          {verification.after.numQubits}Q · Depth {verification.after.depth} · 2Q{" "}
          {verification.after.twoQubitGates}
        </span>
      )
    }
    return null
  }

  return (
    <div
      data-testid="verified-code-proposal-card"
      data-verdict={verification?.kind ?? "VERIFYING"}
      className="max-w-full min-w-0 overflow-hidden rounded-md border border-border bg-well"
    >
      {/* Top Language & Copy Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[#182234] bg-[#0c121e] px-2.5 py-1 font-mono text-xs text-slate-400">
        <span className="inline-flex flex-wrap items-center gap-1.5 uppercase tracking-wider text-cyan-300">
          <span>{language}</span>
          {verification?.proposalSha256 ? (
            <span className="normal-case text-slate-500">
              sha256:{verification.proposalSha256.slice(0, 8)}
            </span>
          ) : null}
        </span>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${language} code block`}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-cyan-200"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>

      {/* Deterministic Tier-1 Verification Banner */}
      <div
        role="status"
        aria-live="polite"
        data-testid="verified-code-proposal-banner"
        className={`flex flex-col gap-1.5 border-b px-2.5 py-2 text-xs ${bannerStyle}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold">
            {isParseError ? (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
            ) : isSafeEquiv ? (
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            ) : !isVerifying ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
            ) : null}
            <span>{renderVerdictTitle()}</span>
          </span>
          {renderMetricsSummary()}
        </div>

        {isParseError && verification && (
          <div className="space-y-0.5 font-mono text-xs text-destructive">
            {verification.diagnostics.length > 0 ? (
              verification.diagnostics.map((d, dIdx) => (
                <div key={dIdx}>
                  Line {d.line}: {d.message}
                </div>
              ))
            ) : (
              <div>{verification.reason}</div>
            )}
          </div>
        )}

        {!isParseError && verification && !isSafeEquiv && (
          <p className="text-xs opacity-90">{verification.reason}</p>
        )}

        {/* Deterministic Gate Actions */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {onOpenThreeWayDiff && (
            <button
              type="button"
              data-testid="proposal-diff-3way-btn"
              disabled={actionsDisabled}
              onClick={() => {
                if (verification) onOpenThreeWayDiff(code, verification)
              }}
              className="inline-flex items-center gap-1 rounded border border-slate-600/80 bg-slate-900/90 px-2 py-0.5 text-xs font-medium text-slate-100 transition hover:border-cyan-400/70 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
              Diff in 3-Way Lens
            </button>
          )}

          <button
            type="button"
            data-testid="proposal-inline-diff-btn"
            disabled={actionsDisabled}
            onClick={() => setInlineDiffOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded border border-slate-600/80 bg-slate-900/80 px-2 py-0.5 text-xs font-medium text-slate-200 transition hover:border-cyan-400/70 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Columns2 className="h-3 w-3" aria-hidden="true" />
            {inlineDiffOpen
              ? "Hide Inline Diff"
              : onOpenThreeWayDiff
                ? "Inline Diff"
                : "Diff vs. Buffer"}
          </button>

          {onApplyProposal && (
            <>
              <button
                type="button"
                data-testid="proposal-apply-btn"
                disabled={actionsDisabled || isIdentical}
                onClick={() => {
                  if (!verification || verification.kind === "PARSE_ERROR") return
                  setAppliedSnapshot(baseSource)
                  onApplyProposal(code, verification)
                }}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  isSafeEquiv
                    ? "bg-secondary text-secondary-foreground hover:brightness-110"
                    : "border border-accent bg-card text-accent hover:bg-muted"
                }`}
              >
                <Check className="h-3 w-3" aria-hidden="true" />
                {isIdentical
                  ? "Matches Active Buffer"
                  : isSafeEquiv
                    ? `Apply Verified Patch${targetLabel}`
                    : `Apply Channel Change${targetLabel}`}
              </button>

              {appliedSnapshot !== null && appliedSnapshot !== baseSource && (
                <button
                  type="button"
                  data-testid="proposal-undo-btn"
                  disabled={baseSource !== code}
                  onClick={() => {
                    if (!verification) return
                    const prev = appliedSnapshot
                    setAppliedSnapshot(null)
                    onApplyProposal(prev, verification)
                  }}
                  className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-xs text-amber-200 hover:bg-amber-500/20"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  Undo
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Optional Side-by-Side Inline Diff */}
      {inlineDiffOpen && diffStats && (
        <div
          data-testid="proposal-inline-diff-panel"
          className="max-h-48 overflow-auto border-b border-[#182234] bg-[#06090f] font-mono text-xs"
        >
          <div className="grid grid-cols-2 border-b border-[#182234] bg-[#0c121e] px-2 py-1 text-xs uppercase tracking-wider text-slate-400">
            <span>Current Buffer (-{diffStats.removedCount})</span>
            <span>Proposed Circuit (+{diffStats.addedCount})</span>
          </div>
          {splitRows.slice(0, 32).map((row, ri) => (
            <div key={ri} className="grid grid-cols-2 divide-x divide-[#182234]">
              <div
                className={`min-w-0 whitespace-pre-wrap px-1.5 py-0.5 ${
                  row.left?.kind === "remove" ? "bg-red-950/55 text-red-300" : "text-slate-500"
                }`}
              >
                {row.left
                  ? `${String(row.left.lineNo).padStart(2, " ")} ${row.left.kind === "remove" ? "-" : " "} ${row.left.text}`
                  : ""}
              </div>
              <div
                className={`min-w-0 whitespace-pre-wrap px-1.5 py-0.5 ${
                  row.right?.kind === "add" ? "bg-emerald-950/55 text-emerald-300" : "text-slate-400"
                }`}
              >
                {row.right
                  ? `${String(row.right.lineNo).padStart(2, " ")} ${row.right.kind === "add" ? "+" : " "} ${row.right.text}`
                  : ""}
              </div>
            </div>
          ))}
        </div>
      )}

      <pre className="max-h-56 overflow-auto p-2.5 font-mono text-xs leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function isWideBackendComparisonTable(headers: InlineSpan[][], rows: InlineSpan[][][]): boolean {
  if (headers.length < 5 || rows.length === 0) return false
  const firstCol = flattenSpansText(headers[0])
  if (!/backend\s*profile|backend|hardware\s*target/i.test(firstCol)) return false
  const restCols = headers.slice(1).map(flattenSpansText).join(" | ")
  return /2q|swap|shuttle|fidelity|survival|c_hw|cost/i.test(restCols)
}

function BackendComparisonCards({
  headers,
  rows,
  keyPrefix,
  onStageBackend,
}: {
  headers: InlineSpan[][]
  rows: InlineSpan[][][]
  keyPrefix: string
  onStageBackend?: (backendTitle: string) => void
}) {
  return (
    <div className="space-y-2" data-testid="backend-comparison-cards">
      {rows.map((row, rIdx) => {
        const titleSpans = row[0] ?? []
        const titleText = flattenSpansText(titleSpans) || `Backend ${rIdx + 1}`
        const isQccd = /qccd|trapped[- ]?ion|all-to-all/i.test(titleText)
        // Untrusted comparison rows can describe independent research or a model.
        const available = HARDWARE_TARGET_BACKENDS.some(({ id, label }) => titleText === id || titleText === label)
        return (
          <div
            key={`${keyPrefix}-bcard-${rIdx}`}
            data-testid="backend-comparison-card"
            className={`rounded-md border p-2.5 ${
              isQccd
                ? "border-emerald-500/35 bg-emerald-950/15"
                : "border-cyan-500/35 bg-cyan-950/15"
            }`}
          >
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                <Cpu
                  className={`h-3.5 w-3.5 shrink-0 ${isQccd ? "text-emerald-400" : "text-cyan-400"}`}
                  aria-hidden="true"
                />
                <span>{renderInlineSpans(titleSpans, `${keyPrefix}-btitle-${rIdx}`)}</span>
              </div>
              {available && onStageBackend && (
                <button
                  type="button"
                  onClick={() => onStageBackend(titleText)}
                  className="rounded border border-cyan-500/40 bg-cyan-950/50 px-2 py-0.5 font-mono text-xs text-cyan-200 hover:bg-cyan-900/60"
                >
                  Open CLI options
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5 font-mono text-xs">
              {headers.slice(1).map((hdrSpans, mIdx) => {
                const cellSpans = row[mIdx + 1] ?? []
                return (
                  <div
                    key={`${keyPrefix}-bmetric-${rIdx}-${mIdx}`}
                    className="flex flex-col justify-between rounded border border-[#1d2a40] bg-[#070b13]/90 px-2 py-1"
                  >
                    <span className="text-xs text-slate-400">
                      {renderInlineSpans(hdrSpans, `${keyPrefix}-bhdr-${rIdx}-${mIdx}`)}
                    </span>
                    <span className="font-semibold text-slate-100">
                      {renderInlineSpans(cellSpans, `${keyPrefix}-bval-${rIdx}-${mIdx}`)}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function OsirisMarkdown({
  content,
  className = "",
  baseSource,
  activeFile,
  onApplyProposal,
  onOpenThreeWayDiff,
  onStageBackend,
  enableCitationBadges = false,
  verifiedCitations = null,
}: {
  content: string
  className?: string
  baseSource?: string
  activeFile?: string
  onApplyProposal?: (code: string, verification: CodeProposalVerification) => void
  onOpenThreeWayDiff?: (code: string, verification: CodeProposalVerification) => void
  onStageBackend?: (backendTitle: string) => void
  enableCitationBadges?: boolean
  verifiedCitations?: VerifiedCitationContext | null
}) {
  const blocks: MarkdownBlock[] = useMemo(() => parseMarkdownBlocks(content), [content])
  const inlineOpts = useMemo(
    () => ({ enableCitationBadges, verifiedCitations }),
    [enableCitationBadges, verifiedCitations],
  )

  return (
    <div
      className={`min-w-0 max-w-full space-y-2 text-xs leading-relaxed text-slate-200 ${className}`}
      data-testid="osiris-markdown"
    >
      {blocks.map((block, bIdx) => {
        const key = `md-${bIdx}`
        switch (block.kind) {
          case "heading": {
            const cls =
              block.level === 1
                ? "text-sm font-bold text-slate-100 pt-1"
                : block.level === 2
                  ? "text-xs font-bold uppercase tracking-wide text-cyan-200 pt-1"
                  : "text-xs font-semibold text-cyan-300 pt-0.5"
            return (
              <div key={key} role="heading" aria-level={block.level} className={cls}>
                {renderInlineSpans(block.spans, key, inlineOpts)}
              </div>
            )
          }
          case "paragraph":
            return (
              <p key={key} className="break-words leading-relaxed text-slate-200">
                {renderInlineSpans(block.spans, key, inlineOpts)}
              </p>
            )
          case "code":
            if (baseSource !== undefined && isVerifiableFenceLanguage(block.language)) {
              return (
                <VerifiedCodeProposalCard
                  key={key}
                  language={block.language}
                  code={block.code}
                  baseSource={baseSource}
                  activeFile={activeFile}
                  onApplyProposal={onApplyProposal}
                  onOpenThreeWayDiff={onOpenThreeWayDiff}
                />
              )
            }
            return <CodeBlockCard key={key} language={block.language} code={block.code} />
          case "blockquote":
            return (
              <blockquote
                key={key}
                className="border-l-2 border-cyan-400/60 bg-cyan-950/20 px-2.5 py-1.5 text-xs text-cyan-100"
              >
                {renderInlineSpans(block.spans, key, inlineOpts)}
              </blockquote>
            )
          case "list":
            return block.ordered ? (
              <ol key={key} className="list-decimal space-y-1 pl-4 text-slate-200">
                {block.items.map((item, iIdx) => (
                  <li key={`${key}-li-${iIdx}`} className="break-words">
                    {renderInlineSpans(item, `${key}-li-${iIdx}`, inlineOpts)}
                  </li>
                ))}
              </ol>
            ) : (
              <ul key={key} className="list-disc space-y-1 pl-4 text-slate-200">
                {block.items.map((item, iIdx) => (
                  <li key={`${key}-li-${iIdx}`} className="break-words">
                    {renderInlineSpans(item, `${key}-li-${iIdx}`, inlineOpts)}
                  </li>
                ))}
              </ul>
            )
          case "table":
            if (isWideBackendComparisonTable(block.headers, block.rows)) {
              return (
                <BackendComparisonCards
                  key={key}
                  headers={block.headers}
                  rows={block.rows}
                  keyPrefix={key}
                  onStageBackend={onStageBackend}
                />
              )
            }
            return (
              <div
                key={key}
                data-testid="osiris-markdown-table-wrap"
                className="max-w-full min-w-0 overflow-x-auto rounded border border-[#1d2a40]"
              >
                <table className="w-full table-fixed border-collapse text-left font-mono text-xs">
                  <thead>
                    <tr className="border-b border-[#1d2a40] bg-[#0d1422] text-slate-300">
                      {block.headers.map((hdr, hIdx) => (
                        <th key={`${key}-th-${hIdx}`} className="px-2 py-1.5 font-semibold">
                          {renderInlineSpans(hdr, `${key}-th-${hIdx}`, inlineOpts)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2436]/70">
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`}>
                        {row.map((cell, cIdx) => (
                          <td key={`${key}-td-${rIdx}-${cIdx}`} className="px-2 py-1 text-slate-200">
                            {renderInlineSpans(cell, `${key}-td-${rIdx}-${cIdx}`, inlineOpts)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          case "hr":
            return <hr key={key} className="border-[#1d2a40]" />
        }
      })}
    </div>
  )
}

/**
 * Governed GitHub Repo Sync & Equivalence-Verification PR Exporter (Section 10.3 / 13).
 *
 * Exports paired `<stem>.baseline.qasm` + `<stem>.compiled.qasm` + `<stem>.receipt.json`
 * (RFC 8785 EvidenceReceiptBundleV2) onto a dedicated branch via GitHub Git Data API so CI
 * (`scripts/ci/verify_osiris_pr.py`) can independently verify unitary / CPTP / local-window
 * equivalence before merge.
 *
 * Pure erasable TypeScript with relative `.ts` imports so `node --test` and API routes load it directly.
 */
import { z } from "zod"
import { compileSource, sha256Hex } from "../quantum/engine.ts"
import {
  verifyEvidenceReceiptBundle,
  type EvidenceReceiptBundleV2,
} from "../quantum/evidence-receipt.ts"
import { jcsCanonicalize, jcsSha256Hex } from "./jcs.ts"

export const GITHUB_PR_EXPORT_COMMAND = "github-pr-export"
const GITHUB_UA = "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)"

export const GitHubRepoSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/, "Repository must be in owner/name format")

export const GitHubBranchSchema = z
  .string()
  .regex(/^[a-zA-Z0-9/_.-]{2,120}$/, "Invalid git branch name")
  .refine((b) => !b.includes("..") && !b.startsWith("/") && !b.endsWith("/"), "Invalid branch path")

export const SafeArtifactStemSchema = z
  .string()
  .regex(/^[a-zA-Z0-9/_-]{2,120}$/, "Invalid artifact base path")
  .refine(
    (p) => !p.includes("..") && !p.startsWith("/") && !p.endsWith("/") && !p.includes("//"),
    "Artifact base path must be a normalized relative stem without '..'",
  )

export const GitHubPrExportRequestSchema = z.object({
  orgId: z.string().uuid(),
  repo: GitHubRepoSchema,
  baseBranch: GitHubBranchSchema.default("main"),
  headBranch: GitHubBranchSchema,
  artifactBasePath: SafeArtifactStemSchema,
  baselineQasm: z.string().min(12).max(131_072),
  compiledQasm: z.string().min(12).max(131_072),
  receiptBundle: z.record(z.unknown()),
  title: z.string().min(4).max(200),
  summary: z.string().min(4).max(4000),
  approvalToken: z.string().min(16).max(2048).optional(),
})

export function githubPrExportApprovalArgsHash(input: {
  repo: string
  baseBranch: string
  headBranch: string
  artifactBasePath: string
  receiptSha256: string
}): string {
  return jcsSha256Hex({
    artifactBasePath: input.artifactBasePath,
    baseBranch: input.baseBranch,
    headBranch: input.headBranch,
    receiptSha256: input.receiptSha256,
    repo: input.repo,
  })
}

export function buildEvidencePrBody(input: {
  summary: string
  filesChanged: string[]
  artifactSha256?: string | null
  baselineQasmSha256?: string | null
  compiledQasmSha256?: string | null
  verificationStatus?: string
  hardware?: boolean
}): string {
  const lines = [
    "## Summary",
    input.summary.trim(),
    "",
    "## Files Included",
    ...input.filesChanged.map((f) => `- \`${f}\``),
    "",
    "## OSIRIS Governance & Provenance",
    `- **Evidence Class:** ${input.hardware ? "HARDWARE_SUBMITTED" : "SIMULATED"} (\`hardware=${Boolean(input.hardware)}\`)`,
    `- **Verification Status:** \`${input.verificationStatus ?? "PREVIEW_COMPLETE"}\``,
    ...(input.baselineQasmSha256 ? [`- **Baseline OpenQASM 3.0 SHA-256:** \`${input.baselineQasmSha256}\``] : []),
    ...(input.compiledQasmSha256 ? [`- **Compiled OpenQASM 3.0 SHA-256:** \`${input.compiledQasmSha256}\``] : []),
    ...(input.artifactSha256 ? [`- **Artifact SHA-256:** \`${input.artifactSha256}\``] : []),
  ]
  return lines.join("\n")
}

export async function listRepoBranches(
  repo: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; branches: string[] } | { ok: false; error: string }> {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/branches?per_page=20`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": GITHUB_UA,
    },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) return { ok: false, error: `GitHub API returned HTTP ${res.status}` }
  const rows = (await res.json().catch(() => [])) as Array<{ name?: string }>
  return {
    ok: true,
    branches: rows.map((r) => r.name).filter((n): n is string => typeof n === "string"),
  }
}

export interface ExportVerifiedPrInput {
  repo: string
  baseBranch: string
  headBranch: string
  artifactBasePath: string
  baselineQasm: string
  compiledQasm: string
  receiptBundle: unknown
  title: string
  summary: string
  token: string
  fetchImpl?: typeof fetch
}

export interface ExportVerifiedPrResult {
  ok: boolean
  error?: string
  errorCode?: string
  prNumber?: number
  prUrl?: string
  commitSha?: string
  filesExported?: string[]
  baselineQasmSha256?: string
  compiledQasmSha256?: string
  receiptSha256?: string
}

/**
 * Validates paired `baselineQasm` + `compiledQasm` + `receiptBundle` before committing them
 * atomically to `<headBranch>` and opening a Verified Pull Request against `<baseBranch>`.
 */
export async function exportVerifiedCircuitPullRequest(
  input: ExportVerifiedPrInput,
): Promise<ExportVerifiedPrResult> {
  const fetchImpl = input.fetchImpl ?? fetch

  // 1. Independently validate RFC 8785 EvidenceReceiptBundleV2 & QASM bindings before any network call
  const bundleCheck = verifyEvidenceReceiptBundle(input.receiptBundle as string | Record<string, unknown>)
  if (!bundleCheck.ok || bundleCheck.dimensions.payload_integrity !== "INTEGRITY_VERIFIED") {
    return {
      ok: false,
      errorCode: "RECEIPT_INTEGRITY_FAILED",
      error: `Refusing PR export: receipt verification failed (${bundleCheck.errors.join("; ") || "digest mismatch"}).`,
    }
  }

  const typedBundle = input.receiptBundle as EvidenceReceiptBundleV2
  const compiledSha = sha256Hex(input.compiledQasm)
  if (compiledSha !== typedBundle.receipt.qasm_sha256) {
    return {
      ok: false,
      errorCode: "COMPILED_QASM_SHA256_MISMATCH",
      error: `compiledQasm SHA-256 (${compiledSha.slice(0, 16)}…) does not match receipt.qasm_sha256 (${typedBundle.receipt.qasm_sha256.slice(0, 16)}…).`,
    }
  }

  const baselineParsed = compileSource(input.baselineQasm)
  const compiledParsed = compileSource(input.compiledQasm)
  if (!baselineParsed.ok || !compiledParsed.ok) {
    return {
      ok: false,
      errorCode: "INVALID_OPENQASM3",
      error: !baselineParsed.ok
        ? `baselineQasm failed OpenQASM 3.0 validation: ${baselineParsed.diagnostics.map((d) => d.message).join("; ")}`
        : `compiledQasm failed OpenQASM 3.0 validation: ${compiledParsed.diagnostics.map((d) => d.message).join("; ")}`,
    }
  }

  const baselineSha = sha256Hex(input.baselineQasm)
  const receiptSha = typedBundle.receipt.receipt_sha256
  const stem = input.artifactBasePath
  const baselinePath = `${stem}.baseline.qasm`
  const compiledPath = `${stem}.compiled.qasm`
  const receiptPath = `${stem}.receipt.json`
  const canonicalBundleJson = `${JSON.stringify(JSON.parse(jcsCanonicalize(typedBundle)), null, 2)}\n`

  const headers = {
    Authorization: `Bearer ${input.token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": GITHUB_UA,
  }

  const encodeGitRefBranchPath = (branch: string): string =>
    branch.split("/").map((seg) => encodeURIComponent(seg)).join("/")

  // 2. Resolve baseBranch HEAD commit -> tree SHA
  const refRes = await fetchImpl(
    `https://api.github.com/repos/${input.repo}/git/ref/heads/${encodeGitRefBranchPath(input.baseBranch)}`,
    { headers, signal: AbortSignal.timeout(10_000) },
  )
  if (!refRes.ok) {
    return {
      ok: false,
      errorCode: "GITHUB_BASE_REF_FAILED",
      error: `Failed to resolve base branch '${input.baseBranch}' on ${input.repo} (HTTP ${refRes.status}).`,
    }
  }
  const refJson = (await refRes.json().catch(() => null)) as { object?: { sha?: string } } | null
  const baseCommitSha = refJson?.object?.sha
  if (!baseCommitSha) {
    return { ok: false, errorCode: "GITHUB_BASE_REF_FAILED", error: "Malformed git ref response from GitHub." }
  }

  const baseCommitRes = await fetchImpl(
    `https://api.github.com/repos/${input.repo}/git/commits/${baseCommitSha}`,
    { headers, signal: AbortSignal.timeout(10_000) },
  )
  if (!baseCommitRes.ok) {
    return {
      ok: false,
      errorCode: "GITHUB_BASE_COMMIT_FAILED",
      error: `Failed to read base commit ${baseCommitSha.slice(0, 12)} (HTTP ${baseCommitRes.status}).`,
    }
  }
  const baseCommitJson = (await baseCommitRes.json().catch(() => null)) as { tree?: { sha?: string } } | null
  const baseTreeSha = baseCommitJson?.tree?.sha
  if (!baseTreeSha) {
    return { ok: false, errorCode: "GITHUB_BASE_COMMIT_FAILED", error: "Base commit missing tree SHA." }
  }

  // 3. Create Git tree containing paired baseline.qasm + compiled.qasm + .receipt.json
  const treeRes = await fetchImpl(`https://api.github.com/repos/${input.repo}/git/trees`, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: [
        { path: baselinePath, mode: "100644", type: "blob", content: input.baselineQasm },
        { path: compiledPath, mode: "100644", type: "blob", content: input.compiledQasm },
        { path: receiptPath, mode: "100644", type: "blob", content: canonicalBundleJson },
      ],
    }),
  })
  if (!treeRes.ok) {
    return {
      ok: false,
      errorCode: "GITHUB_TREE_CREATE_FAILED",
      error: `Failed to create Git tree on ${input.repo} (HTTP ${treeRes.status}).`,
    }
  }
  const treeJson = (await treeRes.json().catch(() => null)) as { sha?: string } | null
  if (!treeJson?.sha) {
    return { ok: false, errorCode: "GITHUB_TREE_CREATE_FAILED", error: "Git tree response missing SHA." }
  }

  // 4. Create signed-provenance Git commit
  const commitRes = await fetchImpl(`https://api.github.com/repos/${input.repo}/git/commits`, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      message: `${input.title}\n\nOSIRIS-Receipt-SHA256: ${receiptSha}\nOSIRIS-Baseline-QASM-SHA256: ${baselineSha}\nOSIRIS-Compiled-QASM-SHA256: ${compiledSha}`,
      tree: treeJson.sha,
      parents: [baseCommitSha],
    }),
  })
  if (!commitRes.ok) {
    return {
      ok: false,
      errorCode: "GITHUB_COMMIT_CREATE_FAILED",
      error: `Failed to create Git commit on ${input.repo} (HTTP ${commitRes.status}).`,
    }
  }
  const commitJson = (await commitRes.json().catch(() => null)) as { sha?: string } | null
  const newCommitSha = commitJson?.sha
  if (!newCommitSha) {
    return { ok: false, errorCode: "GITHUB_COMMIT_CREATE_FAILED", error: "Git commit response missing SHA." }
  }

  // 5. Create (or fast-forward update on retry) refs/heads/<headBranch>
  const createRefRes = await fetchImpl(`https://api.github.com/repos/${input.repo}/git/refs`, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      ref: `refs/heads/${input.headBranch}`,
      sha: newCommitSha,
    }),
  })
  if (!createRefRes.ok) {
    if (createRefRes.status === 422) {
      const patchRefRes = await fetchImpl(
        `https://api.github.com/repos/${input.repo}/git/refs/heads/${encodeGitRefBranchPath(input.headBranch)}`,
        {
          method: "PATCH",
          headers,
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({ sha: newCommitSha, force: false }),
        },
      )
      if (!patchRefRes.ok) {
        return {
          ok: false,
          errorCode: "GITHUB_REF_UPDATE_FAILED",
          error: `Branch '${input.headBranch}' already exists and could not be fast-forwarded (HTTP ${patchRefRes.status}).`,
        }
      }
    } else {
      return {
        ok: false,
        errorCode: "GITHUB_REF_CREATE_FAILED",
        error: `Failed to create branch '${input.headBranch}' (HTTP ${createRefRes.status}).`,
      }
    }
  }

  // 6. Open Pull Request with complete provenance digest table
  const filesExported = [baselinePath, compiledPath, receiptPath]
  const prBody = buildEvidencePrBody({
    summary: input.summary,
    filesChanged: filesExported,
    artifactSha256: receiptSha,
    baselineQasmSha256: baselineSha,
    compiledQasmSha256: compiledSha,
    verificationStatus: "INTEGRITY_VERIFIED",
    hardware:
      typedBundle.receipt.evidence_class === "HARDWARE_VERIFIED" ||
      Boolean(typedBundle.legacy_v1_receipt?.hardware),
  })

  const prRes = await fetchImpl(`https://api.github.com/repos/${input.repo}/pulls`, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      title: input.title,
      head: input.headBranch,
      base: input.baseBranch,
      body: prBody,
    }),
  })
  if (!prRes.ok) {
    return {
      ok: false,
      errorCode: "GITHUB_PR_CREATE_FAILED",
      error: `Failed to open pull request on ${input.repo} (HTTP ${prRes.status}).`,
    }
  }
  const prJson = (await prRes.json().catch(() => null)) as { number?: number; html_url?: string } | null

  return {
    ok: true,
    prNumber: prJson?.number,
    prUrl: prJson?.html_url,
    commitSha: newCommitSha,
    filesExported,
    baselineQasmSha256: baselineSha,
    compiledQasmSha256: compiledSha,
    receiptSha256: receiptSha,
  }
}

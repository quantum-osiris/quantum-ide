/**
 * GitHub PR Check Run & sticky comment reporter for S5-01 Quantum CI Bot.
 *
 * Uses only erasable TypeScript so `node --test` and API routes can import it directly.
 */

export const OSIRIS_CI_COMMENT_MARKER = "<!-- osiris-quantum-ci -->"

export interface QuantumFileVerificationRow {
  file: string
  ok: boolean
  numQubits: number
  depth: number
  twoQubitGates: number
  shots: number
  inputSha256: string
  outputSha256: string
  dispositionId?: string | null
  error?: string | null
}

export interface QuantumPrReportSummary {
  repoFullName: string
  prNumber: number
  headSha: string
  baseUrl?: string
  quotaExceeded?: boolean
  rows: QuantumFileVerificationRow[]
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")
}

export function buildQuantumPrMarkdownComment(summary: QuantumPrReportSummary): string {
  const base = (summary.baseUrl ?? "https://www.quantumagentlab.com").replace(/\/$/, "")

  if (summary.quotaExceeded) {
    return [
      OSIRIS_CI_COMMENT_MARKER,
      "### OSIRIS Quantum Verification — Quota Guard (`neutral`)",
      "",
      `Commit \`${summary.headSha.slice(0, 10)}\` was not simulated because this organization has reached its monthly quantum shot quota.`,
      "",
      `- Manage quotas and billing: [${base}/ide-platform/settings](${base}/ide-platform/settings)`,
      "- Evidence class: `REFUSED_QUOTA` (`hardware: false`)",
    ].join("\n")
  }

  const passed = summary.rows.filter((r) => r.ok).length
  const total = summary.rows.length
  const statusLine =
    passed === total
      ? `All ${total} quantum artifact(s) compiled and simulated cleanly.`
      : `${passed}/${total} quantum artifact(s) passed verification.`

  const tableLines = [
    "| File | Status | Qubits | Depth | 2Q Gates | Input SHA-256 | Output SHA-256 | Proof |",
    "| --- | --- | ---: | ---: | ---: | --- | --- | --- |",
    ...summary.rows.map((row) => {
      const proofLink = row.dispositionId
        ? `[Verify](${base}/verify/${encodeURIComponent(row.dispositionId)})`
        : "—"
      const status = row.ok ? "PASS" : `FAIL (${escapeCell(row.error ?? "compile/sim error")})`
      return `| \`${escapeCell(row.file)}\` | ${status} | ${row.numQubits} | ${row.depth} | ${row.twoQubitGates} | \`${row.inputSha256.slice(0, 12)}\` | \`${row.outputSha256.slice(0, 12)}\` | ${proofLink} |`
    }),
  ]

  return [
    OSIRIS_CI_COMMENT_MARKER,
    `### OSIRIS Quantum Verification (\`${summary.headSha.slice(0, 10)}\`)`,
    "",
    statusLine,
    "",
    "**Evidence Class:** `SIMULATED` (`hardware: false`, `PREVIEW_COMPLETE`) — deterministic statevector check only; no QPU hardware job was submitted.",
    "",
    ...tableLines,
  ].join("\n")
}

export function buildGitHubCheckRunPayload(summary: QuantumPrReportSummary): {
  name: string
  head_sha: string
  status: "completed"
  conclusion: "success" | "failure" | "neutral"
  output: { title: string; summary: string; text: string }
} {
  const markdown = buildQuantumPrMarkdownComment(summary)
  const allPassed = summary.rows.length > 0 && summary.rows.every((r) => r.ok)
  const conclusion: "success" | "failure" | "neutral" = summary.quotaExceeded
    ? "neutral"
    : allPassed
      ? "success"
      : "failure"

  const title = summary.quotaExceeded
    ? "Monthly shot quota reached (skipped)"
    : allPassed
      ? `Verified ${summary.rows.length} quantum file(s) [SIMULATED]`
      : `Verification failed on ${summary.rows.filter((r) => !r.ok).length}/${summary.rows.length} file(s)`

  return {
    name: "OSIRIS Quantum Verification",
    head_sha: summary.headSha,
    status: "completed",
    conclusion,
    output: {
      title,
      summary: `Commit ${summary.headSha.slice(0, 10)} · Evidence: SIMULATED (hardware: false)`,
      text: markdown,
    },
  }
}

export async function postGitHubCheckRun(
  summary: QuantumPrReportSummary,
  githubToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number }> {
  const payload = buildGitHubCheckRunPayload(summary)
  const res = await fetchImpl(`https://api.github.com/repos/${summary.repoFullName}/check-runs`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "quantum-agent-lab-osiris-ci",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8_000),
  })
  return { ok: res.ok, status: res.status }
}

/** Updates an existing `<!-- osiris-quantum-ci -->` PR comment in place, or creates one if absent. */
export async function upsertStickyPrComment(
  summary: QuantumPrReportSummary,
  githubToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; updated: boolean; commentId?: number }> {
  const headers = {
    Authorization: `Bearer ${githubToken}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "quantum-agent-lab-osiris-ci",
  }
  const body = buildQuantumPrMarkdownComment(summary)
  const listUrl = `https://api.github.com/repos/${summary.repoFullName}/issues/${summary.prNumber}/comments?per_page=100`

  const listRes = await fetchImpl(listUrl, { headers, signal: AbortSignal.timeout(8_000) })
  let existingId: number | null = null
  if (listRes.ok) {
    const comments = (await listRes.json().catch(() => [])) as Array<{ id?: number; body?: string }>
    const found = comments.find((c) => typeof c.body === "string" && c.body.includes(OSIRIS_CI_COMMENT_MARKER))
    if (typeof found?.id === "number") existingId = found.id
  }

  if (existingId !== null) {
    const patchRes = await fetchImpl(
      `https://api.github.com/repos/${summary.repoFullName}/issues/comments/${existingId}`,
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ body }),
        signal: AbortSignal.timeout(8_000),
      },
    )
    return { ok: patchRes.ok, updated: true, commentId: existingId }
  }

  const createRes = await fetchImpl(
    `https://api.github.com/repos/${summary.repoFullName}/issues/${summary.prNumber}/comments`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ body }),
      signal: AbortSignal.timeout(8_000),
    },
  )
  const created = (await createRes.json().catch(() => null)) as { id?: number } | null
  return { ok: createRes.ok, updated: false, commentId: created?.id }
}

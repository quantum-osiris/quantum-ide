/**
 * Governed GitHub Repo Sync & Evidence-Backed PR helpers (Sprint 3 / S3-03).
 *
 * Uses only erasable TypeScript so `node --test` and API routes can import it directly.
 */
import { z } from "zod"

export const GitHubRepoSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/, "Repository must be in owner/name format")

export const GitHubBranchSchema = z
  .string()
  .regex(/^[a-zA-Z0-9/_.-]{2,120}$/, "Invalid git branch name")
  .refine((b) => !b.includes("..") && !b.startsWith("/") && !b.endsWith("/"), "Invalid branch path")

export function buildEvidencePrBody(input: {
  summary: string
  filesChanged: string[]
  artifactSha256?: string | null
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
      "User-Agent": "OSIRIS-Quantum-IDE",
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

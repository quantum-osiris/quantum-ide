/**
 * GitHub PR Quantum CI Webhook verification and file filtering (Sprint 5 / S5-01a).
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` can import it directly.
 */
import { createHmac, timingSafeEqual } from "node:crypto"
import { z } from "zod"

export const QUANTUM_CI_ACTIONS = ["opened", "synchronize", "reopened"] as const

export const GitHubPullRequestEventSchema = z.object({
  action: z.string().min(1),
  number: z.number().int().positive(),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string().max(500).default(""),
    html_url: z.string().url().optional(),
    head: z.object({
      sha: z.string().regex(/^[0-9a-f]{40}$/i, "Valid 40-char commit SHA required"),
      ref: z.string().min(1).max(200),
    }),
    base: z.object({
      ref: z.string().min(1).max(200),
    }),
  }),
  repository: z.object({
    full_name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    default_branch: z.string().default("main"),
  }),
})

export type GitHubPullRequestEvent = z.infer<typeof GitHubPullRequestEventSchema>

export function computeGitHubSignature256(rawBody: string, secret: string): string {
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")
  return `sha256=${digest}`
}

/** Constant-time HMAC-SHA256 verification of GitHub's `X-Hub-Signature-256` header. */
export function verifyGitHubWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  const trimmedSecret = secret?.trim() ?? ""
  const presented = signatureHeader?.trim() ?? ""
  if (!trimmedSecret || trimmedSecret.length < 16) return false
  if (!/^sha256=[0-9a-f]{64}$/i.test(presented)) return false

  const expected = computeGitHubSignature256(rawBody, trimmedSecret)
  const a = Buffer.from(presented.toLowerCase(), "utf8")
  const b = Buffer.from(expected.toLowerCase(), "utf8")
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/** Returns true when a PR changed file should trigger OSIRIS Quantum CI verification. */
export function isQuantumVerificationTarget(filename: string): boolean {
  const normalized = filename.trim().toLowerCase()
  if (!normalized || normalized.includes("..")) return false
  if (
    normalized.endsWith(".dna") ||
    normalized.endsWith(".qasm") ||
    normalized.endsWith(".qasm3") ||
    normalized === "osiris.json" ||
    normalized.endsWith("/osiris.json")
  ) {
    return true
  }
  return /(?:^|\/)(?:tests?|__tests__)\/.*quantum.*\.(?:py|ts|mjs|js)$/.test(normalized)
}

export function filterQuantumChangedFiles<T extends { filename: string }>(files: readonly T[]): T[] {
  return files.filter((f) => isQuantumVerificationTarget(f.filename))
}

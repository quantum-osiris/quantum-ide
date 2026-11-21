/**
 * HMAC-SHA256 single-use approval tokens bound to `(jti, orgId, userId, command, argsHash, exp)`
 * for Tier 2/3 governance gates (Sprint 2 / S2-03).
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` can import it directly.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto"

export interface ApprovalTokenClaims {
  jti: string
  orgId: string
  userId: string
  command: string
  argsHash: string
  exp: number
}

export const DEFAULT_APPROVAL_TTL_SECONDS = 300

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`
}

export function hashCommandArgs(command: unknown): string {
  return createHash("sha256").update(stableStringify(command), "utf8").digest("hex")
}

function signPayload(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret).update(encodedPayload, "utf8").digest("base64url")
}

export function issueApprovalToken(
  input: {
    orgId: string
    userId: string
    command: string
    argsHash: string
    ttlSeconds?: number
    nowMs?: number
    jti?: string
  },
  secret: string,
): { token: string; claims: ApprovalTokenClaims } {
  if (!secret || secret.length < 24) {
    throw new Error("OSIRIS_APPROVAL_HMAC_SECRET must be at least 24 characters")
  }
  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000)
  const ttl = Math.min(Math.max(input.ttlSeconds ?? DEFAULT_APPROVAL_TTL_SECONDS, 30), 900)
  const claims: ApprovalTokenClaims = {
    jti: input.jti ?? randomUUID(),
    orgId: input.orgId,
    userId: input.userId,
    command: input.command,
    argsHash: input.argsHash,
    exp: nowSec + ttl,
  }
  const encoded = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url")
  const sig = signPayload(encoded, secret)
  return { token: `${encoded}.${sig}`, claims }
}

export function verifyApprovalToken(
  token: string,
  expected: { orgId: string; userId: string; command: string; argsHash: string },
  secret: string,
  nowMs = Date.now(),
): { ok: true; claims: ApprovalTokenClaims } | { ok: false; reason: string } {
  if (!secret || secret.length < 24) {
    return { ok: false, reason: "Approval signing secret is not configured" }
  }
  const parts = token.split(".")
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: "Malformed approval token" }
  }
  const [encoded, presentedSig] = parts
  const expectedSig = signPayload(encoded, secret)
  const a = Buffer.from(presentedSig, "utf8")
  const b = Buffer.from(expectedSig, "utf8")
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "Invalid approval token signature" }
  }

  let claims: ApprovalTokenClaims
  try {
    claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as ApprovalTokenClaims
  } catch {
    return { ok: false, reason: "Corrupted approval token payload" }
  }

  const nowSec = Math.floor(nowMs / 1000)
  if (typeof claims.exp !== "number" || claims.exp < nowSec) {
    return { ok: false, reason: "Approval token expired" }
  }
  if (
    claims.orgId !== expected.orgId ||
    claims.userId !== expected.userId ||
    claims.command !== expected.command ||
    claims.argsHash !== expected.argsHash
  ) {
    return { ok: false, reason: "Approval token does not match this command or actor" }
  }

  return { ok: true, claims }
}

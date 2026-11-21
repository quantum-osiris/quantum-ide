/**
 * Tenant Webhook & HMAC-SHA256 Event Bus utilities (Sprint 5 / S5-03).
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` can import it directly.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { z } from "zod"

export const WEBHOOK_EVENT_TYPES = [
  "cli_run.completed",
  "disposition.verified",
  "zenodo.published",
  "quota.warning",
  "council.completed",
] as const

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number]

/** Strict public HTTPS URL check preventing SSRF against loopback, link-local, or private CIDRs. */
export function isSafeWebhookUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== "https:") return false
    if (parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase()
    if (
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("169.254.") ||
      host.startsWith("192.168.") ||
      host.startsWith("0.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === "::1" ||
      host.startsWith("[")
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

export const CreateWebhookSchema = z.object({
  orgId: z.string().uuid(),
  label: z.string().trim().min(2).max(120),
  targetUrl: z
    .string()
    .trim()
    .url()
    .refine(isSafeWebhookUrl, "Webhook URL must be a public HTTPS endpoint (private/loopback addresses blocked)"),
  events: z.array(z.enum(WEBHOOK_EVENT_TYPES)).min(1).max(10).default(["cli_run.completed", "disposition.verified"]),
})

export const TestWebhookSchema = z.object({
  action: z.literal("test"),
  orgId: z.string().uuid(),
  webhookId: z.string().uuid(),
})

export function signWebhookPayload(
  payloadJson: string,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000),
): { signatureHeader: string; payloadSha256: string } {
  const payloadSha256 = createHash("sha256").update(payloadJson, "utf8").digest("hex")
  const signedContent = `${timestampSec}.${payloadJson}`
  const sig = createHmac("sha256", secret).update(signedContent, "utf8").digest("hex")
  return {
    signatureHeader: `t=${timestampSec},v1=${sig}`,
    payloadSha256,
  }
}

export function verifyWebhookSignature(
  payloadJson: string,
  signatureHeader: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = 300,
): boolean {
  const parts = Object.fromEntries(
    signatureHeader
      .split(",")
      .map((kv) => kv.trim().split("="))
      .filter((pair) => pair.length === 2),
  ) as Record<string, string>

  const ts = Number(parts.t)
  const v1 = parts.v1 ?? ""
  if (!Number.isInteger(ts) || !/^[0-9a-f]{64}$/i.test(v1)) return false
  if (Math.abs(nowSec - ts) > toleranceSec) return false

  const expected = signWebhookPayload(payloadJson, secret, ts).signatureHeader.split("v1=")[1] ?? ""
  const a = Buffer.from(v1.toLowerCase(), "utf8")
  const b = Buffer.from(expected.toLowerCase(), "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

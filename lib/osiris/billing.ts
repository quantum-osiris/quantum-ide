/**
 * Stripe Billing webhook signature verifier, plan-tier quota mapper, and
 * formula-injection-safe CSV audit log exporter (Sprint 3 / S3-05 & S3-06).
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` can import it directly.
 */
import { createHmac, timingSafeEqual } from "node:crypto"

export type PlanTier = "research" | "pro" | "enterprise"

export const PLAN_QUOTAS: Record<
  PlanTier,
  { monthlyShotQuota: number; monthlyTokenQuota: number; label: string; priceUsdMonthly: number }
> = {
  research: {
    monthlyShotQuota: 50_000,
    monthlyTokenQuota: 500_000,
    label: "Research (Free)",
    priceUsdMonthly: 0,
  },
  pro: {
    monthlyShotQuota: 500_000,
    monthlyTokenQuota: 5_000_000,
    label: "Pro Team",
    priceUsdMonthly: 49,
  },
  enterprise: {
    monthlyShotQuota: 5_000_000,
    monthlyTokenQuota: 50_000_000,
    label: "Enterprise Lab",
    priceUsdMonthly: 299,
  },
}

export function normalizePlanTier(raw?: string | null): PlanTier {
  const v = raw?.trim().toLowerCase() ?? ""
  if (v === "pro" || v === "enterprise" || v === "research") return v
  if (v === "free") return "research"
  return "research"
}

export function quotasForPlan(plan: PlanTier, billingStatus = "active"): {
  planTier: PlanTier
  monthlyShotQuota: number
  monthlyTokenQuota: number
} {
  // Downgrade / payment failure gracefully caps quotas back to research tier
  if (billingStatus === "canceled" || billingStatus === "past_due") {
    return {
      planTier: "research",
      monthlyShotQuota: PLAN_QUOTAS.research.monthlyShotQuota,
      monthlyTokenQuota: PLAN_QUOTAS.research.monthlyTokenQuota,
    }
  }
  const spec = PLAN_QUOTAS[plan]
  return {
    planTier: plan,
    monthlyShotQuota: spec.monthlyShotQuota,
    monthlyTokenQuota: spec.monthlyTokenQuota,
  }
}

/**
 * Verifies a Stripe `Stripe-Signature` header (`t=<unix>,v1=<hex_sig>`) with
 * HMAC-SHA256 constant-time comparison and replay-window tolerance (default 300s).
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = 300,
): { ok: true; timestamp: number } | { ok: false; reason: string } {
  if (!webhookSecret || webhookSecret.length < 16) {
    return { ok: false, reason: "Stripe webhook secret is not configured" }
  }
  if (!signatureHeader) {
    return { ok: false, reason: "Missing Stripe-Signature header" }
  }

  let timestamp = 0
  const signatures: string[] = []
  for (const part of signatureHeader.split(",")) {
    const [k, v] = part.trim().split("=", 2)
    if (k === "t") timestamp = Number.parseInt(v ?? "", 10)
    else if (k === "v1" && v) signatures.push(v)
  }

  if (!Number.isFinite(timestamp) || timestamp <= 0 || signatures.length === 0) {
    return { ok: false, reason: "Malformed Stripe-Signature header" }
  }

  if (Math.abs(nowSec - timestamp) > toleranceSec) {
    return { ok: false, reason: "Stripe webhook timestamp outside replay tolerance" }
  }

  const expectedHex = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex")
  const expectedBuf = Buffer.from(expectedHex, "utf8")

  for (const sig of signatures) {
    const presentedBuf = Buffer.from(sig, "utf8")
    if (presentedBuf.length === expectedBuf.length && timingSafeEqual(presentedBuf, expectedBuf)) {
      return { ok: true, timestamp }
    }
  }

  return { ok: false, reason: "Stripe webhook signature mismatch" }
}

/** Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR) and quotes CSV fields. */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`
  }
  return neutralized
}

export function rowsToCsv(columns: readonly string[], rows: Array<Record<string, unknown>>): string {
  const header = columns.map((c) => escapeCsvCell(c)).join(",")
  const body = rows.map((row) => columns.map((col) => escapeCsvCell(row[col])).join(","))
  return [header, ...body].join("\n") + "\n"
}

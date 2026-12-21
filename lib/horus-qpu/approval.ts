/**
 * Server-only preparation of qal_horus_qpu('reserve', ...). No HTTP handler,
 * key storage, provider calls or database writes. Rebuild the trusted context
 * from authenticated services before reserve and each mark. The SQL transaction
 * consumes the jti once and owns replay, quota and reservation checks.
 */
import { randomUUID, verify, type KeyObject } from "node:crypto"
import { MIN_HARDWARE_SHOTS, MIN_HARDWARE_TRIALS, resolveBlueQubitDevice } from "../bluequbit/router.ts"
import { decideApprovalGate } from "../osiris/approval-gate.ts"
import { DEFAULT_APPROVAL_TTL_SECONDS, issueApprovalToken, verifyApprovalToken } from "../osiris/approval-token.ts"
import { jcsCanonicalize, jcsSha256Hex } from "../osiris/jcs.ts"
import catalog from "./catalog.json" with { type: "json" }

const command = "horus.qpu"
const uuid = (v: unknown) => typeof v === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v)
// Same source, IR, QASM and ordered-instruction commitments as worker/horus_qpu.py.
const inventorySha256 = "2be99cd724140839729fa5c0beb97879dc92fccf036dfe94d35189dd97d075a8"
const fields = ["id","study","width","gates","depth","sourceSha256","qasmSha256","irSha256","instructionSha256"] as const

type Job = { jobId: string; caseId: string; trial: number; quotedCents: number; qasmSha256: string }
/** All fields are resolved server-side. A browser estimate cannot supply this context. */
export type HardwareContext = {
  orgId: string; workspaceId: string; userId: string; role: string; ssoAllowed: boolean
  credentialVersion: string; verifiedAtMs: number; hardwareAuthorized: boolean; operatorAuthorization: string
  target: {
    backendId: string; credentialVersion: string; capacity: number; authenticated: boolean
    selectable: boolean; routingAvailable: boolean; priceCapEnforced: boolean
  }
  quote: {
    dispatchAllowed: true; provider: "BlueQubit"; currency: "USD"; quoteId: string
    backendId: string; credentialVersion: string; panel: "both" | "spreading" | "torus"
    shots: number; trials: number; checkedAtMs: number; expiresAtMs: number; jobs: Job[]
  }
}

function requireValid(ok: unknown, code: string): asserts ok {
  if (!ok) throw new Error(code)
}

function freezePlan(ctx: HardwareContext, maxCents: number, approvalId: string, issuedAtMs: number, now: number) {
  const { orgId, workspaceId, userId, credentialVersion, role, verifiedAtMs, target, quote } = ctx
  requireValid(quote?.dispatchAllowed === true && quote.provider === "BlueQubit" && quote.currency === "USD" &&
    uuid(quote.quoteId), "NAMED_QUOTE_REQUIRED")
  requireValid([orgId, workspaceId, userId, credentialVersion, approvalId].every(uuid) &&
    ctx.ssoAllowed === true && ["owner", "admin", "operator"].includes(role), "FORBIDDEN")
  requireValid(credentialVersion === quote.credentialVersion && credentialVersion === target.credentialVersion &&
    Number.isSafeInteger(verifiedAtMs) && verifiedAtMs > now - 86_400_000 && verifiedAtMs <= quote.checkedAtMs,
  "KEY_CHANGED_OR_STALE")
  const { panel, shots, trials, backendId, checkedAtMs, expiresAtMs } = quote
  requireValid([issuedAtMs, now, checkedAtMs, expiresAtMs].every(Number.isSafeInteger) &&
    checkedAtMs <= issuedAtMs && issuedAtMs <= now && now < expiresAtMs, "EXPIRED")
  const issued = Math.floor(issuedAtMs / 1000)
  const exp = Math.min(issued + DEFAULT_APPROVAL_TTL_SECONDS, Math.floor(expiresAtMs / 1000))
  // The existing token issuer clamps shorter TTLs to 30 seconds.
  requireValid(exp - issued >= 30 && now < exp * 1000, "EXPIRED")

  const rows = [...catalog.cases].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  requireValid(jcsSha256Hex(rows.map(row => fields.map(f => row[f]))) === inventorySha256, "CATALOG_CHANGED")
  const cases = new Map(rows.filter(c => panel === "both" || c.study === panel).map(c => [c.id, c]))
  requireValid(cases.size === (panel === "both" ? 22 : 11) && Array.isArray(quote.jobs) &&
    Number.isSafeInteger(trials) && trials >= MIN_HARDWARE_TRIALS && shots >= MIN_HARDWARE_SHOTS &&
    shots <= 131072 && quote.jobs.length === cases.size * trials, "INVALID_PANEL")
  const width = Math.max(...Array.from(cases.values(), c => c.width))
  requireValid(ctx.hardwareAuthorized === true && typeof ctx.operatorAuthorization === "string" &&
    ctx.operatorAuthorization.trim().length > 0 && target.authenticated === true && target.selectable === true &&
    target.routingAvailable === true && target.priceCapEnforced === true && target.backendId === backendId &&
    Number.isSafeInteger(target.capacity) && target.capacity >= width, "TARGET_UNAVAILABLE")
  const route = resolveBlueQubitDevice({
    device: "quantum", qubits: width, shots, trials, hardwareRequested: true,
    backendId, authorization: ctx.operatorAuthorization,
  }, { hardwareAuthorized: ctx.hardwareAuthorized, hasApiKey: target.authenticated })
  if (!route.ok) throw new Error(route.errorCode)

  let totalCents = 0
  const ids = new Set<string>(), slots = new Set<string>()
  const jobs = quote.jobs.map(({ jobId, caseId, trial, quotedCents, qasmSha256 }) => {
    const slot = caseId + "/" + trial
    requireValid(uuid(jobId) && !ids.has(jobId) && Number.isSafeInteger(trial) && trial >= 1 &&
      trial <= trials && !slots.has(slot) && cases.has(caseId) &&
      cases.get(caseId)?.qasmSha256 === qasmSha256, "INVALID_JOB")
    requireValid(Number.isSafeInteger(quotedCents) && quotedCents > 0 && quotedCents < 1e8, "INVALID_PRICE")
    ids.add(jobId)
    slots.add(slot)
    totalCents += quotedCents
    return { jobId, caseId, trial, quotedCents }
  })
  requireValid(Number.isSafeInteger(maxCents) && maxCents > 0 && totalCents <= maxCents, "CAP_EXCEEDED")
  return {
    schema: "horus.qpu.approval.v1", scope: "privileged:hardware-submit", command, inventorySha256,
    issuedAtMs, role, currency: quote.currency, provider: quote.provider, totalCents,
    reservation: {
      orgId, workspaceId, userId, credentialVersion, approvalId, panel, backendId, shots, trials,
      maxCents, jobs, quoteSha256: jcsSha256Hex(quote), quoteExpiresAt: new Date(expiresAtMs).toISOString(),
      approvalExpiresAt: new Date(exp * 1000).toISOString(),
    },
  }
}

/** Only after the authenticated approver reviewed the exact jobs and spending cap.
 * The independent signer reviews and signs UTF-8 jcsCanonicalize(plan). */
export function issueHorusApproval(ctx: HardwareContext, maxCents: number, hmacSecret: string, now = Date.now()) {
  const plan = freezePlan(ctx, maxCents, randomUUID(), now, now)
  const { orgId, userId, approvalId, approvalExpiresAt } = plan.reservation
  const { token } = issueApprovalToken({
    orgId, userId, command, argsHash: jcsSha256Hex(plan), jti: approvalId, nowMs: now,
    ttlSeconds: Date.parse(approvalExpiresAt) / 1000 - Math.floor(now / 1000),
  }, hmacSecret)
  return { plan, token }
}

/** The active public key comes from independent server trust policy, never the envelope. */
export function horusReservation(
  ctx: HardwareContext,
  signed: ReturnType<typeof issueHorusApproval> & { signatureHex: string },
  trust: { hmacSecret: string; trustedSigner: KeyObject },
  now = Date.now(),
) {
  const { hmacSecret, trustedSigner } = trust
  const { token, plan, signatureHex } = signed
  const gate = decideApprovalGate({ tier: 3, command, approvalTokenPresent: typeof token === "string" &&
    token.length > 0, hmacConfigured: typeof hmacSecret === "string" && hmacSecret.length >= 24 })
  requireValid(gate.kind === "verify_token", "APPROVAL_REQUIRED")
  const { maxCents, approvalId } = plan.reservation
  const expected = freezePlan(ctx, maxCents, approvalId, plan.issuedAtMs, now)
  const body = jcsCanonicalize(expected)
  requireValid(body === jcsCanonicalize(plan), "STALE_PLAN")
  const planSha256 = jcsSha256Hex(expected)
  const checked = verifyApprovalToken(token, {
    orgId: ctx.orgId, userId: ctx.userId, command, argsHash: planSha256,
  }, hmacSecret, now)
  requireValid(checked.ok && checked.claims.jti === approvalId &&
    checked.claims.exp * 1000 === Date.parse(expected.reservation.approvalExpiresAt), "INVALID_APPROVAL")
  requireValid(trustedSigner?.type === "public" && trustedSigner.asymmetricKeyType === "ed25519" &&
    typeof signatureHex === "string" && /^[0-9a-f]{128}$/.test(signatureHex) &&
    verify(null, Buffer.from(body), trustedSigner, Buffer.from(signatureHex, "hex")), "INVALID_SIGNATURE")
  return { ...expected.reservation, planSha256 }
}

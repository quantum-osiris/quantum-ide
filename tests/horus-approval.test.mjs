import { test } from "node:test"
import assert from "node:assert/strict"
import { generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { issueHorusApproval, horusReservation } from "../lib/horus-qpu/approval.ts"
import { issueApprovalToken } from "../lib/osiris/approval-token.ts"
import { jcsCanonicalize, jcsSha256Hex } from "../lib/osiris/jcs.ts"
import catalog from "../lib/horus-qpu/catalog.json" with { type: "json" }

// Synthetic account, independent keys, zero provider calls.
const now = Date.parse("2026-12-21T20:00:00.500Z")
const keys = generateKeyPairSync("ed25519")
const trust = { trustedSigner: keys.publicKey, hmacSecret: randomUUID() }
const cap = 110 * 204
function fixture(panel = "both") {
  const credentialVersion = randomUUID(), backendId = "sample-processor"
  const rows = catalog.cases.filter(c => panel === "both" || c.study === panel)
  return {
    orgId: randomUUID(), userId: randomUUID(), workspaceId: randomUUID(), role: "operator",
    ssoAllowed: true, verifiedAtMs: now - 5000, credentialVersion,
    hardwareAuthorized: true, operatorAuthorization: randomUUID(),
    target: { backendId, credentialVersion, capacity: 19, authenticated: true, selectable: true,
      routingAvailable: true, priceCapEnforced: true },
    quote: {
      dispatchAllowed: true, currency: "USD", provider: "BlueQubit", backendId, credentialVersion,
      quoteId: randomUUID(), checkedAtMs: now - 1000, expiresAtMs: now + 600_000, panel, shots: 4096,
      trials: 5, jobs: rows.flatMap(c => Array.from({length: 5}, (_, i) => ({
        jobId: randomUUID(), caseId: c.id, qasmSha256: c.qasmSha256, trial: i + 1, quotedCents: 204,
      }))),
    },
  }
}
function approval(ctx) {
  const a = issueHorusApproval(ctx, cap, trust.hmacSecret, now)
  const signatureHex = sign(null, Buffer.from(jcsCanonicalize(a.plan)), keys.privateKey).toString("hex")
  return { ...a, signatureHex }
}

test("independent Tier 3 and Ed25519 signatures bind the exact SQL reserve payload", () => {
  for (const panel of ["both", "torus", "spreading"]) {
    const ctx = fixture(panel)
    const signed = approval(ctx)
    const result = horusReservation(ctx, signed, trust, now + 1000)
    assert.equal(result.jobs.length, panel === "both" ? 110 : 55)
    assert.equal(result.jobs.length * result.shots, panel === "both" ? 450560 : 225280)
    assert.equal(result.planSha256, jcsSha256Hex(signed.plan))
    assert.equal(result.quoteSha256, jcsSha256Hex(ctx.quote))
    assert.equal(result.approvalId, signed.plan.reservation.approvalId)
    assert.equal(Date.parse(result.approvalExpiresAt), Math.floor(now / 1000) * 1000 + 300_000)
    assert.deepEqual(Object.keys(result.jobs[0]).sort(), ["caseId", "jobId", "quotedCents", "trial"])
    assert.deepEqual(Object.keys(result).sort(), [
      "approvalExpiresAt","approvalId","backendId","credentialVersion","jobs","maxCents","orgId",
      "panel","planSha256","quoteExpiresAt","quoteSha256","shots","trials","userId","workspaceId",
    ])
    for (const secret of [ctx.operatorAuthorization, trust.hmacSecret, signed.token, signed.signatureHex]) {
      assert.equal(JSON.stringify(result).includes(secret), false)
    }
  }
})

test("broker estimates, missing entitlement, underpowered or inconsistent quotes cannot be signed", () => {
  for (const change of [
    c => c.quote.dispatchAllowed = false,
    c => c.target.backendId = c.quote.backendId = "quantum",
    c => c.quote.credentialVersion = randomUUID(),
    c => c.quote.checkedAtMs = now + 1,
    c => c.quote.expiresAtMs = now + 5000,
    c => c.quote.currency = "EUR",
    c => c.quote.trials = 1,
    c => c.quote.shots = 1000,
    c => c.quote.jobs.pop(),
    c => c.quote.jobs[1].trial = 1,
    c => c.quote.jobs[1].jobId = c.quote.jobs[0].jobId,
    c => c.quote.jobs[1].qasmSha256 = "0".repeat(64),
    c => c.quote.jobs[1].quotedCents = -1,
    c => c.quote.jobs[1].quotedCents = 0,
    c => c.quote.jobs[1].quotedCents = 20.4,
    c => c.quote.jobs[1].quotedCents = 205,
  ]) {
    const ctx = fixture()
    change(ctx)
    assert.throws(() => approval(ctx), change.toString())
  }
})

test("reserve rechecks server identity, entitlement, telemetry, key freshness and per-job costs", () => {
  const ctx = fixture(), signed = approval(ctx)
  for (const change of [
    c => c.quote.dispatchAllowed = false,
    c => c.orgId = randomUUID(),
    c => c.userId = randomUUID(),
    c => c.workspaceId = randomUUID(),
    c => c.credentialVersion = randomUUID(),
    c => c.verifiedAtMs = now - 86_400_000,
    c => c.role = "viewer",
    c => c.hardwareAuthorized = false,
    c => c.operatorAuthorization = "",
    c => c.ssoAllowed = false,
    c => c.target.backendId = c.quote.backendId = "changed-target",
    c => c.target.capacity = 18,
    c => c.target.authenticated = false,
    c => c.target.selectable = false,
    c => c.target.routingAvailable = false,
    c => c.target.priceCapEnforced = false,
    c => c.quote.jobs[0].quotedCents = 203,
    c => c.quote.jobs.reverse(),
    c => c.quote.quoteId = randomUUID(),
    c => c.quote.shots++,
  ]) {
    const changed = structuredClone(ctx)
    change(changed)
    assert.throws(() => horusReservation(changed, signed, trust, now), change.toString())
  }
})

test("changed plan, untrusted key, invalid signature, substituted jti and expired token fail closed", () => {
  const ctx = fixture(), signed = approval(ctx)
  const reserve = (delta, overrides = {}, time = now) =>
    horusReservation(ctx, { ...signed, ...delta }, { ...trust, ...overrides }, time)
  const altered = structuredClone(signed.plan)
  altered.reservation.jobs[0].jobId = randomUUID()
  assert.throws(() => reserve({ plan: altered }), /STALE_PLAN/)
  assert.throws(() => reserve({ token: "" }), /APPROVAL_REQUIRED/)
  assert.throws(() => reserve({}, { hmacSecret: randomUUID() }), /INVALID_APPROVAL/)
  assert.throws(() => reserve({ signatureHex: "00".repeat(64) }), /INVALID_SIGNATURE/)
  assert.throws(() => reserve({}, { trustedSigner: generateKeyPairSync("ed25519").publicKey }), /INVALID_SIGNATURE/)
  const { token } = issueApprovalToken({ orgId: ctx.orgId, userId: ctx.userId, command: "horus.qpu",
    argsHash: jcsSha256Hex(signed.plan), nowMs: now }, trust.hmacSecret)
  assert.throws(() => reserve({ token }), /INVALID_APPROVAL/)
  assert.throws(() => reserve({}, {}, Date.parse(signed.plan.reservation.approvalExpiresAt)), /EXPIRED/)
})

test("approval expires no later than its quote", () => {
  const ctx = fixture()
  ctx.quote.expiresAtMs = now + 60_000
  const signed = approval(ctx)
  const data = horusReservation(ctx, signed, trust, now)
  assert.ok(Date.parse(data.approvalExpiresAt) <= ctx.quote.expiresAtMs)
  assert.throws(() => horusReservation(ctx, signed, trust, ctx.quote.expiresAtMs), /EXPIRED/)
})

// Regression tests for the 2026-12-20 security audit, slice 1 (audit/SECURITY_FINDINGS.md).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { decideApprovalGate } from "../lib/osiris/approval-gate.ts"
import { mayUseOperatorCredentials } from "../lib/osiris/server-credential-gate.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

// QAL-SEC-001: a browser-controlled flag must never approve a Tier >= 2 command.
test("QAL-SEC-001 approvedByHuman=true without a signing secret is refused (fail closed), not approved", () => {
  for (const tier of [2, 3]) {
    const d = decideApprovalGate({ tier, command: "submit", approvalTokenPresent: false, hmacConfigured: false, approvedByHuman: true })
    assert.equal(d.kind, "refuse")
    assert.equal(d.status, 503)
    assert.equal(d.errorCode, "APPROVAL_SIGNING_UNCONFIGURED")
  }
})

test("QAL-SEC-001 approvedByHuman=true with a secret but no token is refused", () => {
  const d = decideApprovalGate({ tier: 3, command: "submit", approvalTokenPresent: false, hmacConfigured: true, approvedByHuman: true })
  assert.equal(d.kind, "refuse")
  assert.equal(d.status, 409)
  assert.equal(d.errorCode, "APPROVAL_TOKEN_REQUIRED")
})

test("QAL-SEC-001 a token is required and must still be verified; Tier 1 needs no approval", () => {
  assert.deepEqual(decideApprovalGate({ tier: 3, command: "submit", approvalTokenPresent: true, hmacConfigured: true }), { kind: "verify_token" })
  // approvedByHuman=false changes nothing: the flag is ignored in both directions.
  assert.deepEqual(decideApprovalGate({ tier: 2, command: "plan", approvalTokenPresent: true, hmacConfigured: true, approvedByHuman: false }), { kind: "verify_token" })
  assert.deepEqual(decideApprovalGate({ tier: 1, command: "sim", approvalTokenPresent: false, hmacConfigured: false, approvedByHuman: false }), { kind: "not_required" })
})

test("QAL-SEC-001 the CLI route uses the gate and records only verified approval", () => {
  const route = read("app/api/osiris/cli/route.ts")
  assert.match(route, /decideApprovalGate\(/)
  assert.match(route, /const effectiveApproved = tokenVerified\b/)
  assert.doesNotMatch(route, /approvedByHuman\s*\|\|/)
  assert.doesNotMatch(route, /hmacSecret\s*\|\|\s*!approvedByHuman/)
})

// QAL-SEC-002: operator Google credentials must not be lent to anonymous public callers.
test("QAL-SEC-002 operator credentials are refused on Vercel and for non-loopback or cross-origin requests", () => {
  assert.equal(mayUseOperatorCredentials({ env: { VERCEL: "1" }, host: "localhost:3000", origin: null }).ok, false)
  assert.equal(mayUseOperatorCredentials({ env: {}, host: "www.quantumagentlab.com", origin: "https://www.quantumagentlab.com" }).ok, false)
  assert.equal(mayUseOperatorCredentials({ env: {}, host: "localhost:3000", origin: "https://evil.example" }).ok, false)
  assert.equal(mayUseOperatorCredentials({ env: {}, host: "evil.example", origin: null }).ok, false)
})

test("QAL-SEC-002 operator credentials are allowed only for a local request from the app's own origin", () => {
  assert.equal(mayUseOperatorCredentials({ env: {}, host: "localhost:3000", origin: null }).ok, true)
  assert.equal(mayUseOperatorCredentials({ env: {}, host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }).ok, true)
})

test("QAL-SEC-002 the Google read-only route resolves server credentials only through the gate", () => {
  const route = read("app/api/osiris/integrations/google-readonly/route.ts")
  assert.match(route, /mayUseOperatorCredentials\(/)
  assert.match(route, /const envCfg = operatorGate\.ok/)
})

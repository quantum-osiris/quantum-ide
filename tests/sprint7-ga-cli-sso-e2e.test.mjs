// Sprint 7 GA hardening tests (S7-01 through S7-05):
// - S7-01: Reference public Helios QEC proof + SVG badge + inline Benchmark tab on /
// - S7-02: osiris-cli v1.0 sync/benchmark/verify client (409 conflict, tamper detection, SafePath)
// - S7-03: Enterprise SAML/SSO session enforcement (SSO_REQUIRED 403 on password JWT)
// - S7-04: IBM Quantum & IonQ live provider verifiers (active backends only, zero ibm_brisbane)
// - S7-05: Cross-tenant fail-closed & load verification probe script hygiene
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  DEMO_H2_QEC_PROOF_ID,
  computeProofRecordDigest,
  getReferencePublicProof,
  renderVerificationBadgeSvg,
} from "../lib/osiris/public-proof.ts"
import {
  assertSafeRelativeSyncPath,
  pullSyncManifest,
  pushSyncFiles,
  verifyPublicProofLocally,
} from "../lib/osiris/sync-cli.ts"
import { evaluateSsoSessionPolicy, extractJwtAmrMethods } from "../lib/osiris/sso-enforcement.ts"
import {
  ACTIVE_IBM_BACKENDS,
  checkIbmQuantumConnection,
  checkIonqConnection,
} from "../lib/osiris/providers/ibm-ionq.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

function fakeJwt(payloadObj) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url")
  return `${header}.${payload}.sig`
}

test("S7-01: reference Helios QEC public proof is deterministic, strictly SIMULATED (hardware=false), and renders SVG badge", () => {
  const ref = getReferencePublicProof(DEMO_H2_QEC_PROOF_ID)
  assert.ok(ref)
  assert.equal(ref.hardware, false)
  assert.equal(ref.evidence_class, "SIMULATED")
  assert.equal(ref.verified_status, "PREVIEW_COMPLETE")
  assert.match(computeProofRecordDigest(ref), /^[0-9a-f]{64}$/)
  assert.equal(getReferencePublicProof("00000000-0000-4000-8000-000000000000"), null)

  const svg = renderVerificationBadgeSvg(ref)
  assert.match(svg, /PREVIEW ONLY/)

  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /Backend comparison \(simulated \+ cost estimates\)/)
  assert.match(wb, /<BenchmarkMatrix/)
})

test("S7-02: sync-cli enforces SafePath, surfaces 409 SYNC_CONFLICT, and detects tampered proof digests locally", async () => {
  assert.equal(assertSafeRelativeSyncPath("./circuits/bell.dna"), "circuits/bell.dna")
  assert.throws(() => assertSafeRelativeSyncPath("../etc/passwd"))
  assert.throws(() => assertSafeRelativeSyncPath("/abs/path.dna"))

  const cfg = {
    baseUrl: "https://www.quantumagentlab.com",
    token: "tok_abc",
    orgId: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
  }

  const pull = await pullSyncManifest(cfg, "main", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ blobs: [{ file_path: "bell.dna", content_sha256: "a".repeat(64), git_branch: "main", updated_at: "2026-11-21T00:00:00Z" }] }),
  }))
  assert.equal(pull.ok, true)
  assert.equal(pull.blobs.length, 1)

  const conflict = await pushSyncFiles(
    cfg,
    [{ filePath: "bell.dna", content: "organism Bell {}", expectedSha256: "0".repeat(64) }],
    {},
    async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        error: "Sync conflict",
        conflicts: [{ filePath: "bell.dna", expectedSha256: "0".repeat(64), currentSha256: "f".repeat(64) }],
      }),
    }),
  )
  assert.equal(conflict.ok, false)
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.status, 409)
  assert.equal(conflict.conflicts.length, 1)

  // Local cryptographic proof verification succeeds on intact proof and rejects tampered proof
  const ref = getReferencePublicProof(DEMO_H2_QEC_PROOF_ID)
  const validDigest = computeProofRecordDigest(ref)

  const verifiedOk = await verifyPublicProofLocally("https://www.quantumagentlab.com", DEMO_H2_QEC_PROOF_ID, async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, proof: ref, proofDigest: validDigest }),
  }))
  assert.equal(verifiedOk.ok, true)
  assert.equal(verifiedOk.digestMatched, true)

  const tampered = await verifyPublicProofLocally("https://www.quantumagentlab.com", DEMO_H2_QEC_PROOF_ID, async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, proof: { ...ref, hardware: true }, proofDigest: validDigest }),
  }))
  assert.equal(tampered.ok, false)
  assert.equal(tampered.digestMatched, false)
  assert.match(tampered.error, /TAMPER DETECTED/)
})

test("S7-03: Enterprise SAML/SSO enforcement blocks password-only JWTs and permits SAML/SSO JWTs", () => {
  const pwdToken = fakeJwt({ amr: [{ method: "password" }] })
  const ssoToken = fakeJwt({ amr: [{ method: "sso/saml" }] })
  assert.deepEqual(extractJwtAmrMethods(pwdToken), ["password"])
  assert.deepEqual(extractJwtAmrMethods(ssoToken), ["sso/saml"])

  const enforcedPolicy = {
    ssoEnforced: true,
    ssoProviderDomain: "corp.example.com",
    ssoIdpMetadataUrl: "https://idp.example.com/saml/metadata",
  }

  const blocked = evaluateSsoSessionPolicy(enforcedPolicy, extractJwtAmrMethods(pwdToken))
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.rejection.status, 403)
  assert.equal(blocked.rejection.error_code, "SSO_REQUIRED")

  const permitted = evaluateSsoSessionPolicy(enforcedPolicy, extractJwtAmrMethods(ssoToken))
  assert.equal(permitted.allowed, true)

  const disabled = evaluateSsoSessionPolicy({ ...enforcedPolicy, ssoEnforced: false }, ["password"])
  assert.equal(disabled.allowed, true)

  for (const rel of [
    "app/api/osiris/audit/export/route.ts",
    "app/api/osiris/integrations/route.ts",
    "app/api/osiris/providers/test/route.ts",
  ]) {
    assert.match(read(rel), /enforceOrgSsoSession|store\.ssoBlocked\(/, `${rel} must enforce organization SSO policy`)
  }
  // The shared vault store enforces SSO on both identity backends.
  const store = read("lib/osiris/vault-store.ts")
  assert.match(store, /ssoBlocked: \(orgId\) => enforceOrgSsoSession\(db, orgId\)/)
  assert.match(store, /return enforceOrgSsoPolicy\(/)
})

test("S7-04 & S7-05: IBM Quantum & IonQ verifiers filter out retired backends and enforce fail-closed auth", async () => {
  assert.ok(!ACTIVE_IBM_BACKENDS.includes("ibm_brisbane"))

  const ibm = await checkIbmQuantumConnection("ibm_live_token_123456", async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      devices: [
        { backend_name: "ibm_fez" },
        { backend_name: "ibm_brisbane" },
        { backend_name: "ibm_marrakesh" },
      ],
    }),
  }))
  assert.equal(ibm.ok, true)
  assert.deepEqual(ibm.backends, ["ibm_fez", "ibm_marrakesh"])

  const ionq = await checkIonqConnection("ionq_live_token_123456", async () => ({
    ok: true,
    status: 200,
    json: async () => [{ backend: "ionq_aria" }, { backend: "simulator" }],
  }))
  assert.equal(ionq.ok, true)
  assert.ok(ionq.backends.includes("ionq_aria"))

  const testRoute = read("app/api/osiris/providers/test/route.ts")
  assert.match(testRoute, /401/)
  assert.match(testRoute, /403/)
  assert.match(testRoute, /Cache-Control.*no-store/)
  assert.doesNotMatch(testRoute, /ibm_brisbane/)
})

import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { canonicalJson, sha256Hex, verifyPqaPayload } from "../lib/osiris/pqa-verify.ts"

const VALID_MANIFEST = {
  framework_version: "dna-lang-v51.843",
  circuit_family: "bell_pair_baseline",
  parameters: { theta_lock: 51.843, scrambling_depth: 2 },
  shots: 4096,
}
const VALID_EXP_ID = sha256Hex(canonicalJson(VALID_MANIFEST))

const VALID_RESULTS = {
  counts: { "00": 2041, "11": 2055 },
  tvd: 0.0034,
}
const VALID_RESULTS_SHA = sha256Hex(canonicalJson(VALID_RESULTS))
const KNOWN_RECEIPT = "a".repeat(64)
const LEDGER = new Set([KNOWN_RECEIPT])

test("missing required evidence is rejected and omitting manifest never verifies", () => {
  // Regression for F-30: omitting `manifest` used to evaluate `manifestValid || !manifest` -> true
  const noManifest = verifyPqaPayload(
    {
      experiment_id: VALID_EXP_ID,
      claimed_results: VALID_RESULTS,
      expected_results_sha256: VALID_RESULTS_SHA,
      receipt_hash: KNOWN_RECEIPT,
    },
    LEDGER,
  )
  assert.equal(noManifest.httpStatus, 400)
  assert.equal(noManifest.body.verified, false)
  assert.equal(noManifest.body.status, "MISSING_EVIDENCE")

  const noResults = verifyPqaPayload({ experiment_id: VALID_EXP_ID, manifest: VALID_MANIFEST }, LEDGER)
  assert.equal(noResults.httpStatus, 400)
  assert.equal(noResults.body.verified, false)
  assert.equal(noResults.body.status, "MISSING_EVIDENCE")

  const noExpId = verifyPqaPayload({ manifest: VALID_MANIFEST }, LEDGER)
  assert.equal(noExpId.httpStatus, 400)
  assert.equal(noExpId.body.verified, false)
})

test("malformed manifest is rejected with MALFORMED_MANIFEST", () => {
  for (const badManifest of [
    "not-an-object",
    [],
    { circuit_family: "", parameters: { a: 1 }, shots: 100 },
    { circuit_family: "bell", parameters: {}, shots: 100 },
    { circuit_family: "bell", parameters: { a: "nan" }, shots: 100 },
    { circuit_family: "bell", parameters: { a: 1 }, shots: 0 },
  ]) {
    const res = verifyPqaPayload(
      {
        experiment_id: VALID_EXP_ID,
        manifest: badManifest,
        claimed_results: VALID_RESULTS,
        expected_results_sha256: VALID_RESULTS_SHA,
        receipt_hash: KNOWN_RECEIPT,
      },
      LEDGER,
    )
    assert.equal(res.httpStatus, 422)
    assert.equal(res.body.verified, false)
    assert.equal(res.body.status, "MALFORMED_MANIFEST")
    assert.equal(res.body.checks.manifest_hash, "MALFORMED")
  }
})

test("digest mismatch including nested parameter changes is caught", () => {
  // Wrong top-level experiment_id
  const wrongId = verifyPqaPayload(
    {
      experiment_id: "b".repeat(64),
      manifest: VALID_MANIFEST,
      claimed_results: VALID_RESULTS,
      expected_results_sha256: VALID_RESULTS_SHA,
      receipt_hash: KNOWN_RECEIPT,
    },
    LEDGER,
  )
  assert.equal(wrongId.body.verified, false)
  assert.equal(wrongId.body.status, "DIGEST_MISMATCH")
  assert.equal(wrongId.body.checks.manifest_hash, "MISMATCH")

  // Nested parameter modification (caught because canonicalJson recurses into nested objects)
  const nestedTamper = {
    ...VALID_MANIFEST,
    parameters: { ...VALID_MANIFEST.parameters, theta_lock: 0.0 },
  }
  const nestedRes = verifyPqaPayload(
    {
      experiment_id: VALID_EXP_ID,
      manifest: nestedTamper,
      claimed_results: VALID_RESULTS,
      expected_results_sha256: VALID_RESULTS_SHA,
      receipt_hash: KNOWN_RECEIPT,
    },
    LEDGER,
  )
  assert.equal(nestedRes.body.verified, false)
  assert.equal(nestedRes.body.status, "DIGEST_MISMATCH")
  assert.equal(nestedRes.body.checks.manifest_hash, "MISMATCH")
})

test("tampered claimed_results payload is rejected instead of checking hash length === 64", () => {
  const tampered = verifyPqaPayload(
    {
      experiment_id: VALID_EXP_ID,
      manifest: VALID_MANIFEST,
      claimed_results: { counts: { "00": 4096, "11": 0 }, tvd: 0.5 },
      expected_results_sha256: VALID_RESULTS_SHA,
      receipt_hash: KNOWN_RECEIPT,
    },
    LEDGER,
  )
  assert.equal(tampered.httpStatus, 200)
  assert.equal(tampered.body.verified, false)
  assert.equal(tampered.body.status, "PAYLOAD_TAMPERED")
  assert.equal(tampered.body.checks.manifest_hash, "MATCH")
  assert.equal(tampered.body.checks.results_integrity, "MISMATCH")
})

test("disconnected ledger or unknown receipt returns explicit unsupported or unverified result", () => {
  // Public deployment / disconnected OSIRIS service: ledgerHashes is null
  const offline = verifyPqaPayload(
    {
      experiment_id: VALID_EXP_ID,
      manifest: VALID_MANIFEST,
      claimed_results: VALID_RESULTS,
      expected_results_sha256: VALID_RESULTS_SHA,
      receipt_hash: KNOWN_RECEIPT,
    },
    null,
  )
  assert.equal(offline.body.verified, false)
  assert.equal(offline.body.status, "UNSUPPORTED_LEDGER_UNAVAILABLE")
  assert.equal(offline.body.checks.chain_lookup, "UNAVAILABLE")

  // Connected ledger, but receipt hash is unknown
  const unknownReceipt = verifyPqaPayload(
    {
      experiment_id: VALID_EXP_ID,
      manifest: VALID_MANIFEST,
      claimed_results: VALID_RESULTS,
      expected_results_sha256: VALID_RESULTS_SHA,
      receipt_hash: "c".repeat(64),
    },
    LEDGER,
  )
  assert.equal(unknownReceipt.body.verified, false)
  assert.equal(unknownReceipt.body.status, "RECEIPT_NOT_IN_LEDGER")
  assert.equal(unknownReceipt.body.checks.chain_lookup, "NOT_FOUND")
})

test("valid supported verification case passes integrity check without claiming scientific validity", () => {
  // Key order permutations still canonicalize identically
  const reorderedManifest = {
    shots: 4096,
    parameters: { scrambling_depth: 2, theta_lock: 51.843 },
    circuit_family: "bell_pair_baseline",
    framework_version: "dna-lang-v51.843",
  }
  const ok = verifyPqaPayload(
    {
      experiment_id: VALID_EXP_ID,
      manifest: reorderedManifest,
      claimed_results: { tvd: 0.0034, counts: { "11": 2055, "00": 2041 } },
      expected_results_sha256: VALID_RESULTS_SHA,
      receipt_hash: KNOWN_RECEIPT,
    },
    LEDGER,
  )
  assert.equal(ok.httpStatus, 200)
  assert.equal(ok.body.verified, true)
  assert.equal(ok.body.status, "INTEGRITY_VERIFIED")
  assert.equal(ok.body.scientific_validity, "NOT_ESTABLISHED")
  assert.deepEqual(ok.body.checks, {
    manifest_hash: "MATCH",
    results_integrity: "MATCH",
    chain_lookup: "MATCH",
  })

  // Route handler delegates to verifyPqaPayload and removes the F-30 bypass
  const routeSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, "../app/api/pqa/verify/route.ts"),
    "utf8",
  )
  assert.ok(routeSrc.includes("verifyPqaPayload"))
  assert.ok(!routeSrc.includes("manifestValid || !manifest"))
  assert.ok(!routeSrc.includes("resultsHash.length === 64"))
})

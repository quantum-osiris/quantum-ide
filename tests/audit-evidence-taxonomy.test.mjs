// Shared evidence vocabulary (audit 2026-12-20, Phase 5.2 / Phase 7; audit/SCIENTIFIC_PROVENANCE_AUDIT.md).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  EVIDENCE_CLASSES,
  EXPERIMENT_VERDICTS,
  INTEGRITY_IS_NOT_VALIDITY,
  canonicalFromLedger,
  canonicalFromReceipt,
  decidePublicProofEvidence,
  resultLabelFor,
} from "../lib/quantum/evidence-taxonomy.ts"
import { VERIFIED_EVIDENCE_LEDGER } from "../lib/quantum/workspace-data.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (p) => readFileSync(path.join(ROOT, p), "utf8")

test("every ledger record maps to one shared evidence class (or none for a register entry) and one verdict", () => {
  for (const record of VERIFIED_EVIDENCE_LEDGER) {
    const c = canonicalFromLedger(record)
    assert.ok(c.evidenceClass === null || EVIDENCE_CLASSES.includes(c.evidenceClass), record.id)
    assert.ok(EXPERIMENT_VERDICTS.includes(c.verdict), record.id)
    assert.ok(c.basis.length > 0, record.id)
  }
})

test("no ledger record is promoted to HARDWARE_ATTESTED or INDEPENDENTLY_REPLICATED by the mapping", () => {
  // The site holds the author's job IDs and DOIs; it verifies none of them against a provider-signed record.
  for (const record of VERIFIED_EVIDENCE_LEDGER) {
    const c = canonicalFromLedger(record)
    assert.notEqual(c.evidenceClass, "HARDWARE_ATTESTED", record.id)
    assert.notEqual(c.evidenceClass, "INDEPENDENTLY_REPLICATED", record.id)
  }
})

test("evidence class and verdict are independent: hardware evidence can carry a null or partial verdict", () => {
  const byId = Object.fromEntries(VERIFIED_EVIDENCE_LEDGER.map((r) => [r.id, canonicalFromLedger(r)]))
  assert.deepEqual([byId["ERRATA-KINGSTON-40Q"].evidenceClass, byId["ERRATA-KINGSTON-40Q"].verdict], ["HARDWARE_REPORTED", "NULL_RESULT"])
  assert.deepEqual([byId["QEC-001"].evidenceClass, byId["QEC-001"].verdict], ["HARDWARE_REPORTED", "PARTIALLY_SUPPORTED"])
  assert.deepEqual([byId["FIREWALL-THETA-LOCK"].evidenceClass, byId["FIREWALL-THETA-LOCK"].verdict], [null, "NOT_SUPPORTED"])
  assert.equal(canonicalFromLedger({ evidenceClass: "HARDWARE_ATTESTED", evidenceTag: "HARDWARE", verdict: "SUPPORTED", withdrawn: true }).verdict, "WITHDRAWN")
})

test("a receipt is HARDWARE_ATTESTED only with the hardware flag and a verified, trusted signature", () => {
  assert.equal(canonicalFromReceipt({ evidenceClass: "HARDWARE_VERIFIED", hardware: true, signatureVerifiedAndTrusted: true }), "HARDWARE_ATTESTED")
  assert.equal(canonicalFromReceipt({ evidenceClass: "HARDWARE_VERIFIED", hardware: true, signatureVerifiedAndTrusted: false }), "HARDWARE_REPORTED")
  assert.equal(canonicalFromReceipt({ evidenceClass: "HARDWARE_VERIFIED", hardware: false, signatureVerifiedAndTrusted: true }), "HARDWARE_REPORTED")
  assert.equal(canonicalFromReceipt({ evidenceClass: "ESTIMATED" }), "MODELED")
  assert.equal(canonicalFromReceipt({ evidenceClass: "SIMULATED", hardware: true, signatureVerifiedAndTrusted: true }), "SIMULATED")
})

test("result labels: simulator, model and heuristic values are never shown as hardware measurements", () => {
  assert.equal(resultLabelFor("MEASURED"), "SIMULATOR_MEASURED")
  assert.equal(resultLabelFor("MEASURED", { hardware: true }), "HARDWARE_MEASURED")
  assert.equal(resultLabelFor("MODELED"), "ANALYTIC_MODEL")
  assert.equal(resultLabelFor("ESTIMATED"), "HEURISTIC_ESTIMATE")
  assert.equal(resultLabelFor("UNAVAILABLE"), "UNAVAILABLE")
})

test("the decision-matrix badge text equals the shared result labels", () => {
  const badge = read("components/workbench/evidence-badge.tsx")
  for (const label of ["MEASURED", "MODELED", "ESTIMATED", "UNAVAILABLE"]) {
    assert.match(badge, new RegExp(`${label}:\\s*"${resultLabelFor(label)}"`), label)
  }
})

// QAL-PROV-006: publishing a proof labelled any linked hardware run HARDWARE_ATTESTED from the run's hardware flag.
test("QAL-PROV-006 a hardware run is refused for public proof publication instead of being labelled HARDWARE_ATTESTED", () => {
  const refused = decidePublicProofEvidence({ hardware: true })
  assert.equal(refused.ok, false)
  assert.equal(refused.status, 409)
  assert.equal(refused.code, "HARDWARE_ATTESTATION_UNAVAILABLE")
  assert.deepEqual(decidePublicProofEvidence({ hardware: false }), { ok: true, evidenceClass: "SIMULATED" })
  const route = read("app/api/verify/[dispositionId]/route.ts")
  assert.doesNotMatch(route, /hardware \? "HARDWARE_ATTESTED"/)
  assert.match(route, /decidePublicProofEvidence\(\{ hardware \}\)/)
})

test("the public ledger API states that integrity is not validity and returns the shared fields", () => {
  const route = read("app/api/osiris/public-ledger/route.ts")
  assert.match(route, /integrity: INTEGRITY_IS_NOT_VALIDITY/)
  assert.match(route, /canonicalEvidenceClass: canonical\.evidenceClass/)
  assert.match(route, /experimentVerdict: canonical\.verdict/)
  assert.match(INTEGRITY_IS_NOT_VALIDITY, /does not establish/)
})

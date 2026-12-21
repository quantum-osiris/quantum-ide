// December 2026 Heron r2 ledger integrity tests (offline, deterministic):
// - errata DOI 10.5281/zenodo.22870279 is NULL (ERRATA / WITHDRAWN), never SUPPORTED
// - the four Dec-2026 hardware records are prepended, SUPPORTED + HARDWARE_REPORTED (owner decision 2026-12-21: archived hardware records are reported, not provider-attested)
// - the public reference proof stays strictly SIMULATED with the h2_qccd starter
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  VERIFIED_EVIDENCE_LEDGER,
  findLedgerRecord,
  ledgerErrataRecords,
  ledgerVerdictLabel,
} from "../lib/quantum/workspace-data.ts"
import { DEMO_H2_QEC_PROOF_ID, getReferencePublicProof } from "../lib/osiris/public-proof.ts"

const NEW_DOIS = [
  "10.5281/zenodo.25181946",
  "10.5281/zenodo.24988612",
  "10.5281/zenodo.24531362",
  "10.5281/zenodo.24525501",
]

test("errata DOI 22870279 is NULL (ERRATA / WITHDRAWN), not SUPPORTED", () => {
  const rec = findLedgerRecord("10.5281/zenodo.22870279")
  assert.ok(rec, "errata record must exist in the ledger")
  assert.equal(rec.verdict, "NULL")
  assert.match(ledgerVerdictLabel(rec), /ERRATA/)
  assert.ok(ledgerErrataRecords().some((r) => r.doi === "10.5281/zenodo.22870279"))
})

test("Dec-2026 Heron r2 hardware records are prepended, SUPPORTED and HARDWARE_REPORTED", () => {
  for (const doi of NEW_DOIS) {
    const rec = findLedgerRecord(doi)
    assert.ok(rec, `ledger record for ${doi}`)
    assert.equal(rec.verdict, "SUPPORTED", doi)
    assert.equal(rec.evidenceClass, "HARDWARE_REPORTED", doi)
    assert.ok(rec.backend.includes("ibm_"), doi)
    assert.ok(rec.zenodoTitle && rec.zenodoTitle.length > 20, doi)
  }
  const firstFour = VERIFIED_EVIDENCE_LEDGER.slice(0, 4).map((r) => r.doi)
  assert.deepEqual(firstFour, NEW_DOIS)
})

test("public reference proof is strictly SIMULATED and bound to the h2_qccd starter", () => {
  const ref = getReferencePublicProof(DEMO_H2_QEC_PROOF_ID)
  assert.ok(ref)
  assert.equal(ref.hardware, false)
  assert.equal(ref.evidence_class, "SIMULATED")
  assert.equal(ref.verified_status, "PREVIEW_COMPLETE")
  assert.ok(!/helios/i.test(JSON.stringify(ref)), "no Helios labels in the reference proof")
})

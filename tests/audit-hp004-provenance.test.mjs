// HP-004 / 004B publication metadata (audit 2026-12-20, audit/SCIENTIFIC_PROVENANCE_AUDIT.md).
import { test } from "node:test"
import assert from "node:assert/strict"
import { findLedgerRecord, requireLedgerRecord } from "../lib/quantum/workspace-data.ts"

test("HP-004 cites v2.1.0 (24486953) and keeps v2.0.0 (24287505) as superseded history", () => {
  const rec = requireLedgerRecord("HP-004-004B")
  assert.equal(rec.doi, "10.5281/zenodo.24486953")
  assert.equal(rec.zenodoVersion, "2.1.0")
  assert.deepEqual(rec.supersededDois, ["10.5281/zenodo.24287505"])
  assert.match(rec.zenodoTitle ?? "", /\(OSIRIS-HP-004 & HP-004B, v2\.1\)$/)
  // Old citations still resolve to the same record.
  assert.equal(findLedgerRecord("10.5281/zenodo.24287505")?.id, "HP-004-004B")
  assert.equal(findLedgerRecord("10.5281/zenodo.24486953")?.id, "HP-004-004B")
})

test("HP-004 scopes E_F > 1 ebit to ibm_fez and states ibm_marrakesh's bound", () => {
  const rec = requireLedgerRecord("HP-004-004B")
  assert.match(rec.summary, /exceeds 1 ebit on ibm_fez only/)
  assert.match(rec.summary, /Schmidt number d_S ≥ 3 on both ibm_marrakesh and ibm_fez/)
  assert.match(rec.metrics, /E_F ≥ 0\.8451 ± 0\.0080 ebits \(marrakesh\)/)
  assert.match(rec.metrics, /E_F ≥ 1\.1465 ± 0\.0086 ebits \(fez/)
  // "95% LCL 1.124" appears on neither Zenodo record page and is not reproducible from the stated
  // 1.1465 ± 0.0086 (1.96σ gives about 1.130), so it must not be shown.
  assert.doesNotMatch(rec.metrics, /1\.124/)
})

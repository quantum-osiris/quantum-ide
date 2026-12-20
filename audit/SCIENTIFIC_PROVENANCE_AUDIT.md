# Scientific provenance audit (Phase 5, part 1: HP-004 / 004B)

Checked 2026-12-20 against the public Zenodo record pages (zenodo.org/records/24486953 and /24287505), read with
a page fetch; the Zenodo REST API was not reachable from the audit machine.

## What the records say

| | 10.5281/zenodo.24287505 | 10.5281/zenodo.24486953 |
|---|---|---|
| Version | 2.0.0 | 2.1.0 |
| Published | 2026-11-16 | 2026-11-23 |
| Relations | Continues 10.5281/zenodo.24031814 | Continues 24031814; **Is new version of 10.5281/zenodo.24287505** |
| ibm_marrakesh (job dbti1fbsbsbs73cb2vu0) | SN(ρ) ≥ 3 at +50.64σ; E_F(ρ) ≥ 0.8451 ± 0.0080 ebits | F_joint = 0.6334 ± 0.0026; SN ≥ 3 at +50.64σ |
| ibm_fez (job dbtj61bnlcms73ajc380) | SN ≥ 3 at +84.45σ; E_F ≥ 1.1465 ± 0.0086 ebits > 1 at +17.13σ; 5σ lower bound 1.1035 | F_joint = 0.7307 ± 0.0027; E_F ≥ 1.1465 ± 0.0086 ebits |

The supersession claim in the directive is VERIFIED by the v2.1.0 record's own "Is new version of" relation.
Neither page shows a version list, so "latest version" beyond v2.1.0 was not checked.

## Findings

| ID | Finding | Status |
|---|---|---|
| QAL-PROV-001 | The ledger, /consulting, /about, /verify and the joint-stabilizer template cited v2.0.0 (24287505). | REMEDIATED: current DOI 24486953 v2.1.0; 24287505 kept as `supersededDois` and shown as "supersedes"; lookups by the old DOI still resolve |
| QAL-PROV-002 | Ledger summary said d_S ≥ 3 "across two independent processors and ... entanglement of formation above 1 ebit", which reads as E_F > 1 on both. The records show E_F > 1 on ibm_fez only (ibm_marrakesh 0.8451 ± 0.0080). | REMEDIATED: summary and metrics now scope each claim per processor |
| QAL-PROV-003 | Ledger metrics showed "95% LCL 1.124 ebits". That figure is on neither record page and does not follow from 1.1465 ± 0.0086 (a 1.96σ bound is about 1.130). | REMEDIATED: removed; replaced with the record's 5σ lower bound 1.1035 |
| QAL-PROV-004 | The v2.1.0 record's own title still reads "Dual-Processor Certification of ... >1-Ebit Entanglement of Formation", which carries the same ambiguity. | UNRESOLVED: only you can revise the Zenodo record; the site shows the title verbatim |
| QAL-PROV-005 | The v2.1.0 title in the ledger was assembled from three quoted segments of the page fetch, joined with spaces. | NOT_TESTED against the raw record JSON |

Evidence class and verdict stay separate in the ledger (`evidenceClass: HARDWARE_ATTESTED`, `verdict: SUPPORTED`).
A unified `EvidenceClass` / `ExperimentVerdict` taxonomy across UI, database and API (directive 5.2) is not done yet.

Tests: `tests/audit-hp004-provenance.test.mjs` (2 tests). `tests/consulting-and-helios-showcase.test.mjs` now
expects the v2.1.0 DOI on /consulting and the superseded-DOI line, because the page's cited DOI changed on
purpose (QAL-PROV-001). That is a deliberate expectation change, not a relaxation.

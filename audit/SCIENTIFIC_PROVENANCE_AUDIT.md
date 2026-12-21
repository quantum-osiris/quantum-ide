# Scientific provenance audit (Phase 5: HP-004 / 004B and the shared evidence vocabulary)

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

| QAL-PROV-006 | Publishing a public verification proof (`POST /api/verify/[dispositionId]`) set `evidence_class: HARDWARE_ATTESTED` whenever the linked run had `hardware: true`. The runs ledger sets that flag for any non-dry-run `submit`, including refused ones. No provider-signed job record was checked. Production has 0 public proofs and 0 hardware runs (read-only query 2026-12-20), so nothing was mislabelled. | REMEDIATED on branch audit/evidence-taxonomy: a hardware run is refused (409 `HARDWARE_ATTESTATION_UNAVAILABLE`) until an attestation path exists. Test in `tests/audit-evidence-taxonomy.test.mjs` |
| QAL-PROV-007 | The ledger's hardware class said `HARDWARE_ATTESTED` for hardware jobs and DOIs deposited by the author. The site does not check those jobs against IBM Quantum's job API or another provider-signed record. | REMEDIATED on branch audit/owner-decisions (owner decision 2026-12-21): the ledger value is now `HARDWARE_REPORTED`; `HARDWARE_ATTESTED` is reserved for provider-verified jobs. /verify already showed HARDWARE_REPORTED (PR #80); the /workspace heading now reads "Reported QPU Hardware Records". Tests: `tests/audit-owner-decisions.test.mjs`, `tests/dec2026-heron-ledger.test.mjs` (expectation changed on purpose) |

## Part 2: shared evidence vocabulary (directive 5.2 and Phase 7)

`lib/quantum/evidence-taxonomy.ts` defines three independent dimensions, exactly as the directive lists them:

- **EvidenceClass:** SIMULATED, MODELED, HARDWARE_REPORTED, HARDWARE_ATTESTED, INDEPENDENTLY_REPLICATED.
- **ExperimentVerdict:** SUPPORTED, PARTIALLY_SUPPORTED, NOT_SUPPORTED, NULL_RESULT, WITHDRAWN.
- **ResultLabel** (one displayed value): SIMULATOR_MEASURED, HARDWARE_MEASURED, ANALYTIC_MODEL, HEURISTIC_ESTIMATE, UNAVAILABLE.

It also carries the sentence "Cryptographic integrity shows a record was not altered. It does not establish that
the scientific claim is valid." Nothing in the module derives a verdict from a hash, signature or ledger proof.

How the existing vocabularies map (conservative: never to a stronger class than the source supports):

| Source value | Shared value | Note |
|---|---|---|
| Ledger `HARDWARE_REPORTED` (was `HARDWARE_ATTESTED` before 2026-12-21) | HARDWARE_REPORTED | QAL-PROV-007 |
| Ledger `SIMULATED_BENCHMARK` | SIMULATED | |
| Ledger `FALSIFIED_QUARANTINED` (register) | no evidence class; verdict NOT_SUPPORTED | a verdict, not an evidence source |
| Ledger verdict SUPPORTED / PARTIAL / NULL / REFUTED | SUPPORTED / PARTIALLY_SUPPORTED / NULL_RESULT / NOT_SUPPORTED | |
| Receipt `HARDWARE_VERIFIED` | HARDWARE_ATTESTED only with `hardware: true` and a verified, trusted signature; otherwise HARDWARE_REPORTED | same rule `verifyEvidenceReceipt` already uses |
| Receipt `MODELED`, `ESTIMATED`, `MIXED_ESTIMATE` | MODELED | the directive has no separate estimate class |
| Decision-matrix MEASURED / MODELED / ESTIMATED | SIMULATOR_MEASURED / ANALYTIC_MODEL / HEURISTIC_ESTIMATE | matches the matrix's own definitions |

ERRATA-KINGSTON-40Q keeps NULL_RESULT, not WITHDRAWN. Its label "ERRATA / WITHDRAWN" refers to the earlier
40-qubit claim it corrects; the re-execution itself is a null result.

What changed on the branch:

- The decision-matrix badge now reads ANALYTIC_MODEL and HEURISTIC_ESTIMATE (SIMULATOR_MEASURED was already done).
- `GET /api/osiris/public-ledger` adds `canonicalEvidenceClass`, `experimentVerdict`, `evidenceBasis` and an
  `integrity` sentence. Existing fields are unchanged.
- Proof publishing refuses hardware runs (QAL-PROV-006).

Not changed (NOT_TESTED or owner decision): the database columns and their check constraints, the CSV export's
`MEASURED` value (QAL-UX-001), and (until 2026-12-21) the ledger's own `HARDWARE_ATTESTED` value (QAL-PROV-007, since renamed).

Tests: `tests/audit-hp004-provenance.test.mjs` (2 tests). `tests/consulting-and-helios-showcase.test.mjs` now
expects the v2.1.0 DOI on /consulting and the superseded-DOI line, because the page's cited DOI changed on
purpose (QAL-PROV-001). That is a deliberate expectation change, not a relaxation.

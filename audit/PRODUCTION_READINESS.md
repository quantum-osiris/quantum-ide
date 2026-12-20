# Production readiness — Quantum Agent Lab (as of 2026-12-20)

A passing test suite is not production certification. This page lists what is verified, what is fixed but not
deployed, and what is open, with the evidence for each. Detail lives in the other `audit/` reports.

## Live on quantumagentlab.com

- PR #72 (merged `f1c4bd7`, production deployment ready 2026-12-20): Tier 2/3 commands approved only by a verified
  signed token; operator Google credentials local-only. CI on the PR: 560/561 tests (1 skipped), type check, build,
  lint with 0 errors. After deploy: home, /consulting and /verify loaded; Vercel showed no runtime errors for the
  hour after. The changed API routes were not exercised live (the audit machine's network blocks the domain).

## Merged and deployed after PR #72 (2026-12-20)

| PR | Merge | What |
|---|---|---|
| #73 | `faab848` | HP-004 cites v2.1.0; E_F > 1 ebit scoped to ibm_fez; unsourced 1.124 removed |
| #74 | `9646d0d` | Compiler/simulator and optimizer verification report (docs and scripts) |
| #76 | `f1b6944` | Simulator results labelled `SIMULATOR_MEASURED`, not `MEASURED` |
| #75 | `2019416` | MCP workspace tools fail closed without an owner id; `OSIRIS_MCP_OWNER_ID` set in Vercel (all three targets) before the deploy. A live call through the connector was not made by the audit. |

## Fixed in open draft PRs (not deployed)

| Branch | What | Owner action first |
|---|---|---|
| audit/dynamic-circuits | Dynamic-circuit verification (78/78); copied-bit branches fire and export (QAL-COMP-003); conditional measurements refused (QAL-COMP-004) | none; the multi-round template's `qasmSha256` changes |

## Open, needs a decision or access only the owner has

| Item | Ref |
|---|---|
| Remove unused production secrets; keep service-role and provider keys out of Preview/Development; give Preview its own database | QAL-SEC-004 |
| Apply (after testing off production) the admin-to-owner RLS fix | QAL-SEC-003 |
| Turn on leaked-password protection in Supabase Auth | QAL-SEC-007 |
| `httpOnly` session cookies (needs moving browser data access server-side) | QAL-SEC-005 |
| Vault: managed KMS, key versioning, ciphertext bound to org/provider, restrict ciphertext reads to admins | QAL-SEC-006 |
| Emit full-precision angles in the engine's QASM (changes `qasmSha256` of existing circuits) | QAL-COMP-001 |
| Label or replace the dynamic-circuit count key ("last measured value per qubit", not final state; changes `outputSha256`) | QAL-COMP-002 |
| MCP per-client credentials | QAL-AGT-002 |
| Revise the Zenodo v2.1.0 title wording ("Dual-Processor … >1-Ebit") | QAL-PROV-004 |
| Rename the internal `MEASURED` evidence value in CSV/API output (UI badge fixed here) | QAL-UX-001 |
| Homepage heading still names a "QCCD trapped-ion" model column after the Dec 19 repositioning | QAL-UX-002 |

## Open, smaller code fixes not yet made

QAL-SEC-008 (quota consumed before the approval gate), QAL-SEC-009 (mint-pr doc/code mismatch), QAL-AGT-003
(service-key writes trust `workspaceId`), QAL-AGT-004 (removed creators keep org visibility).

## Not tested

Dependency advisories (`pnpm audit` needs an install); OAuth/PKCE, SAML and webhook signature paths; dynamic
circuits and noise channels; load/abuse of unauthenticated compute endpoints; preview deployment protection;
prompt injection against the Copilot; the osiris-cli local capsule handler; the second Vercel project
(team osiris-ef51) that also builds previews of this repository.

## Directive coverage

| Phase | Report | State |
|---|---|---|
| 1 Discovery | ARCHITECTURE_AUDIT, DEPENDENCY_INVENTORY, EXECUTION_BOUNDARY_MAP | done |
| 2 Security | SECURITY_FINDINGS | done for the areas listed there |
| 3 Hardware governance | SECURITY_FINDINGS (QAL-HW-001, QAL-SEC-001) | done |
| 4 Compiler | QUANTUM_COMPILER_VERIFICATION | unitary and optimizer done; dynamic circuits open |
| 5 Provenance | SCIENTIFIC_PROVENANCE_AUDIT | HP-004 done; unified evidence/verdict taxonomy open |
| 6 Agents | AGENT_GOVERNANCE_AUDIT | done for the areas listed there |
| 7 UX | this page (QAL-UX-001, -002) | label fix only; navigation pathways not started |
| 8 Testing | REGRESSION_RESULTS | per PR |
| 10 Summary | REMEDIATION_SUMMARY | slice 1; this page covers the rest |

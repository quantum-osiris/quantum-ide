# Remediation summary

Slice 1 (sign-in, tenant isolation, keys, hardware gate) — branch `audit/security-slice-1`, draft PR.

Changed:
- `lib/osiris/approval-gate.ts` (new): Tier ≥ 2 approval only by a verified signed token; fails closed without a secret.
- `app/api/osiris/cli/route.ts`: uses the gate; `approvedByHuman` no longer authorizes or records approval.
- `lib/osiris/server-credential-gate.ts` (new) and `app/api/osiris/integrations/google-readonly/route.ts`:
  operator Google credentials usable only by local requests on non-Vercel servers.
- `tests/audit-security-slice1.test.mjs` (new): 7 regression tests.
- `audit/proposed-migrations/20261220000001_org_member_role_guard.sql`: proposed RLS fix, not applied, not tested.

Not changed (needs the owner's decision or access): Vercel environment scoping and unused secrets (QAL-SEC-004),
httpOnly session cookies (QAL-SEC-005), vault KMS/AAD redesign (QAL-SEC-006), leaked-password protection
(QAL-SEC-007), applying the member-role migration (QAL-SEC-003).

Nothing was merged, deployed, or written to production. Reports still to come: compiler verification, scientific
provenance, agent governance, production readiness.

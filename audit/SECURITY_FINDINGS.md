# Security findings — Quantum Agent Lab (quantum-ide)

Audit slice 1 of the 2026-12-20 directive: authentication, tenant isolation, credential handling and the
hardware-run gate. Later slices (compiler verification, provenance, agent governance, UX) are not covered here.

- Baseline commit: `6bd627b5ad3852387f8e8634199cf694175afe62` (main, merge of PR #71), clean tree.
- Branch: `audit/security-slice-1`.
- Method: static reading of the code at that commit; read-only catalog queries and the Supabase security
  advisor against the production Supabase project (`eirdsaeutzkzepibnfxf`, confirmed as production by the
  plain-text `SUPABASE_URL` value in the Vercel project); Vercel environment variable **names and targets**
  only (no values decrypted or printed). No writes to production, no destructive tests, no deployments.
- Status vocabulary: CONFIRMED, REMEDIATED, VERIFIED, UNRESOLVED, NOT_REPRODUCIBLE, NOT_TESTED.
  REMEDIATED means a fix and a regression test exist on this branch; VERIFIED would additionally need CI on the
  PR plus a deployed check, which has not happened.

## Summary

| ID | Severity | Component | Status |
|---|---|---|---|
| QAL-SEC-001 | High | `/api/osiris/cli` Tier 2/3 approval gate | REMEDIATED |
| QAL-SEC-002 | High (latent) | `/api/osiris/integrations/google-readonly` | REMEDIATED |
| QAL-SEC-003 | Medium | RLS on `organization_members` | CONFIRMED (fix proposed, not applied) |
| QAL-SEC-004 | Medium | Vercel environment scoping | CONFIRMED / UNRESOLVED (owner action) |
| QAL-SEC-005 | Medium | Session cookie `httpOnly: false` | CONFIRMED / UNRESOLVED (design decision) |
| QAL-SEC-006 | Low–Medium | BYOK vault design | CONFIRMED / UNRESOLVED (design decision) |
| QAL-SEC-007 | Low | Supabase Auth leaked-password protection off | CONFIRMED / UNRESOLVED (owner setting) |
| QAL-SEC-008 | Low | Quota consumed before the approval gate | CONFIRMED / UNRESOLVED |
| QAL-SEC-009 | Low | `/api/integrations/zenodo/mint-pr` doc/code mismatch | CONFIRMED / UNRESOLVED |
| QAL-SEC-010 | Info | Shared production database with another app | CONFIRMED / NOT_TESTED |
| QAL-SEC-011 | Info | Unauthenticated public compute endpoints | NOT_TESTED |
| QAL-HW-001 | — | Workbench `hardware=true (CLI)` checkbox | Invariant holds on the site (code reading) |

---

## QAL-SEC-001 — Browser flag `approvedByHuman` approved Tier 2/3 commands when no signing secret was set

- **Severity:** High. **Affected:** `app/api/osiris/cli/route.ts` (POST), Tier 2 (`init`, `plan`, `verify`) and
  Tier 3 (`submit`, `agent-council`) commands.
- **Evidence:** the gate read `else if (hmacSecret || !approvedByHuman) { refuse }`. With
  `OSIRIS_APPROVAL_HMAC_SECRET` unset, a request body carrying `"approvedByHuman": true` passed the gate, and
  `effectiveApproved = approvedByHuman || tokenVerified` recorded the caller as the approver.
  In Vercel, `OSIRIS_APPROVAL_HMAC_SECRET` exists for the **Production** target only; Preview and Development
  deployments do not have it, and all three targets point at the production Supabase project.
- **Exposure observed today:** Production has the secret, so production was not affected by this path.
  Tier 3 also requires an owner/admin/operator role. `OSIRIS_CLI_WORKER_URL` is not set in Vercel and the
  in-repo worker (`worker/osiris_cli_worker.py`) accepts only `sim`, so no path to physical hardware from the
  site was found. Whether Preview deployments are reachable without Vercel deployment protection was NOT_TESTED.
- **Reproduction (no live test run):** POST `/api/osiris/cli` as an org owner on a deployment without the
  secret, with `command: {cmd: "plan", ...}` and `approvedByHuman: true`, no `approvalToken`.
- **Root cause:** a client-supplied boolean treated as an authorization input in a fallback branch.
- **Correction:** new pure gate `lib/osiris/approval-gate.ts`. Tier ≥ 2 is approved only by a verified,
  server-signed, single-use token. No secret → 503 `APPROVAL_SIGNING_UNCONFIGURED`; secret but no token → 409
  `APPROVAL_TOKEN_REQUIRED`. `approvedByHuman` is accepted on the wire (the Copilot panel still sends it) and
  ignored. `effectiveApproved` is now the verified token only, with a second fail-closed check after
  verification.
- **Behaviour change:** on Preview/Development, Tier ≥ 2 commands now refuse (they already could not obtain a
  token, since `/api/osiris/approvals` returns 503 without the secret).
- **Validation:** `tests/audit-security-slice1.test.mjs` (4 tests for this finding). The route-level test fails
  on the baseline route and passes on this branch (run locally).
- **Status:** REMEDIATED.

## QAL-SEC-002 — Unauthenticated Google read-only route could lend the operator's Google credentials

- **Severity:** High if `GOOGLE_*` credentials are ever configured on a public server; latent today.
- **Affected:** `app/api/osiris/integrations/google-readonly/route.ts` (POST). It has no sign-in check and no
  loopback check. When the caller sent no token, it fell back to `GOOGLE_REFRESH_TOKEN` /
  `GOOGLE_CLIENT_SECRET` / `GOOGLE_ACCESS_TOKEN` from the server environment and listed or imported Drive files
  with them.
- **Exposure observed today:** none of those variables is set in the Vercel project, so production was not
  exploitable at the time of the audit.
- **Root cause:** a local-development convenience (operator credentials) on a route that is also public.
- **Correction:** `lib/osiris/server-credential-gate.ts` → `mayUseOperatorCredentials()`: refuses on `VERCEL=1`
  and for any non-loopback Host or cross-origin request (reuses `checkLocalOrigin`). The route uses the operator
  credentials only when the gate allows; otherwise callers must bring their own token, as before.
- **Validation:** 3 tests in `tests/audit-security-slice1.test.mjs`; the route test fails on baseline.
- **Status:** REMEDIATED.

## QAL-SEC-003 — Admins can make themselves owner or remove owners

- **Severity:** Medium (privilege escalation inside one tenant).
- **Evidence (live catalog, read-only):** policy `members_manage` on `public.organization_members`, `FOR ALL`,
  `USING/WITH CHECK has_org_role(org_id, ['owner','admin'])`. Nothing restricts the `role` value or the target row,
  so an admin can `UPDATE ... SET role = 'owner'` on their own row, or delete an owner.
- **Correction (proposed, not applied):** `audit/proposed-migrations/20261220000001_org_member_role_guard.sql`
  splits the policy: owners manage all rows; admins only non-owner rows and cannot assign `owner`. Kept outside
  `supabase/migrations` so no integration applies it on merge.
- **Validation:** NOT_TESTED. It needs a non-production database (Supabase branch or local Postgres) with two test
  users. No production write was made.
- **Status:** CONFIRMED.

## QAL-SEC-004 — Environment scoping: unneeded high-privilege secrets and production data in preview

- **Evidence (Vercel names/targets only):**
  - Present in Production and not referenced anywhere in the code: `SUPABASE_ACCESS_TOKEN` (Supabase management
    token), a misspelled duplicate `SUPABASE_ACCCESS_TOKEN`, `TAILSCALE_ACCESS_TOKEN`, `SUPABASE_JWT_SECRET`,
    `POSTGRES_*` (likely added by the Vercel–Supabase integration).
  - `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `OSIRIS_MCP_SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`,
    `ZENODO_*`, `MISTRAL_API_KEY` are also on the Preview and Development targets, and every target's
    `SUPABASE_URL` is the production project. A preview build or `vercel env pull` therefore carries production
    service-role access.
- **Impact:** any server-side bug (SSRF, log leak, dependency compromise) exposes more than the app needs.
- **Correction:** owner action in Vercel (remove unused variables; scope service-role and provider keys to
  Production; give Preview its own Supabase branch or project). Not done by the audit: it changes production
  configuration. Rotation of keys already exposed in chat is tracked separately.
- **Status:** CONFIRMED, UNRESOLVED.

## QAL-SEC-005 — Supabase session cookies are readable by page scripts

- `lib/osiris-hosted-workspace/config.ts` sets `httpOnly: false` (documented: the browser Supabase client reads
  the session from `document.cookie`). Any XSS would read the session. `sameSite: lax`, `secure` in production.
- **Status:** CONFIRMED, UNRESOLVED (design decision; moving browser data access behind server routes would allow
  `httpOnly`).

## QAL-SEC-006 — BYOK vault design gaps

- `lib/osiris/vault-crypto.ts`: AES-256-GCM, random 96-bit IV, auth tag checked — sound primitives.
- Gaps: one static `OSIRIS_VAULT_MASTER_KEY` in the environment (not a managed KMS, no key versioning for
  rotation); no associated data binding a ciphertext to its `org_id`/provider, so a ciphertext copied to another
  row still decrypts; the live policy `provider_secrets_member_select` lets every org member, at any role, select
  provider-secret rows including the ciphertext columns (row-level policy; column grants not checked).
- Checked and fine: `GET /api/osiris/integrations` selects metadata and `key_fingerprint` only, never ciphertext
  or plaintext.
- **Status:** CONFIRMED, UNRESOLVED (needs a decision on KMS and a migration with dual-read for existing rows).

## QAL-SEC-007 — Leaked-password protection disabled

- Supabase security advisor, production project: `auth_leaked_password_protection` WARN.
- **Status:** CONFIRMED, UNRESOLVED (owner toggle in Supabase Auth settings).

## QAL-SEC-008 — Quota is consumed before the approval gate

- In `/api/osiris/cli`, `consume_org_quota` runs before the Tier 2/3 approval check, so a refused request still
  uses shots from the monthly quota. **Status:** CONFIRMED, UNRESOLVED (small reorder; left for a focused PR).

## QAL-SEC-009 — `mint-pr` says its token is bound to the PR and commit; it is a static shared secret

- `app/api/integrations/zenodo/mint-pr/route.ts` documents a hash binding of `{command, prNumber, commitSha}` but
  compares the token to `OSIRIS_ZENODO_PUBLISH_TOKEN` directly. The route publishes nothing (returns a disposition).
  **Status:** CONFIRMED, UNRESOLVED.

## QAL-SEC-010 — Production database shared with another application

- The production Supabase project also holds `family_*` tables and 14 `family_*` SECURITY DEFINER functions
  executable by any signed-in user. Those were not reviewed. A flaw there affects the same database.
  **Status:** CONFIRMED (presence), NOT_TESTED (behaviour).

## QAL-SEC-011 — Unauthenticated compute endpoints

- `/api/quantum/run`, `/api/osiris/tasks`, `/api/osiris/substrate/dispatch` run the TypeScript simulator for
  anonymous callers, with input size and qubit/shot limits but no rate limiting. **Status:** NOT_TESTED (no load
  test against production, by design).

## QAL-HW-001 — The workbench `hardware=true (CLI)` checkbox (Phase 3 invariant)

Traced from `components/workbench/osiris-ide-workbench.tsx`:

1. The checkbox sets React state `hardwareRequested` and the UI tier label only.
2. It is passed to `run-in-cli-modal.tsx`, which builds an **unsigned** `osiris.execution-capsule.v1` in the
   browser and sends it only to the user's own machine at `http://127.0.0.1:8788` (the local osiris-cli reference
   handler). The modal states that handler refuses `hardware=true` without a local Ed25519 countersignature;
   that handler lives in osiris-cli and was NOT_TESTED here.
3. "Run on worker" posts to `/api/osiris/cli` with `cmd: "sim"` regardless of the checkbox.
4. `/api/dnalang-quantum/submit` refuses `execution_mode: "hardware"` outright.

Conclusion: on the website's servers the checkbox grants nothing. The one place where a browser flag could
authorize a privileged command was `approvedByHuman` (QAL-SEC-001), now removed as an authorization input.

## Checked and found sound (code reading; live where stated)

- No public table has RLS disabled (live catalog). 36 tables in migrations all enable RLS.
- `is_org_member`, `has_org_role`, `consume_org_quota`, `match_workspace_embeddings`, `increment_marketplace_fork`
  check `auth.uid()` and membership inside the function (live definitions for the first three).
- The signed-in routes read in this slice (`/api/osiris/cli`, `/api/osiris/approvals`, `/api/osiris/integrations`)
  derive the user from `supabase.auth.getUser()` and resolve organisation access through RLS-scoped queries or a
  membership lookup, not from the browser's `orgId` alone. The other 28 signed-in routes were flagged by the
  inventory as calling an auth helper but were not read line by line (NOT_TESTED).
- Local workbench routes (`/api/osiris/workbench/*`, `/api/mission`, `/api/osiris/agents/task`, code-runs) refuse
  on Vercel and require a loopback Host and same-origin (`lib/osiris/workbench.ts`, `local-origin.ts`).
- `/api/osiris/auth/sso-lookup` uses the service key but returns only `{ssoEnforced, domain}` (no rate limit).
- Not covered yet: OAuth/PKCE and callback validation, SAML, webhook signature checks, the MCP token check.

# OSIRIS RC1 — Database Security Validation & Migration Impact Assessment

**Platform:** Quantum Agent Lab — DNA::}{::LANG // OSIRIS  
**Staged Migrations:**
- [20261130000001_revoke_anon_rpc_execute.sql](file:///home/osiris/src/quantum-osiris/quantum-ide/supabase/migrations/20261130000001_revoke_anon_rpc_execute.sql) (SHA-256: `ded2b09aa6c4677a9bae0a27a64354b4141936816988cf3924ff7cf2272a2b02`)
- [20261130000002_dual_substrate_nodes_and_capsules.sql](file:///home/osiris/src/quantum-osiris/quantum-ide/supabase/migrations/20261130000002_dual_substrate_nodes_and_capsules.sql) (SHA-256: `9fe94512a57bfa0d627bd88c96d782ffbdbe56f6be1022df6c1870a6686c9d35`)

---

## 1. Database Validation Status & Environment Honesty Matrix

> [!IMPORTANT]
> Per the RC1 Release Acceptance Rule, the TypeScript privilege and RLS simulator ([rls-privilege-verifier.ts](file:///home/osiris/src/quantum-osiris/quantum-ide/lib/osiris/rls-privilege-verifier.ts)) is classified as `SIMULATED` / `UNIT_TESTED` and is **not** a substitute for live PostgreSQL database engine execution. Because neither a local PostgreSQL server (`postgres`, `pg_ctl`, `initdb`, `psql`), Docker/Podman, nor the `supabase` CLI is installed on this WSL2 host, and network access to the remote Supabase project (`https://*.supabase.co`) is gated during local RC1 validation, live PostgreSQL engine execution is honestly classified as `BLOCKED`.

| Validation Requirement | Status Label | Verification Method & Findings |
|---|---|---|
| **Static Audit of Complete 12-File Migration History (`20261116145612` .. `20261130000002`)** | `UNIT_TESTED` | Parsed and verified in `tests/dual-substrate-convergence.test.mjs` (`ITERATION-2-SECURITY`). |
| **`SECURITY DEFINER` Function Bodies, Grants & `search_path`** | `UNIT_TESTED` | Inspected exact SQL definitions of `is_org_member(uuid)`, `has_org_role(uuid, text[])`, and `consume_org_quota(uuid, integer, integer, integer)`. All three set `security definer set search_path = public`. |
| **Anonymous RPC Denial (`anon`, `PUBLIC`)** | `SIMULATED` | `20261130000001_revoke_anon_rpc_execute.sql` explicitly revokes `ALL` on exact signatures from `PUBLIC` and `anon`, granting `EXECUTE` only to `authenticated` and `service_role`. Live PostgreSQL role execution: `BLOCKED` (no local `postgres` / `psql` binary installed). |
| **Authenticated Legitimate Workflows & Dependent RLS Policies** | `SIMULATED` | Verified all 38 RLS policies calling `is_org_member` / `has_org_role` across `20261121000001`..`20261121000007`. Zero `to anon` policies depend on these functions; all specify `to authenticated`. |
| **Cross-Tenant Isolation & Organization Membership** | `SIMULATED` | Tested in `rls-privilege-verifier.ts` + `DualSubstrateCoordinator` (`USER_A` vs `USER_B` org/workspace boundary enforcement). Live PostgreSQL role test: `BLOCKED`. |
| **Device Ownership, Pairing Authorization & Capability Expiration** | `UNIT_TESTED` | Schema & RLS policies defined in `20261130000002_dual_substrate_nodes_and_capsules.sql` (`osiris_nodes`, `osiris_node_pairings`); enforced in `lib/osiris/dual-substrate.ts`. |
| **Device Revocation & Replay Rejection** | `UNIT_TESTED` | `osiris_nodes.status = 'REVOKED'` + `revoked_at` column; `DualSubstrateCoordinator.revokeNode` immediately blocks execution and invalidates pairings. |
| **Receipt Immutability (`osiris_execution_receipts`)** | `IMPLEMENTED` | `osiris_execution_receipts` has `SELECT` and `INSERT` RLS policies for `authenticated` org members, and **zero** `UPDATE` or `DELETE` policies for `authenticated` or `anon`, making receipts append-only under RLS. Live DB verify: `BLOCKED`. |
| **Concurrent Job Reservation & Idempotency (`osiris_execution_capsules`)** | `UNIT_TESTED` | `osiris_execution_capsules` enforces `UNIQUE (org_id, idempotency_key)` and `capsule_sha256` primary key; duplicate reconnect sync verified idempotent in `tests/dual-substrate-convergence.test.mjs`. |
| **Quota Enforcement (`consume_org_quota`)** | `SIMULATED` | `consume_org_quota(uuid, integer, integer, integer)` uses `FOR UPDATE` row locking on `osiris_org_quotas` and checks `auth.uid()` membership via `is_org_member(p_org_id)`. |

---

## 2. `SECURITY DEFINER` Function & Dependent Policy Audit

| Function Signature | Declared In | Security & `search_path` | Root-Cause Defect in Original Migration | Remediation in `20261130000001_revoke_anon_rpc_execute.sql` |
|---|---|---|---|---|
| `public.is_org_member(uuid)` | `20261121000001_osiris_multitenant_rls.sql:87` | `SECURITY DEFINER SET search_path = public` | Missing `REVOKE ALL ... FROM PUBLIC, anon` (inherited Supabase default `public` schema `EXECUTE` grant for `anon`) | `REVOKE ALL ON FUNCTION public.is_org_member(uuid) FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role;` |
| `public.has_org_role(uuid, text[])` | `20261121000001_osiris_multitenant_rls.sql:99` | `SECURITY DEFINER SET search_path = public` | Missing `REVOKE ALL ... FROM PUBLIC, anon` | `REVOKE ALL ON FUNCTION public.has_org_role(uuid, text[]) FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role;` |
| `public.consume_org_quota(uuid, integer, integer, integer)` | `20261121000002_osiris_sprint2_vault_quota_verified.sql:92` | `SECURITY DEFINER SET search_path = public` | `REVOKE ALL ... FROM public` omitted explicit `anon` revocation | `REVOKE ALL ON FUNCTION public.consume_org_quota(uuid, integer, integer, integer) FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role;` |

---

## 3. Production Migration Impact Assessment, Backup Requirements & Recovery Plan

### Impact Assessment
1. **`20261130000001_revoke_anon_rpc_execute.sql`**:
   - **Locking Impact:** Metadata-only ACL update (`REVOKE` / `GRANT` on 3 functions). Zero table rewrites, zero row locks, sub-millisecond execution.
   - **Application Impact:** Blocks unauthenticated PostgREST `/rest/v1/rpc/{is_org_member,has_org_role,consume_org_quota}` probing. Zero impact on authenticated sessions or existing `to authenticated` RLS policies.
2. **`20261130000002_dual_substrate_nodes_and_capsules.sql`**:
   - **Locking Impact:** Strictly additive DDL (`CREATE TABLE IF NOT EXISTS` for `osiris_nodes`, `osiris_node_pairings`, `osiris_execution_capsules`, `osiris_execution_receipts`, indexes, and RLS policies). Zero changes to existing production tables.

### Pre-Migration Backup Requirements (Before Human-Authorized Application)
1. Trigger an on-demand Supabase logical backup / point-in-time snapshot (`pg_dump --format=custom --schema=public` + `pg_catalog.pg_proc` ACL snapshot).
2. Execute the migrations against a temporary Supabase branch or disposable PostgreSQL 15+ instance and run the SQL role verification script below before applying to production:
   ```sql
   BEGIN;
   SET LOCAL ROLE anon;
   -- Must fail with: permission denied for function consume_org_quota / is_org_member / has_org_role
   SELECT public.is_org_member('11111111-1111-4111-8111-111111111111'::uuid);
   ROLLBACK;
   ```

### Reviewed Rollback & Recovery Procedure
- **Rollback for `20261130000002_dual_substrate_nodes_and_capsules.sql`** (only if required before dual-substrate data is live):
  ```sql
  DROP TABLE IF EXISTS public.osiris_execution_receipts;
  DROP TABLE IF EXISTS public.osiris_execution_capsules;
  DROP TABLE IF EXISTS public.osiris_node_pairings;
  DROP TABLE IF EXISTS public.osiris_nodes;
  ```
- **Rollback for `20261130000001_revoke_anon_rpc_execute.sql`**: Not recommended (security hardening), unless restoring from full schema snapshot.
- **Stop Gate:** Live production database application has **not** been executed.

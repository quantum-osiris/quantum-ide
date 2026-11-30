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

---

## Windows Host Orchestration & Physical Fold 8 Operational Recovery Addendum (2026-11-30T20:30:00Z)

> **See Full Authoritative Report:** [`WINDOWS_HOST_RECOVERY_REPORT.md`](./WINDOWS_HOST_RECOVERY_REPORT.md)

1. **Authoritative Windows + WSL2 Hardware & Memory Gate (`INTEGRATION_TESTED`):**
   - Windows 11 Build `26200`, Intel Core Ultra 9 290HX Plus (`24` cores), `15.43 GiB` physical RAM, NVIDIA GeForce RTX 5070 Ti Laptop GPU (`12,227 MiB` VRAM, driver `592.15`), `800.36 GB` free on `C:`.
   - `C:\Users\osiri\.wslconfig` (`memory=14GB`, `swap=16GB`, `autoMemoryReclaim=gradual`) is active in WSL2 (`MemTotal: 14,310,352 kB` = **`13.65 GiB >= 12.0 GiB`**, `MemAvailable: 13,227,836 kB` = `12.61 GiB`, `SwapTotal: 16.00 GiB`), clearing the Step 1 `OSIRIS-VOICE-1` memory gate without disrupting active WSL2 sessions.
2. **Isolated PostgreSQL 16 Container Validation via Docker Desktop (`INTEGRATION_TESTED`):**
   - Started Windows Docker Desktop `4.100.1` (`Engine 29.9.3`), ran disposable container `osiris-rc1-pg` (`public.ecr.aws/docker/library/postgres:16-alpine`), applied all 12 migrations through `20261130000001_revoke_anon_rpc_execute.sql` and `20261130000002_dual_substrate_nodes_and_capsules.sql`, and verified all **14/14** role-switching (`anon`, `authenticated`, `service_role`), RLS, negative quota, `SELECT ... FOR UPDATE` concurrency (`TX1|t|6500|10000`, `TX2|f|6500|10000`), device revocation, and receipt immutability checks.
3. **Physical Samsung Galaxy Z Fold 8 (`RFGLA2L296N` / `SM-F971U1`) Verification (`HARDWARE_VERIFIED`):**
   - Verified Windows Android Studio JBR (`OpenJDK 21.0.8`), `kotlinc.bat`, and Android SDK 37 (`platforms/android-37.0/android.jar`).
   - `osiris-edge-bridge` (`0b45b101`): `71/71` JVM checks passed; `compiled OK (29 classes)` against SDK 37.
   - `osiris-android` (`c6ffe6a5`): `12/12` JVM keyboard & privacy hardening checks passed (`AT-IME-01..07`, `AT-PERF-03`, `in_process_window_flag_secure`, `no_personalized_learning`, `sensitive_autofill_hint`, explicit `submitSelectedTextForProcessing` & `insertExplicitlySelectedResult`).
   - On physical Fold 8 (`RFGLA2L296N`), `org.osiris.android/.keyboard.ime.OsirisSmartKeyboardService` is registered and enabled, `MainScreenTest` instrumentation passed (`OK (1 test)` in `1.127s`), cold (`32,744.9 ms`) vs warm (`13,654.4 ms`) `qwen2.5-coder:7b` (`dae161e27b0e90dd...`) latency was measured, and a live signed warm `/v1/chat/completions` round trip (`12,879.4 ms`) returned genuine `"READY"` model output attested at device ledger row `11` (`head_hash: 64eb8cefeb3fd469f92195dd69dc41f280c2b0ba423eae396b77ab4e4cb2b4c6`).
   - Original APK signing keystores (`com.osiris.edge.bridge` cert SHA-256 `94b33f7cb98c709205b4ae5a86a7bf8d10e09f57377f528e40efadf1a8152f5a`, `org.osiris.android` cert `f78a180e`) were confirmed absent on disk (`SIGNING_KEY_UNAVAILABLE`); installed apps and ledger data were preserved intact.
4. **Python & TypeScript 6-Dimension Evidence Verifier Parity (`INTEGRATION_TESTED`):**
   - Both Python (`osiris verify-receipt` and `worker/osiris_receipt_verifier.py`) and TypeScript (`verifyEvidenceReceiptBundle`) consume the same trust policy (`trusted_signers.json`) and append-only ledger (`capsule_ledger.jsonl` + checkpoint) and match across all 6 dimensions (`INTEGRITY_VERIFIED`, `SIGNATURE_VALID`, `SIGNER_TRUSTED`, `INCLUDED_VERIFIED`, `SIMULATED`, `SIMULATION_ONLY`) and all 6 regression scenarios (`trusted`, `untrusted`, `revoked`, `missing-ledger`, `tampered`, `truncated-ledger`).


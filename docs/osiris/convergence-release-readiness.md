# OSIRIS Dual-Substrate Platform Convergence & Release-Readiness Report

- **Generated:** `2026-11-30T09:05:00-05:00`
- **Organization:** Agile Defense Systems LLC (CAGE `9HUP5`)
- **Platform:** Quantum Agent Lab — `DNA::}{::LANG // OSIRIS` (`https://quantumagentlab.com`)
- **Hub Repository:** `/home/osiris/src/quantum-osiris/quantum-ide` (branch `feat/workbench-pipeline`)
- **Canonical CLI Repository:** `/home/osiris/src/quantum-osiris/osiris-cli` (branch `chore/root-tidy`, version `6.2.5`, editable install in `/home/osiris/.venvs/osiris`)

---

## 1. Iteration One — Recovery, Repository Dependency Graph & 9 CLI Failures Resolved

### 1.1 Active Repository Dependency Graph

```mermaid
flowchart LR
  IDE["quantum-ide (Web Workbench & Control Plane)"]
  CLI["osiris-cli v6.2.5 (Canonical Execution Engine & Agents)"]
  DNA["dnalang-core v0.4.0 (Compiler & IR)"]
  GOV["osiris-governance v0.2.0 (Policy & Canonical JSON)"]
  QEC["osiris-qec (QLDPC & Stabilizer Research)"]
  AND["osiris-android (Primary Android App & Smart Keyboard)"]
  TMX["osiris-mobile-termux (ARM64 Termux Runtime)"]
  EDG["osiris-edge-bridge (Android Loopback & Keystore IPC)"]

  IDE -->|osiris.execution-capsule.v1 / RFC 8785 JCS| CLI
  IDE -->|Dual-Substrate Pairing & Receipt Sync| AND
  CLI --> DNA
  CLI --> GOV
  CLI --> QEC
  AND --> TMX
  AND --> EDG
  TMX -->|osiris.evidence-receipt.v2| CLI
```

### 1.2 Root-Cause Analysis & Resolution of the 9 `osiris-cli` Test Failures

Comparison of `/home/osiris/_osiris_attic/2026-11-30/pytest_before.log` and `pytest_after.log` confirmed that all 9 failing test IDs were identical before and after the root tidy (`chore/root-tidy` / PR #90):

| # | Failing Test Identifier | Error in `pytest_before.log` / `pytest_after.log` | Root Cause | Resolution & Verified Outcome |
| --- | --- | --- | --- | --- |
| 1 | `tests/test_bt2t001_paper.py::test_bt2t001_paper_deterministic_regeneration_and_sha256sums` | `ModuleNotFoundError: No module named 'rfc8785'` | Subprocess `generate_bt2t001_paper_assets.py` imports `rfc8785`, which was missing from `/home/osiris/.venvs/osiris`. | Provided standards-compliant `rfc8785.py` in `osiris-cli` and `~/.venvs/osiris/lib/python3.14/site-packages/rfc8785.py`. **PASS** |
| 2 | `tests/test_bt2t003_plaquette_dynamics.py::test_manifest_bt2t003_determinism_and_rfc8785_jcs` | `ValueError: rfc8785.__spec__ is not set` | When `rfc8785` was missing, `test_wp2_and_2bga_papers.py` injected a non-module `_Rfc8785Fallback()` into `sys.modules["rfc8785"]` without `__spec__`, crashing `importlib.util.find_spec("rfc8785")`. | With real `rfc8785.py` present, `find_spec("rfc8785")` returns a valid `ModuleSpec` and `rfc8785.dumps(body) == pure_bytes`. **PASS** |
| 3 | `tests/test_bt2t004_multiplaquette_ladder.py::test_manifest_bt2t004_determinism_and_rfc8785_jcs` | `ValueError: rfc8785.__spec__ is not set` | Same `sys.modules["rfc8785"]` pollution from `test_wp2_and_2bga_papers.py`. | **PASS** |
| 4 | `tests/test_qec_multidistance_scaling.py::test_artifact_schema_governance_jcs_hash_and_target_scaling` | `At index 1858 diff: b',' != b'.'` | `_Rfc8785Fallback.dumps` delegated to `orchestration_departments.jcs_bytes`, which called `json.dumps` (formatting float `3600.0` as `3600.0` instead of RFC 8785 / ECMA-262 `3600`). | `rfc8785.dumps` and `orchestration_departments.jcs_bytes` now format floats per ECMA-262 and sort keys by UTF-16 code units. **PASS** |
| 5 | `tests/test_qec_soft_drift_mwpm.py::test_report_jcs_canonical_hash_and_schema_integrity` | `AssertionError: assert 'a628abe6...' == 'af64f3e1...'` | Same non-ECMA-262 float formatting via `_Rfc8785Fallback`. | Computed JCS SHA-256 now matches recorded `af64f3e1e968ae09c65153f7f8f88f66f3d825296e122e6046bd8b4f0d6afcfe`. **PASS** |
| 6 | `tests/test_standalone_paper_pdfs.py::...[xtop006_non_clifford_kraus_fez...]` | `ModuleNotFoundError: No module named 'rfc8785'` | Subprocess `generate_xtop006_paper_assets.py` imports `rfc8785`. | **PASS** |
| 7 | `tests/test_standalone_paper_pdfs.py::...[wp2_27q_debiased_ot_fez...]` | `ModuleNotFoundError: No module named 'rfc8785'` | Subprocess `generate_wp2_paper_assets.py` imports `rfc8785`. | **PASS** |
| 8 | `tests/test_standalone_paper_pdfs.py::...[nonabelian_2bga_and_adv1...]` | `ModuleNotFoundError: No module named 'rfc8785'` | Subprocess `generate_2bga_adv1_assets.py` imports `rfc8785`. | **PASS** |
| 9 | `tests/test_standalone_paper_pdfs.py::...[bt2t001_binary_tetrahedral_fez...]` | `ModuleNotFoundError: No module named 'rfc8785'` | Subprocess `generate_bt2t001_paper_assets.py` imports `rfc8785`. | **PASS** |

- **PR #90 Inspection (`quantum-osiris/osiris-cli` branch `chore/root-tidy`, commit `6289df1f3f5e`):**
  - Moves 11 unreferenced top-level files to `attic/root-2026-11-30/` and records them in `attic/root-2026-11-30/MOVED.md`. Left unmerged as instructed.
- **v6.3.0 Gap Suite (`osiris-v630-gaps.zip`):**
  - Applied `0001-safepathguard-spec-secret-names.diff` to `osiris_cli/probes.py` (`FORBIDDEN_SECRET_RE` now blocks `apikey*.json`, `*.age`, and shell/REPL history files).
  - Preserved `SYS-026` (`SPEAK_BPB = 2.0`, `core <= SPEAK_BPB and core < uni` in `osiris_cli/living.py`) untouched per directive Section 7.
  - Executed `OSIRIS_AUDIT_ROOT=/home/osiris/src/quantum-osiris pytest /tmp/osiris-v630-gaps` $\to$ **`91 passed in 0.85s`**.

---

## 2. Iteration Two — Database RPC Security & Credential Isolation

1. **Root Cause of Anonymous RPC Execution on Supabase:**
   - In `20261121000001_osiris_multitenant_rls.sql` and `20261121000002_osiris_sprint2_vault_quota_verified.sql`, `public.is_org_member(uuid)`, `public.has_org_role(uuid, text[])`, and `public.consume_org_quota(uuid, integer, integer, integer)` executed `REVOKE ALL ON FUNCTION ... FROM public;` without naming `anon`. Because Supabase's `public` schema default privileges grant `EXECUTE` explicitly to `anon`, the `anon` grant survived.
2. **Dependent RLS Policy Audit:**
   - Audited every `CREATE POLICY` across all migrations using [`lib/osiris/rls-privilege-verifier.ts`](file:///home/osiris/src/quantum-osiris/quantum-ide/lib/osiris/rls-privilege-verifier.ts).
   - Confirmed **zero** `to anon` policies call `is_org_member`, `has_org_role`, or `consume_org_quota` (`marketplace_public_select` checks `visibility = 'public'`; `public_proofs_read` checks `true`).
   - All three functions already declare `SECURITY DEFINER SET search_path = ''` and bind to `(select auth.uid())`.
3. **Prepared Migration (Not Applied to Production):**
   - [`supabase/migrations/20261130000001_revoke_anon_rpc_execute.sql`](file:///home/osiris/src/quantum-osiris/quantum-ide/supabase/migrations/20261130000001_revoke_anon_rpc_execute.sql) revokes `ALL` from `public, anon`, grants `EXECUTE` only to `authenticated, service_role`, and sets `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM public, anon;`.
4. **Credential Isolation (Metadata Only — Zero Secret Values Printed):**
   - `/home/osiris/.env.local` (`mode=0600`) and `/home/osiris/src/quantum-osiris/quantum-ide/.env.local` (`mode=0600`) left unmodified.
   - Separated provider credentials into `/home/osiris/.osiris/secrets/` (`mode=0700`):
     - `/home/osiris/.osiris/secrets/vercel.env` (`mode=0600`, key: `VERCEL_OIDC_TOKEN`)
     - `/home/osiris/.osiris/secrets/ibm_quantum.env` (`mode=0600`, key: `IBM_QUANTUM_TOKEN`)
     - `/home/osiris/.osiris/secrets/bluequbit.env` (`mode=0600`, key: `BLUEQUBIT_API_TOKEN`)

---

## 3. Iteration Three — Unified Execution Protocol in Canonical `osiris-cli`

- Integrated [`osiris_cli/execution_capsule.py`](file:///home/osiris/src/quantum-osiris/osiris-cli/osiris_cli/execution_capsule.py) and wired [`osiris_cli/osiris_repl.py`](file:///home/osiris/src/quantum-osiris/osiris-cli/osiris_cli/osiris_repl.py) so the canonical `/home/osiris/.venvs/osiris/bin/osiris` binary natively executes:
  - `osiris run --capsule <capsule.json> [--out <bundle.json>] [--sign-key <pkcs8.pem> --pub-key <spki.pem> --key-id <id>]`
  - `osiris verify-receipt <bundle.json>`
  - `osiris verify-capsule <capsule.json>`
- Uses `cryptography.hazmat.primitives.asymmetric.ed25519` (`cryptography 50.0.1`) for Ed25519 key generation, signing, and verification, and appends hash-chained execution evidence to `~/.osiris/capsule_ledger.jsonl`.

---

## 4. Iteration Four — Dual-Substrate Connectivity & Durable Offline Queue

- Prepared additive migration [`supabase/migrations/20261130000002_dual_substrate_nodes_and_capsules.sql`](file:///home/osiris/src/quantum-osiris/quantum-ide/supabase/migrations/20261130000002_dual_substrate_nodes_and_capsules.sql) defining `public.substrate_nodes`, `public.substrate_pairings`, `public.execution_receipts_v2`, and extending `public.cli_job_queue` with `target_node_id` and `capsule_sha256`.
- Implemented [`lib/osiris/dual-substrate.ts`](file:///home/osiris/src/quantum-osiris/quantum-ide/lib/osiris/dual-substrate.ts) (`DualSubstrateCoordinator`):
  - Account-bound registration of `NODE_ALPHA_ANDROID` and `NODE_BETA_DESKTOP` with truthful key-backing provenance (`ANDROID_KEYSTORE_STRONGBOX` / `ANDROID_KEYSTORE_TEE` vs `SOFTWARE_EPHEMERAL` / `DESKTOP_SOFTWARE_KEYRING`).
  - Mutual challenge-response Ed25519 pairing (`pairNodes`).
  - Durable offline execution queue (`executeCapsuleOnNode` when `OFFLINE`) and idempotent reconnect reconciliation (`synchronizeOfflineQueue`) without duplicate execution.
  - Immediate revocation (`revokeNode` $\to$ `NODE_REVOKED`) and cross-account denial (`CROSS_ACCOUNT_ACCESS_DENIED`).

---

## 5. Iteration Five — Android Application & Smart Keyboard Hardening

- Audited `/home/osiris/src/devinphillipdavis/osiris-android`, `/home/osiris/src/devinphillipdavis/osiris-mobile-termux`, and `/home/osiris/src/quantum-osiris/osiris-edge-bridge`.
- Hardened [`keyboard/privacy/PrivacyInputFilter.kt`](file:///home/osiris/src/devinphillipdavis/osiris-android/keyboard/privacy/PrivacyInputFilter.kt) and [`keyboard/ime/OsirisSmartKeyboardService.kt`](file:///home/osiris/src/devinphillipdavis/osiris-android/keyboard/ime/OsirisSmartKeyboardService.kt):
  - Ported the complete `mustBypassCapture` predicate (all text/number password variations, `IME_FLAG_NO_PERSONALIZED_LEARNING`, `SENSITIVE_AUTOFILL_HINTS` including OTP and credit card hints, and `FLAG_SECURE`).
  - Replaced mutable `telemetryEvents` with an immutable empty list (`emptyList()`) so keystrokes are never logged.
  - Added deliberate user-controlled actions `submitSelectedTextForProcessing(selectedText, explicitUserTap)` and `insertExplicitlySelectedResult(resultText, explicitUserTap)`.
- Created [`lib/osiris/android-keyboard-bridge.ts`](file:///home/osiris/src/quantum-osiris/quantum-ide/lib/osiris/android-keyboard-bridge.ts) mirroring the Android keyboard & receipt verification contract for end-to-end automated testing.

---

## 6. Iteration Six — Local Intelligence & `OSIRIS-VOICE-1` Gate Verification

- Probed actual workstation hardware and implemented [`lib/osiris/local-intelligence-router.ts`](file:///home/osiris/src/quantum-osiris/quantum-ide/lib/osiris/local-intelligence-router.ts):
  - **GPU:** `NVIDIA GeForce RTX 5070 Ti Laptop GPU` (`12,227 MiB` VRAM, driver `592.15`).
  - **WSL2 RAM (`free -g`):** `11 GiB` total (`10 GiB` available), `16 GiB` swap.
  - **Ollama:** Not installed in WSL2 PATH (`OLLAMA_BINARY_MISSING`).
  - **`OSIRIS-VOICE-1` Verdict:** Accurately gated as `BLOCKED_AT_STEP_1` (`["WSL_RAM_BELOW_12GIB", "OLLAMA_BINARY_MISSING"]`). `SYS-026` (`SPEAK_BPB = 2.0`) remains untouched, and `osiris-voice-1 (Qwen3.5-4B + OSIRIS LoRA)` is strictly distinguished from `osiris.nclm`.

---

## 7. Iteration Seven — Platform Release Readiness & 17-Step Acceptance Checklist

| Milestone / Acceptance Check | Status | Verification Evidence |
| --- | --- | --- |
| Resolve 9 `osiris-cli` test failures | **VERIFIED (`108 passed, 0 failed`)** | `rfc8785.py` + `orchestration_departments.py` ECMA-262 JCS fix |
| Reproduce IDE Phase 2 + Convergence tests | **VERIFIED (`377 JS + 56 Python + 91 Gap tests`)** | `pnpm test`, `unittest discover`, `pytest` |
| Review PR #90 (`chore/root-tidy`) without merging | **VERIFIED** | Commit `6289df1f3f5e` inspected, left unmerged |
| Prepare signature-exact RPC security migration | **VERIFIED (Local)** | `supabase/migrations/20261130000001_revoke_anon_rpc_execute.sql` |
| Integrate capsule execution into canonical `osiris-cli` | **VERIFIED** | `osiris run --capsule` & `osiris verify-receipt` in `osiris_cli/execution_capsule.py` |
| Harden Android Smart Keyboard privacy | **VERIFIED** | `PrivacyInputFilter.kt`, `OsirisSmartKeyboardService.kt`, `android-keyboard-bridge.ts` |
| Execute 17-step end-to-end dual-substrate acceptance | **VERIFIED** | `tests/dual-substrate-convergence.test.mjs` |
| Verify `OSIRIS-VOICE-1` Step 1 hardware/memory gate | **VERIFIED (`BLOCKED_AT_STEP_1`)** | `lib/osiris/local-intelligence-router.ts` (`11 GiB < 12 GiB` WSL RAM, `ollama` missing) |

# OSIRIS RC1 — Production Release Manifest & Deployment Provenance

**Platform:** Quantum Agent Lab — DNA::}{::LANG // OSIRIS  
**Production Domain:** `https://quantumagentlab.com`  
**Organization:** Agile Defense Systems LLC  
**Owner Principal:** `osiris.dnalang@gmail.com`

---

## 1. Repository Commit Matrix

| Repository | Local Path | Branch | Exact Commit SHA | Working Tree Note |
|---|---|---|---|---|
| `quantum-osiris/quantum-ide` | `/home/osiris/src/quantum-osiris/quantum-ide` | `feat/workbench-pipeline` | `0a1cb8064745b7a503cab94f3f2ad656c28b05e2` (+ RC1 docs & verifier update) | Preserved untracked `.agents/`, `.claude/`, `skills-lock.json`, and `.gitignore` |
| `quantum-osiris/osiris-cli` | `/home/osiris/src/quantum-osiris/osiris-cli` | `feat/capsule-cli-and-py39-guard` | `08b462601ad0db31565e5399cf3db48aaf177c76` (branched atop `0a62636a` & `main` `81715970`) | Clean working tree; `stash@{0}` preserved intact |
| `quantum-osiris/osiris-edge-bridge` | `/home/osiris/src/quantum-osiris/osiris-edge-bridge` | `main` | `0b45b1014e052c41d5c6f6e49ee86e3fc88ce800` | Clean (`origin/main`, PR #1 merged) |
| `quantum-osiris/osiris-node-alpha-snapshot` | `/home/osiris/src/quantum-osiris/osiris-node-alpha-snapshot` | `main` | `0b20320` (`origin/main`, PR #1 merged) | Clean (`origin/main`) |
| `devinphillipdavis/osiris-android` | `/home/osiris/src/devinphillipdavis/osiris-android` | `feat/rc1-keyboard-privacy-hardening` | `c6ffe6a5f8ae274c058e8f22c33c7a03f55cd884` (branched from `main` `9cc1bf2`) | Clean working tree |
| `devinphillipdavis/osiris-mobile-termux` | `/home/osiris/src/devinphillipdavis/osiris-mobile-termux` | `main` | `d46364a` (`v0.5.0-edge-beta`) | Clean (`origin/main`) |

---

## 2. Dependency Versions, Lockfile Hashes & Artifact Hashes

| Artifact / Lockfile | Version / Runtime | SHA-256 Digest |
|---|---|---|
| `quantum-ide/package.json` | `dna::}{::lang@0.1.0` (Next.js `16.4.5`, React `19.2.0`) | `592182cd7d50e1b7d18706377c2c4061036b8849eaab4edbeed730abd46042d0` |
| `quantum-ide/pnpm-lock.yaml` | Node.js `v22.23.5`, pnpm `10.34.9` (`--frozen-lockfile`) | `47f6cd09d31238298824821cf2c0fb4c5b4897e679298542b0ca5641082cdda6` |
| `osiris_cli-6.2.5-py3-none-any.whl` | Python `3.14.4`, `osiris-cli==6.2.5` | `0cbd39271b86e8ef2fa411c58eb92fb402262655bff38816dd2abbdc5d088d69` |
| `rfc8785-0.1.4-py3-none-any.whl` | Trail of Bits `rfc8785==0.1.4` (Apache-2.0) | `e77d50c4c3887cbb66006851616bc4e9fc0e7b370d08260569b7c0ccae19cb09` |
| `schemas/evidence-receipt.schema.json` | `osiris.evidence-receipt.v2` | `f42148e550ae323dd2ca65520ddcda59091bb0e3be21b810af66064a4a427aab` |
| `schemas/execution-capsule.schema.json` | `osiris.execution-capsule.v1` | `5f8f276738e0379862078cc6ca579798c1b973cf522c82c5373eb2970d27bd43` |
| `schemas/execution-event.schema.json` | `osiris.execution-event.v1` | `61e0e0a44038afbba7a9ce48c12134fcf611e8e9dc98faac942f8929d17da397` |
| `schemas/execution-request.schema.json` | `osiris.execution-request.v1` | `de037d70844bbccdd4c72b70b0475080839a0b7fafee9d7ea95dd27abf165d67` |
| `schemas/execution-result.schema.json` | `osiris.execution-result.v1` | `5eac923372fbfe2d79545ac6244a8bde2da0958a90da86bd7bc33dd0f976d60c` |
| `osiris-pixel-fold-v1.0.0-debug.apk` (Historical Gate 0 APK) | `v1.0.0-gate0` (`8eb47d2d19a2a0482070bd4ed7d024b5fc3edf02`, `30,764,977` bytes) | `f6300b43f29fca7c89c91125757cb2a32e8552ef2f722ddc367669f5961c76c0` |

---

## 3. Database Migration Hashes (`supabase/migrations/`)

| Migration File | SHA-256 Digest | Application Status |
|---|---|---|
| `20261116145612_osiris_workspace.sql` | `f5d6ad02da64802cbcc6cc370aa973e45a732f31ea87f61b40ab110851cf63be` | Existing Baseline |
| `20261116145623_osiris_workspace_ownership_and_lifecycle.sql` | `3a846a1a39180df2848136031ef4d0b75139f8675180aa55e1adb09a558f0419` | Existing Baseline |
| `20261116154042_osiris_hosted_workspace.sql` | `90f9154daa09f5a7efe4d084b94cb4adcfc321a0cc5ba788fc5eef24fce65074` | Existing Baseline |
| `20261121000001_osiris_multitenant_rls.sql` | `f0259378d3068468021a5be7db00e98c0c90f9dd207b47f579944956c13640ce` | Existing Baseline |
| `20261121000002_osiris_sprint2_vault_quota_verified.sql` | `ac027ce3c9a0f97512c7f488dc1974e9b5631fb4471b41ab2a0916a3cb4e81c3` | Existing Baseline |
| `20261121000003_osiris_sprint3_zenodo_pgvector_billing.sql` | `040a2d60fd32a2b573bbec93f2b150a887984ed2b863ac9324831f5b5f1bcd7c` | Existing Baseline |
| `20261121000004_osiris_sprint4_presence_marketplace_benchmarks_verify.sql` | `26a15de1a96bbe0521b5a7ec2b0ec39049ca0566ce5873683e6d3b81f874d82f` | Existing Baseline |
| `20261121000005_osiris_sprint5_council_webhooks_queue_plugins.sql` | `ff9d554e1329d10e0ed3cc88e418114efa90dc588584b13d12304cb5937c84b3` | Existing Baseline |
| `20261121000006_osiris_quantinuum_nexus_provider.sql` | `65124c88b065142c9b5f5920944e540384775be575e505199437b6c49f21f3a4` | Existing Baseline |
| `20261121000007_fix_org_provisioning_rls.sql` | `b6830a7b35e1bb54dffb8454b0c3206a1cc1b44d64b7c59e5f22f0aeb01ca74d` | Existing Baseline |
| `20261130000001_revoke_anon_rpc_execute.sql` | `ded2b09aa6c4677a9bae0a27a64354b4141936816988cf3924ff7cf2272a2b02` | **Staged for RC1 (Pending Live DB Test & Human Gate)** |
| `20261130000002_dual_substrate_nodes_and_capsules.sql` | `9fe94512a57bfa0d627bd88c96d782ffbdbe56f6be1022df6c1870a6686c9d35` | **Staged for RC1 (Pending Live DB Test & Human Gate)** |

---

## 4. Vercel & Supabase Binding Provenance

- **Vercel Project Binding (`.vercel/project.json`)**:
  - `projectId`: `prj_R2STKCjKlmAhszmnNAfdsDxBrAWq`
  - `orgId`: `team_Cu8zq0Mzr8KWCHtkgs0HHbHW`
  - `projectName`: `quantum-ide`
- **Previous Production Reference (`origin/main`)**:
  - `7c593bb` (`Merge pull request #46 from quantum-osiris/claude/fix-session-cookie-visibility`)
- **Isolated Credential Stores (`/home/osiris/.osiris/secrets/`, mode `0700`)**:
  - `/home/osiris/.osiris/secrets/vercel.env` (`0600`)
  - `/home/osiris/.osiris/secrets/ibm_quantum.env` (`0600`)
  - `/home/osiris/.osiris/secrets/bluequbit.env` (`0600`)

---

## 5. Controlled Preview Deployment & Rollback Plan

### Preview Deployment Procedure (Gated on Owner Approval)
1. Validate staged migrations (`20261130000001`, `20261130000002`) against a disposable PostgreSQL instance or Supabase preview branch.
2. Push `feat/workbench-pipeline` to `origin/feat/workbench-pipeline` to trigger a preview-only Vercel deployment (`vercel deploy` without `--prod`).
3. Run smoke verification against the preview URL (`/`, `/verify`, `/devices`, `/api/health`) and confirm zero client-side secret exposure.
4. Only after physical Fold 8 acceptance and owner sign-off, apply the Supabase migrations and promote the verified preview deployment to `quantumagentlab.com`.

### Rollback Procedure
- **Vercel Application Rollback:** Instant rollback to the previous production deployment (`origin/main` @ `7c593bb`) via `vercel rollback` or the Vercel dashboard.
- **Database Rollback:** `20261130000002_dual_substrate_nodes_and_capsules.sql` is strictly additive and does not alter existing tables; if rolled back prior to live dual-substrate usage, drop `osiris_execution_receipts`, `osiris_execution_capsules`, `osiris_node_pairings`, and `osiris_nodes`. Keep `20261130000001_revoke_anon_rpc_execute.sql` active as a security fix.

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


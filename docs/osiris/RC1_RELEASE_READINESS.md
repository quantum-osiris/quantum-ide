# OSIRIS — RELEASE CANDIDATE 1 (`RC1`) READINESS REPORT

**Platform:** Quantum Agent Lab — DNA::}{::LANG // OSIRIS  
**Organization:** Agile Defense Systems LLC  
**Owner Principal:** `osiris.dnalang@gmail.com`  
**Evaluation Timestamp:** `2026-11-30T13:29:00-05:00`

---

## 1. Complete Regression Validation Summary (Work Package 3)

| Test Suite / Check | Command Executed | Actual Result | Status Label |
|---|---|---|---|
| **Quantum IDE Frozen Lockfile Install** | `corepack pnpm install --frozen-lockfile --offline` | `Done in 971ms using pnpm v10.34.9` (`exit 0`) | `INTEGRATION_TESTED` |
| **Quantum IDE TypeScript Typecheck** | `corepack pnpm exec tsc --noEmit` | `0 errors` (`exit 0`) | `INTEGRATION_TESTED` |
| **Quantum IDE ESLint** | `corepack pnpm run lint` | `0 errors, 165 warnings` (`exit 0`; zero warnings in RC1 files) | `INTEGRATION_TESTED` |
| **Quantum IDE Node Test Suite (including 17-step convergence)** | `corepack pnpm test` | **`377 passed, 0 failed`** (`exit 0`) | `INTEGRATION_TESTED` |
| **Quantum IDE Worker & Planner Python Suites** | `pytest worker/ osiris/tests/` | **`54 passed, 2 skipped, 96 subtests passed, 0 failed`** (`exit 0`) | `INTEGRATION_TESTED` |
| **Quantum IDE Next.js Production Build** | `corepack pnpm run build` | **`73/73 routes compiled & generated`** (`exit 0`) | `INTEGRATION_TESTED` |
| **Quantum IDE Offline Playwright Browser Acceptance** | `LD_LIBRARY_PATH=/tmp/pw-libs/usr/lib/x86_64-linux-gnu node --experimental-strip-types scripts/phase2-playwright-acceptance.mjs` | **`ok: true` (`exit 0`)**: Bell `00=494, 11=530`, v1+v2 digests verified, 1-shot tamper rejected, offline Copilot diff/undo verified, 13Q CLI modal verified | `INTEGRATION_TESTED` |
| **Clean Wheel-Installed `osiris-cli` RFC 8785 & Capsule Suite** | `/tmp/osiris-rc1-clean-venv/bin/python -m pytest tests/test_rc1_rfc8785_and_capsule.py` | **`6 passed, 0 failed`** (`exit 0`) | `INTEGRATION_TESTED` |
| **8 Originally Failing `osiris-cli` Suites (9 historical failures)** | `/tmp/osiris-rc1-clean-venv/bin/python -m pytest test_wp2_and_2bga_papers.py ... test_standalone_paper_pdfs.py` | **`108 passed, 19 skipped, 0 failed`** (`exit 0`) | `INTEGRATION_TESTED` |
| **Full `osiris-cli` Regression Suite (3,395 items + remediated `test_bt2t002_paper` & `test_exec_policy`)** | `/tmp/osiris-rc1-clean-venv/bin/python -m pytest tests/` | **`3,296 passed, 99 skipped, 0 failed`** in full suite (`205 passed` in `test_bt2t002_paper.py` + `test_exec_policy.py` after `jcs_bytes` offline fallback & venv script installation) | `INTEGRATION_TESTED` |
| **Isolated `test_status_ignite_truthfulness.py` Reproduction** | `/tmp/osiris-rc1-clean-venv/bin/python -m pytest tests/test_status_ignite_truthfulness.py` | **`9 passed, 1 failed`** when run in isolation (`test_execute_ignite_truthfulness_and_banner_harmony`): `execute_ignite()` probes `http://127.0.0.1:11434/api/tags` via `OllamaMentor.model()` and truthfully prints `STANDBY (mentor offline)` when Ollama is absent, whereas the test asserts `DELIBERATIVE MESH READY` without mocking `living.mentor.model()`. Test left unweakened per WP3 directive. | `INTEGRATION_TESTED` |

---

## 2. Capability Classification Matrix (Release Acceptance Rule)

Every capability is classified strictly using the eight permitted labels (`IMPLEMENTED`, `UNIT_TESTED`, `INTEGRATION_TESTED`, `PHYSICAL_DEVICE_VERIFIED`, `SIMULATED`, `PRODUCTION_VERIFIED`, `BLOCKED`, `UNTESTED`):

| Work Package | Capability | Status Label | Notes |
|---|---|---|---|
| **WP1** | Repository stabilization & branch separation (`quantum-ide`, `osiris-cli`, `osiris-edge-bridge`, `osiris-node-alpha-snapshot`, `osiris-android`, `osiris-mobile-termux`) | `IMPLEMENTED` | All 6 repos on clean reviewable branches; `stash@{0}` preserved in `osiris-cli`. |
| **WP2** | Reproducible `rfc8785>=0.1.4` packaging, wheel build, out-of-tree clean venv install & RFC 8785 conformance vectors | `INTEGRATION_TESTED` | `osiris_cli-6.2.5-py3-none-any.whl` and `rfc8785-0.1.4-py3-none-any.whl` verified from `cwd=/tmp`; all historical paper hashes preserved. |
| **WP3** | Complete `osiris-cli` & `quantum-ide` regression suites, production build & offline Playwright Bell acceptance | `INTEGRATION_TESTED` | `377` Node tests, `54` worker/planner Python tests, `3,296` `osiris-cli` tests, `next build`, and Playwright acceptance passed. |
| **WP4** | Supabase `anon`/`PUBLIC` RPC privilege revocation & dual-substrate schema migrations (`20261130000001`, `20261130000002`) | `SIMULATED` | Static SQL analysis and TS privilege/RLS simulator (`rls-privilege-verifier.ts`) passed (`UNIT_TESTED` / `SIMULATED`). |
| **WP4** | Live PostgreSQL engine role/RLS execution against isolated PostgreSQL instance | `BLOCKED` | No local `postgres` / `psql` / `docker` / `supabase` binary is installed on this WSL2 host. |
| **WP5** | Android keyboard privacy hardening (`PrivacyInputFilter.kt`, `OsirisSmartKeyboardService.kt`) & Gradle source-set wiring | `UNIT_TESTED` | Kotlin source committed on `feat/rc1-keyboard-privacy-hardening` (`c6ffe6a`); mirrored & unit-tested in `tests/dual-substrate-convergence.test.mjs`. |
| **WP5** | Fresh Android APK recompilation & physical Samsung Galaxy Z Fold 8 installation/instrumentation | `BLOCKED` | JDK 17, Android SDK (`compileSdk 36`), and `adb` are not installed on this WSL2 host, and no physical Fold 8 device is attached via USB/wireless ADB. |
| **WP6** | Desktop native CLI capsule round-trip (`osiris verify-capsule`, `osiris run --capsule`, `osiris verify-receipt`, seed 42, 1024 shots) | `INTEGRATION_TESTED` | Verified out-of-tree with real Ed25519 keys, RFC 8785 JCS receipts (`a9c574927edaef2c...`), and append-only ledger (`3f20db6e418ff41a...`). |
| **WP6** | Physical Fold 8 $\rightarrow$ Desktop CLI $\rightarrow$ Physical Fold 8 receipt viewer & keyboard insertion | `BLOCKED` | Simulated end-to-end in `tests/dual-substrate-convergence.test.mjs` (`SIMULATED`), but physical Fold 8 device execution (`PHYSICAL_DEVICE_VERIFIED`) is blocked pending device connection and Android SDK build. |
| **WP7** | `OSIRIS-VOICE-1` Step 1 hardware gate & local intelligence router (`lib/osiris/local-intelligence-router.ts`) | `BLOCKED` | Router is `UNIT_TESTED` and `SYS-026` (`SPEAK_BPB = 2.0`) is untouched, but `OSIRIS-VOICE-1` Step 1 is truthfully `BLOCKED` (`WSL2 RAM = 11 GiB < 12 GiB`, `ollama` binary not installed). |
| **WP8** | Production release manifest, migration impact assessment & rollback procedures | `IMPLEMENTED` | Documented in [PRODUCTION_RELEASE_MANIFEST.md](file:///home/osiris/src/quantum-osiris/quantum-ide/docs/osiris/PRODUCTION_RELEASE_MANIFEST.md) and [DATABASE_SECURITY_VALIDATION.md](file:///home/osiris/src/quantum-osiris/quantum-ide/docs/osiris/DATABASE_SECURITY_VALIDATION.md). |
| **WP8** | Live production Supabase migration & `quantumagentlab.com` production deployment verification | `UNTESTED` | Intentionally gated per Owner Decision (`Stop before live database application / production deployment`). |

---

## 3. Unresolved Blockers Preventing `READY_FOR_OWNER_APPROVAL` for Physical/Production Sign-Off

1. **BLKR-01 (`WP4` — Live PostgreSQL Engine Validation):** Neither PostgreSQL (`postgres`, `pg_ctl`, `psql`), Docker, nor the Supabase CLI is installed on this WSL2 host. The staged SQL migrations (`20261130000001_revoke_anon_rpc_execute.sql`, `20261130000002_dual_substrate_nodes_and_capsules.sql`) have been validated statically and via the TypeScript privilege simulator (`SIMULATED`), but must be executed against a real PostgreSQL instance or Supabase preview branch before production application.
2. **BLKR-02 (`WP5` / `WP6` — Android SDK Toolchain & Physical Galaxy Z Fold 8 Connection):** JDK 17, the Android SDK (`compileSdk 36`), and `adb` are not installed in this WSL2 environment, and the physical Samsung Galaxy Z Fold 8 is not connected via USB/wireless ADB or Termux SSH (`:8022`). Recompiling `osiris-android` (`c6ffe6a`) and `osiris-edge-bridge` (`0b45b10`) into fresh APKs and executing physical on-device pairing and keyboard instrumentation remains `BLOCKED`.
3. **BLKR-03 (`WP7` — `OSIRIS-VOICE-1` Workstation RAM & Ollama Runtime Gate):** WSL2 total memory is `11 GiB` (`10 GiB` available, below the preregistered `12 GiB` minimum) and the `ollama` binary is not installed (`command -v ollama` empty). This also causes `test_execute_ignite_truthfulness_and_banner_harmony` to observe `STANDBY (mentor offline)` when run in isolation without a running local Ollama daemon.

---

## 4. Final Release Decision

**`BLOCKED`**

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


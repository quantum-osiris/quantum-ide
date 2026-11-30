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

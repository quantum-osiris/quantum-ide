# OSIRIS RC1 — Dual-Substrate Execution Evidence & Cryptographic Audit Trail

**Platform:** Quantum Agent Lab — DNA::}{::LANG // OSIRIS  
**Canonical Native CLI Binary Used:** `/tmp/osiris-rc1-clean-venv/bin/osiris` (`osiris-cli==6.2.5`, wheel `0cbd39271b86e8ef2fa411c58eb92fb402262655bff38816dd2abbdc5d088d69`, `rfc8785==0.1.4`, wheel `e77d50c4c3887cbb66006851616bc4e9fc0e7b370d08260569b7c0ccae19cb09`)

---

## 1. Execution Path Classification (Release Acceptance Rule)

| Execution Segment | Status Label | Evidence |
|---|---|---|
| **Desktop Native CLI Capsule Verification (`osiris verify-capsule`)** | `INTEGRATION_TESTED` | Executed out-of-tree via `/tmp/osiris-rc1-clean-venv/bin/osiris verify-capsule`. |
| **Desktop Native CLI Capsule Execution (`osiris run --capsule`)** | `INTEGRATION_TESTED` | Executed out-of-tree via `/tmp/osiris-rc1-clean-venv/bin/osiris run --capsule ... --out ... --sign-key ... --pub-key ...`. |
| **Desktop Native CLI Receipt Verification (`osiris verify-receipt`)** | `INTEGRATION_TESTED` | Executed out-of-tree via `/tmp/osiris-rc1-clean-venv/bin/osiris verify-receipt`. |
| **Independent Worker Python Verifier (`worker/osiris_receipt_verifier.py`)** | `INTEGRATION_TESTED` | Subprocess verification of Ed25519-signed v2 receipt bundle (`INTEGRITY_VERIFIED`, `SIGNATURE_VALID`). |
| **Headless Chromium Browser Offline Bell Run & Tamper Rejection** | `INTEGRATION_TESTED` | Verified via `scripts/phase2-playwright-acceptance.mjs` (`exit 0`, zero unexpected external calls). |
| **17-Step Dual-Substrate Node Alpha $\leftrightarrow$ Node Beta Protocol Flow** | `INTEGRATION_TESTED` / `SIMULATED` | Desktop runtime and CLI execution are real subprocess executions (`INTEGRATION_TESTED`); the Android client side is exercised via the TypeScript/Kotlin contract mirror (`SIMULATED`) because physical Fold 8 hardware is not currently connected (`PHYSICAL_DEVICE_VERIFIED`: `BLOCKED`). |

---

## 2. Recorded Cryptographic Evidence (Bell 2Q, Seed 42, 1024 Shots)

### Mutual Ed25519 Pairing & Node Identity
- **Node Alpha (`NODE_ALPHA_ANDROID`)**: `node-alpha-fold8`, Key ID `key-alpha-tee-fold8`, Key Backing `ANDROID_KEYSTORE_TEE` (`isHardwareBackedKey: true`).
- **Node Beta (`NODE_BETA_DESKTOP`)**: `node-beta-wsl2`, Key ID `key-beta-keyring-wsl2`, Key Backing `DESKTOP_SOFTWARE_KEYRING` (`isHardwareBackedKey: false`).
- **Challenge Digest (`challenge_sha256`)**: `cc968f5e8d646bd44e97bb7541f0dc644c377d84c1eb3621983dc4010f4d11c6`
- **Pairing ID**: `pair-cc968f5e8d646bd4` (`status: PAIRED`)

### Signed Execution Capsule (`osiris.execution-capsule.v1`)
- **Template**: `bell-2q` (`seed = 42`, `shots = 1024`, `noise = {depolarizing: 0, dephasing: 0, readout: 0}`)
- **`capsule_id` / `capsule_sha256`**: `94dca834cf07b805b85c06edcb8b0982dd17b72684dbd26b33a35fa0c379cff4`
- **`source_sha256`**: `9f9c2d93bdcdab0e8532a1021992d0d98d13ea950f2b909a4951e3670c646151`
- **`qasm_sha256`**: `d968a17773b836bfcab2ce5eebf273c94697438547217c362f734c9c94bb0ffa`
- **Ed25519 Capsule Signature (`key-alpha-tee-fold8`)**:
  `2ed72f603137ac14e5732aecc8f3274206bce2576abb7eef735acbd56a651822a4bcf289763cbfd18a5eaf49807d31ab737fc253af3c88d2df784747f788c70f`

### Canonical Native CLI Execution & Signed Receipt (`osiris.evidence-receipt.v2`)
- **Execution Engine**: `dna-lang-ts-statevector` v`1.0.0` (`execution_mode: osiris-cli-python`, `prng: mulberry32-v1`, `hardware: false`, `evidence_class: SIMULATED`)
- **Measured Shot Counts (`1024` shots, seed `42`)**:
  - `|00⟩`: `494` (`0.482422`)
  - `|11⟩`: `530` (`0.517578`)
  - `|01⟩`: `0`, `|10⟩`: `0`
  - `entropy_bits`: `0.9991`, `parity_expectation`: `1`
- **`output_sha256` (RFC 8785 JCS)**: `75aaceb741ced419dcf46139e6147fac764a2967c36a8b8e31a6b19562af4293`
- **`legacy_v1_output_sha256`**: `bb6158efeec83f680a220036ff9fb59b889e6172094854f5951c65ea4474f5e1`
- **`receipt_id`**: `osiris-rcpt-v2-a9c574927edaef2c`
- **`receipt_sha256` (RFC 8785 JCS)**: `a9c574927edaef2cba0bf0b9c2ae1767cf14c5bbea51d1bd192195cfe8f6e336`
- **Ed25519 Receipt Signature (`key-beta-keyring-wsl2`)**:
  `00254623618eac97151d78f791108c54e65b06eed5f54195b7a0a4d8179374496d75c816bd39db46fee27fa4000a4c7fe1ab30f268d88631033c86166f012c08`
- **Append-Only Ledger Checkpoint (`osiris-cli-capsule-ledger-v1`)**:
  - `sequence`: `4` (`RECEIPT_INCLUDED`)
  - `entry_sha256`: `3f20db6e418ff41a63ebc4a61b2ab713fbed873a330b0899b6d66b17fbb50099`
  - `previous_entry_sha256`: `790bed4e8d37808ca64276493b663b666e73fb600ddd623b5ea9242786ff60b2`
- **Cross-Language Parity (`ts_py_parity`)**:
  - `source_sha256_match`: `true`
  - `qasm_sha256_match`: `true`
  - `output_sha256_match`: `true`
  - `receipt_sha256_match`: `true`
  - `signature_hex_match`: `true`

---

## 3. Security & Governance Rejection Controls Verified

| Control | Test Vector | Verified Disposition | Status Label |
|---|---|---|---|
| **Offline Queue & Reconnect Idempotency** | Enqueue offline request $\rightarrow$ sync on reconnect twice with same `idempotencyKey` | First sync executes once (`replayed: false`); second sync returns cached receipt (`replayed: true`) without re-executing or duplicating ledger entries. | `UNIT_TESTED` |
| **Capsule Replay Protection** | Resubmit consumed capsule `nonce` | Rejected (`CAPSULE_REPLAY_DETECTED`). | `INTEGRATION_TESTED` |
| **Capsule Payload Tamper** | Mutate `shots: 2048` after signing | Rejected (`CAPSULE_DIGEST_MISMATCH`). | `INTEGRATION_TESTED` |
| **Receipt Count Tamper** | Mutate `|00⟩` by 1 shot (`494` $\rightarrow$ `495`, `|11⟩` `530` $\rightarrow$ `529`) | Rejected across TS verifier, `osiris verify-receipt`, `worker/osiris_receipt_verifier.py`, and Playwright browser UI (`DIGEST_MISMATCH`). | `INTEGRATION_TESTED` |
| **Expired Capability / Capsule** | `now_iso >= expires_at` | Rejected (`CAPSULE_EXPIRED` / `PAIRING_EXPIRED`). | `UNIT_TESTED` |
| **Revoked Device Denial** | `revokeNode(nodeAlpha)` $\rightarrow$ submit validly signed capsule | Rejected (`NODE_REVOKED`). | `UNIT_TESTED` |
| **Device Label Spoofing & Hardware Spend Gate** | Untrusted key with display label `"Fold 8"` or valid local-sim signature requesting `hardware: true` / `privileged:hardware-submit` | Rejected (`PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE`); a valid signature alone never authorizes quantum hardware spend without an explicit trusted capability grant. | `INTEGRATION_TESTED` |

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


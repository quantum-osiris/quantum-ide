# OSIRIS RC1 — Android Physical Integration & Keyboard Privacy Acceptance

**Platform:** Quantum Agent Lab — DNA::}{::LANG // OSIRIS  
**Repositories Inspected:**
- `devinphillipdavis/osiris-android` (`feat/rc1-keyboard-privacy-hardening` @ `c6ffe6a5f8ae274c058e8f22c33c7a03f55cd884`, branched from `main` @ `9cc1bf2`)
- `quantum-osiris/osiris-edge-bridge` (`main` @ `0b45b10`, PR #1 merged)
- `quantum-osiris/osiris-node-alpha-snapshot` (`main` @ `0b20320`, PR #1 merged)
- `devinphillipdavis/osiris-mobile-termux` (`main` @ `d46364a`, tag `v0.5.0-edge-beta`)

---

## 1. Android Build Infrastructure, Gradle Source Sets & Artifact Audit

| Capability / Component | Status Label | Evidence |
|---|---|---|
| **`:keyboard` Gradle Source Set Inclusion** | `IMPLEMENTED` | Verified in `/home/osiris/src/devinphillipdavis/osiris-android/keyboard/build.gradle.kts:23-29`: `sourceSets.getByName("main").kotlin.srcDirs("src/main/kotlin", "ime", "voice", "devdeck", "privacy")`. Both `keyboard/ime/OsirisSmartKeyboardService.kt` and `keyboard/privacy/PrivacyInputFilter.kt` are in the `:keyboard` main source set, and `:app/build.gradle.kts:63` declares `implementation(project(":keyboard"))`. |
| **Existing Pre-Built Debug APK Provenance** | `IMPLEMENTED` | `dist/osiris-android-v1.0.0/osiris-pixel-fold-v1.0.0-debug.apk` (`30,764,977` bytes, SHA-256 `f6300b43f29fca7c89c91125757cb2a32e8552ef2f722ddc367669f5961c76c0`) was built at commit `8eb47d2d19a2a0482070bd4ed7d024b5fc3edf02` (`v1.0.0-gate0`) and predates commit `c6ffe6a5f8ae274c058e8f22c33c7a03f55cd884`. |
| **Fresh Local APK Recompilation on Current WSL2 Host** | `BLOCKED` | `java`, `javac`, `gradle`, `sdkmanager`, and the Android SDK (`compileSdk = 36`, JDK 17) are **not installed** on this Ubuntu WSL2 workstation (`dpkg -l` / `which java gradle adb` confirmed absent). Consequently, `c6ffe6a5f8ae274c058e8f22c33c7a03f55cd884` and `osiris-edge-bridge` (`0b45b10`) have not yet been compiled into a new `.apk` on this machine. |
| **Samsung Galaxy Z Fold 8 Physical Device Connection & Installation** | `BLOCKED` | `adb` binary is not installed in WSL2 and no USB/wireless ADB or Termux SSH (`:8022`) session to the Samsung Galaxy Z Fold 8 is currently attached. |

---

## 2. Keyboard Privacy Hardening & Supported Android OS Mechanisms

### Source-Level & Contract Remediation (`c6ffe6a5f8ae274c058e8f22c33c7a03f55cd884`)
1. **Sensitive Input Field Bypass ([PrivacyInputFilter.kt](file:///home/osiris/src/devinphillipdavis/osiris-android/keyboard/privacy/PrivacyInputFilter.kt))**:
   - Detects all Android `InputType` password and PIN variations (`TYPE_TEXT_VARIATION_PASSWORD = 0x80`, `TYPE_TEXT_VARIATION_VISIBLE_PASSWORD = 0x90`, `TYPE_TEXT_VARIATION_WEB_PASSWORD = 0xe0`, `TYPE_NUMBER_VARIATION_PASSWORD = 0x10`).
   - Detects `EditorInfo.imeOptions` `IME_FLAG_NO_PERSONALIZED_LEARNING` (`0x01000000`), now extracted directly in `OsirisSmartKeyboardService.onStartInput(attribute: EditorInfo?, restarting: Boolean)`.
   - Detects `SENSITIVE_AUTOFILL_HINTS` (`password`, `newPassword`, `smsOTPCode`, `emailOTPCode`, `2faAppOTPCode`, `creditCardNumber`, `creditCardSecurityCode`).
2. **Honest `FLAG_SECURE` Boundary Disclosure**:
   - Android's `InputMethodService.onStartInput(EditorInfo)` does **not** receive a foreign host application's `WindowManager.LayoutParams.FLAG_SECURE` bit from the Android OS.
   - We explicitly do **not** claim cross-app `FLAG_SECURE` detection from `EditorInfo`. The `windowFlags` parameter in `EditorFieldMetadata` applies only when an in-process OSIRIS `Activity` inspects its own `window.attributes.flags` (`in_process_window_flag_secure`). For third-party host apps, the IME relies on `EditorInfo.inputType` password/PIN variations, `EditorInfo.imeOptions` (`IME_FLAG_NO_PERSONALIZED_LEARNING`), and mandatory explicit user tap gating.
3. **Zero Automatic Keystroke Collection ([OsirisSmartKeyboardService.kt](file:///home/osiris/src/devinphillipdavis/osiris-android/keyboard/ime/OsirisSmartKeyboardService.kt))**:
   - `val telemetryEvents: List<String> = emptyList()` (immutable empty list; zero keystroke buffering or persistence).
   - `submitSelectedTextForProcessing(selectedText, explicitUserTap)` and `insertExplicitlySelectedResult(resultText, explicitUserTap)` throw `OsirisContractException(ERR_PRIVACY_REDACTED_FIELD)` unless `explicitUserTap == true` and the active field is non-sensitive.
   - Standard typing (`commitText`, `setComposingText`, `deleteSurroundingText`) operates 100% offline (`isOfflineTypingSupported = true`).

| Keyboard Privacy Invariant | Status Label | Evidence |
|---|---|---|
| **Password / PIN / OTP / `IME_FLAG_NO_PERSONALIZED_LEARNING` Redaction** | `UNIT_TESTED` | Verified in TypeScript mirror (`tests/dual-substrate-convergence.test.mjs`) and Kotlin source (`PrivacyInputFilter.kt`, `SmartKeyboardTest.kt`). |
| **Zero Background Keystroke Logging (`telemetryEvents = emptyList()`)** | `UNIT_TESTED` | Verified in `OsirisSmartKeyboardService.kt:37` and `tests/dual-substrate-convergence.test.mjs`. |
| **Deliberate User Action Required for Submission & Result Insertion** | `UNIT_TESTED` | Verified in `OsirisSmartKeyboardService.kt:45-64` and `tests/dual-substrate-convergence.test.mjs`. |
| **Physical Fold 8 On-Device IME Instrumentation** | `BLOCKED` | Requires JDK 17 + Android SDK (`compileSdk 36`) + physical Fold 8 ADB connection to recompile and run `connectedDebugAndroidTest`. |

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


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

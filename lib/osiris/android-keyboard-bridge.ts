/**
 * OSIRIS Android & Smart Keyboard Privacy, Receipt Verification & Explicit Selection/Insertion Bridge
 * (`lib/osiris/android-keyboard-bridge.ts`).
 *
 * Mirrors the hardened Kotlin implementation in `devinphillipdavis/osiris-android`:
 * - `keyboard/privacy/PrivacyInputFilter.kt` (`mustBypassCapture`, `evaluateField`, `assertIntentConversionPermitted`)
 * - `keyboard/ime/OsirisSmartKeyboardService.kt` (`ImeCompositionSession`, `submitSelectedTextForProcessing`,
 *   `insertExplicitlySelectedResult`, `telemetryEvents === []`, `isOfflineTypingSupported === true`)
 *
 * Enforces:
 * 1. Zero automatic surrounding-text capture, zero keystroke logging, and zero clipboard exfiltration.
 * 2. Immediate fail-closed bypass on password fields (`TYPE_TEXT_VARIATION_PASSWORD`, `VISIBLE_PASSWORD`,
 *    `WEB_PASSWORD`, `TYPE_NUMBER_VARIATION_PASSWORD`), `IME_FLAG_NO_PERSONALIZED_LEARNING`,
 *    `SENSITIVE_AUTOFILL_HINTS` (OTP, password, credit card), and `FLAG_SECURE`.
 * 3. Deliberate user-controlled action (`explicitUserTap: true`) required to submit selected text for
 *    processing and another deliberate user-controlled action (`explicitUserTap: true`) to insert an
 *    explicitly chosen result.
 * 4. Ordinary typing works 100% offline with networking disabled.
 */

import {
  type EvidenceReceiptBundleV2,
  type ReceiptVerificationReport,
  verifyEvidenceReceiptBundle,
} from "../quantum/evidence-receipt.ts"

export const TYPE_MASK_CLASS = 0x0000000f
export const TYPE_CLASS_TEXT = 0x00000001
export const TYPE_CLASS_NUMBER = 0x00000002
export const TYPE_MASK_VARIATION = 0x00000ff0
export const TYPE_TEXT_VARIATION_PASSWORD = 0x00000080
export const TYPE_TEXT_VARIATION_VISIBLE_PASSWORD = 0x00000090
export const TYPE_TEXT_VARIATION_WEB_PASSWORD = 0x000000e0
export const TYPE_NUMBER_VARIATION_PASSWORD = 0x00000010
export const IME_FLAG_NO_PERSONALIZED_LEARNING = 0x01000000
export const FLAG_SECURE = 0x00002000

export const SENSITIVE_AUTOFILL_HINTS: ReadonlySet<string> = new Set([
  "password",
  "newPassword",
  "smsOTPCode",
  "emailOTPCode",
  "2faAppOTPCode",
  "creditCardNumber",
  "creditCardSecurityCode",
])

export interface AndroidEditorFieldMetadata {
  hostPackageName: string
  inputTypeFlags: number
  isPasswordOrPinVariation?: boolean
  isNoPersonalizedLearning?: boolean
  imeOptionsFlags?: number
  autofillHints?: string[]
  windowFlags?: number
}

export interface AndroidPrivacyAssessment {
  isRedactedSensitiveField: boolean
  predictionsEnabled: boolean
  telemetryLoggingEnabled: false
  osirisIntentConversionAllowed: boolean
  crossAppExfiltrationBlocked: boolean
  bypassReason: string
}

export function mustBypassKeyboardCapture(
  metadata: AndroidEditorFieldMetadata | null | undefined,
): { bypass: boolean; reason: string } {
  if (!metadata) return { bypass: true, reason: "no_editor_info" }
  const clazz = metadata.inputTypeFlags & TYPE_MASK_CLASS
  const variation = metadata.inputTypeFlags & TYPE_MASK_VARIATION
  if (
    clazz === TYPE_CLASS_TEXT &&
    (variation === TYPE_TEXT_VARIATION_PASSWORD ||
      variation === TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
      variation === TYPE_TEXT_VARIATION_WEB_PASSWORD)
  ) {
    return { bypass: true, reason: "text_password_variation" }
  }
  if (clazz === TYPE_CLASS_NUMBER && variation === TYPE_NUMBER_VARIATION_PASSWORD) {
    return { bypass: true, reason: "number_password_variation" }
  }
  if (metadata.isPasswordOrPinVariation) {
    return { bypass: true, reason: "password_or_pin_flag" }
  }
  if (
    metadata.isNoPersonalizedLearning ||
    ((metadata.imeOptionsFlags ?? 0) & IME_FLAG_NO_PERSONALIZED_LEARNING) !== 0
  ) {
    return { bypass: true, reason: "no_personalized_learning" }
  }
  if (metadata.autofillHints?.some((h) => SENSITIVE_AUTOFILL_HINTS.has(h))) {
    return { bypass: true, reason: "sensitive_autofill_hint" }
  }
  // NOTE: Android InputMethodService (EditorInfo) does NOT receive a foreign host window's
  // WindowManager.LayoutParams.FLAG_SECURE bit from the OS. `windowFlags` is only populated
  // when an in-process OSIRIS Activity explicitly passes its own Window.attributes.flags.
  if (((metadata.windowFlags ?? 0) & FLAG_SECURE) !== 0) {
    return { bypass: true, reason: "flag_secure" }
  }
  return { bypass: false, reason: "capture_allowed" }
}

export function evaluateAndroidFieldPrivacy(
  metadata: AndroidEditorFieldMetadata,
): AndroidPrivacyAssessment {
  const { bypass, reason } = mustBypassKeyboardCapture(metadata)
  const isTrustedHost =
    metadata.hostPackageName === "org.osiris.android" ||
    metadata.hostPackageName === "com.example.osirisandroid"

  if (bypass) {
    return {
      isRedactedSensitiveField: true,
      predictionsEnabled: false,
      telemetryLoggingEnabled: false,
      osirisIntentConversionAllowed: false,
      crossAppExfiltrationBlocked: true,
      bypassReason: reason,
    }
  }
  return {
    isRedactedSensitiveField: false,
    predictionsEnabled: !metadata.isNoPersonalizedLearning,
    telemetryLoggingEnabled: false,
    osirisIntentConversionAllowed: true,
    crossAppExfiltrationBlocked: !isTrustedHost,
    bypassReason: reason,
  }
}

export class OsirisAndroidKeyboardController {
  private buffer = ""
  private activeField: AndroidEditorFieldMetadata = {
    hostPackageName: "org.osiris.android",
    inputTypeFlags: TYPE_CLASS_TEXT,
  }
  private networkEnabled = true
  private verifiedReceipts = new Map<string, { bundle: EvidenceReceiptBundleV2; report: ReceiptVerificationReport }>()
  readonly telemetryEvents: ReadonlyArray<string> = Object.freeze([])

  setNetworkEnabled(enabled: boolean): void {
    this.networkEnabled = enabled
  }

  onStartInputField(metadata: AndroidEditorFieldMetadata): AndroidPrivacyAssessment {
    this.activeField = metadata
    return evaluateAndroidFieldPrivacy(metadata)
  }

  /**
   * Ordinary typing always succeeds locally (even with networking disabled) and logs zero telemetry.
   */
  typeOrdinaryText(text: string): string {
    this.buffer += text
    return this.buffer
  }

  getBufferText(): string {
    return this.buffer
  }

  clearBuffer(): void {
    this.buffer = ""
  }

  /**
   * Deliberate user-controlled action to submit selected text for processing.
   * Refuses if `explicitUserTap` is false or if the active field is a password/sensitive field.
   */
  submitSelectedTextForProcessing(params: {
    selectedText: string
    explicitUserTap: boolean
  }): { ok: boolean; errorCode: string | null; submittedText: string | null } {
    const assessment = evaluateAndroidFieldPrivacy(this.activeField)
    if (assessment.isRedactedSensitiveField || !assessment.osirisIntentConversionAllowed) {
      return {
        ok: false,
        errorCode: "ERR_PRIVACY_REDACTED_FIELD",
        submittedText: null,
      }
    }
    if (!params.explicitUserTap) {
      return {
        ok: false,
        errorCode: "ERR_EXPLICIT_USER_ACTION_REQUIRED",
        submittedText: null,
      }
    }
    const trimmed = params.selectedText.trim()
    if (!trimmed) {
      return {
        ok: false,
        errorCode: "ERR_EMPTY_SELECTION",
        submittedText: null,
      }
    }
    return {
      ok: true,
      errorCode: null,
      submittedText: trimmed,
    }
  }

  /**
   * Deliver an `EvidenceReceiptBundleV2` to the Android application and verify its RFC 8785
   * JCS digest and Ed25519 signature locally on Node Alpha.
   */
  receiveAndVerifyReceiptOnAndroid(
    bundle: EvidenceReceiptBundleV2,
    options: {
      trustedSigners?: Record<string, string>
      verifyEd25519Signature?: (params: {
        messageUtf8: string
        signatureHex: string
        publicKeyPem: string
      }) => boolean
    } = {},
  ): ReceiptVerificationReport {
    const report = verifyEvidenceReceiptBundle(bundle, options)
    if (report.ok) {
      this.verifiedReceipts.set(bundle.receipt.receipt_sha256, { bundle, report })
    }
    return report
  }

  /**
   * Deliberate user-controlled action to insert an explicitly selected verified result into the
   * active editor buffer via the OSIRIS keyboard.
   */
  insertExplicitlySelectedResult(params: {
    receiptSha256: string
    formattedResultText: string
    explicitUserTap: boolean
  }): { ok: boolean; errorCode: string | null; updatedBuffer: string } {
    const assessment = evaluateAndroidFieldPrivacy(this.activeField)
    if (assessment.isRedactedSensitiveField || !assessment.osirisIntentConversionAllowed) {
      return {
        ok: false,
        errorCode: "ERR_PRIVACY_REDACTED_FIELD",
        updatedBuffer: this.buffer,
      }
    }
    if (!params.explicitUserTap) {
      return {
        ok: false,
        errorCode: "ERR_EXPLICIT_USER_ACTION_REQUIRED",
        updatedBuffer: this.buffer,
      }
    }
    const verified = this.verifiedReceipts.get(params.receiptSha256)
    if (!verified || !verified.report.ok) {
      return {
        ok: false,
        errorCode: "ERR_UNVERIFIED_RECEIPT_RESULT",
        updatedBuffer: this.buffer,
      }
    }
    this.buffer += params.formattedResultText
    return {
      ok: true,
      errorCode: null,
      updatedBuffer: this.buffer,
    }
  }
}

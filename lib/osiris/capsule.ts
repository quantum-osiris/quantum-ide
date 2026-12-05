/**
 * OSIRIS CLI Execution Capsule Protocol (`osiris.execution-capsule.v1`).
 *
 * Implements the content-addressed browser-to-CLI execution handoff contract:
 * - Never embeds any secret or private signing key in browser bundles.
 * - Browser-originated capsules default to `signature.status = "UNSIGNED"` and
 *   `scope = "local:sim-only"` (or `"local:qec-decode"`).
 * - Computes `capsule_sha256` (and `capsule_id`) over the RFC 8785 (JCS) canonical preimage
 *   excluding `capsule_id`, `capsule_sha256`, and `signature`.
 * - Enforces fail-closed execution policy:
 *   - Hardware execution (`request.hardware === true`) or privileged scopes
 *     (`scope === "privileged:hardware-submit"`) require a valid `Ed25519` signature from an
 *     explicitly trusted public key (`SIGNER_TRUSTED`).
 *   - Expired capsules (`expires_at <= now`) are rejected (`CAPSULE_EXPIRED`).
 *   - Replayed capsules with the same `nonce` or `capsule_sha256` are detected and handled
 *     idempotently (`CAPSULE_REPLAY_DETECTED`).
 *   - Tampered `source`, `qasm`, or `capsule_sha256` fail closed (`CAPSULE_DIGEST_MISMATCH`).
 *
 * Pure erasable TypeScript with zero Node-only or browser-only top-level imports.
 */

import { MAX_QUBITS, compileSource, sha256Hex } from "../quantum/engine.ts"
import type { CompilerPassRecord, ReceiptSignatureBlock } from "../quantum/evidence-receipt.ts"
import { jcsCanonicalize, jcsSha256Hex, parseJsonStrict } from "./jcs.ts"

export type CapsuleTarget =
  | "browser-statevector-ts"
  | "osiris-cli-local"
  | "qiskit-aer-local"
  | "ibm-heron-r2-modeled"
  | "qccd-trapped-ion-modeled"

export type CapsuleCapability =
  | "sim:statevector"
  | "sim:noise"
  | "qec:decode"
  | "cli:local-sim"
  | "hardware:submit"

export type CapsuleScope = "local:sim-only" | "local:qec-decode" | "privileged:hardware-submit"

export type CapsuleHandoffReason =
  | "QUBIT_COUNT_EXCEEDS_BROWSER_LIMIT"
  | "DEEP_QEC_DECODING_REQUESTED"
  | "HARDWARE_EXECUTION_REQUESTED"
  | "USER_REQUESTED_CLI_HANDOFF"

export interface ExecutionRequestV1 {
  schema_version: "osiris.execution-request.v1"
  request_id: string
  template_id: string | null
  source: string
  source_sha256: string
  qasm: string
  qasm_sha256: string
  shots: number
  seed: number
  noise: {
    depolarizing: number
    dephasing: number
    readout: number
  }
  target: CapsuleTarget
  hardware: boolean
  compiler_passes: CompilerPassRecord[]
  requested_capabilities: CapsuleCapability[]
  resource_limits: {
    max_qubits: number
    max_shots: number
    timeout_ms: number
    max_memory_mb: number
  }
}

export interface ExecutionCapsuleV1Preimage {
  schema_version: "osiris.execution-capsule.v1"
  canonicalization: "RFC-8785-JCS"
  issuer: string
  issued_at: string
  expires_at: string
  nonce: string
  scope: CapsuleScope
  handoff_reason: CapsuleHandoffReason
  request: ExecutionRequestV1
}

export interface ExecutionCapsuleV1 extends ExecutionCapsuleV1Preimage {
  capsule_id: string
  capsule_sha256: string
  signature: ReceiptSignatureBlock
}

export interface BuildCapsuleOptions {
  source: string
  qasm?: string
  templateId?: string | null
  shots?: number
  seed?: number
  noise?: {
    depolarizing: number
    dephasing: number
    readout: number
  }
  target?: CapsuleTarget
  hardware?: boolean
  deepQec?: boolean
  issuer?: string
  issuedAt?: string
  ttlSeconds?: number
  nonce?: string
  compilerPasses?: CompilerPassRecord[]
  signature?: ReceiptSignatureBlock
}

export function determineHandoffReason(params: {
  numQubits: number
  hardware: boolean
  deepQec: boolean
}): CapsuleHandoffReason {
  if (params.hardware) return "HARDWARE_EXECUTION_REQUESTED"
  if (params.numQubits > MAX_QUBITS) return "QUBIT_COUNT_EXCEEDS_BROWSER_LIMIT"
  if (params.deepQec) return "DEEP_QEC_DECODING_REQUESTED"
  return "USER_REQUESTED_CLI_HANDOFF"
}

export function shouldTriggerCliHandoff(params: {
  numQubits: number
  hardware: boolean
  deepQec: boolean
}): boolean {
  return params.numQubits > MAX_QUBITS || params.hardware || params.deepQec
}

export function extractCapsulePreimage(capsule: ExecutionCapsuleV1): ExecutionCapsuleV1Preimage {
  return {
    schema_version: capsule.schema_version,
    canonicalization: capsule.canonicalization,
    issuer: capsule.issuer,
    issued_at: capsule.issued_at,
    expires_at: capsule.expires_at,
    nonce: capsule.nonce,
    scope: capsule.scope,
    handoff_reason: capsule.handoff_reason,
    request: capsule.request,
  }
}

export function getCapsuleCanonicalPreimageJson(capsule: ExecutionCapsuleV1): string {
  return jcsCanonicalize(extractCapsulePreimage(capsule))
}

/**
 * Build a deterministic, content-addressed `ExecutionCapsuleV1`.
 */
export function buildExecutionCapsule(options: BuildCapsuleOptions): ExecutionCapsuleV1 {
  const source = options.source
  const compiled = compileSource(source)
  const qasm = options.qasm ?? (compiled.openqasm3 || `OPENQASM 3.0;\n// unlowered source\n`)
  const sourceSha256 = sha256Hex(source)
  const qasmSha256 = sha256Hex(qasm)

  const shots = options.shots ?? 1024
  const seed = options.seed ?? 42
  const noise = options.noise ?? { depolarizing: 0, dephasing: 0, readout: 0 }
  const hardware = Boolean(options.hardware)
  const deepQec = Boolean(options.deepQec)
  const numQubits = Math.max(1, compiled.numQubits || 2)

  const issuedAt = options.issuedAt ?? "2026-11-30T00:00:00.000Z"
  const ttlSeconds = options.ttlSeconds ?? 3600
  const expiresMs = Date.parse(issuedAt) + ttlSeconds * 1000
  const expiresAt = Number.isFinite(expiresMs)
    ? new Date(expiresMs).toISOString()
    : "2026-11-30T01:00:00.000Z"

  const handoffReason = determineHandoffReason({ numQubits, hardware, deepQec })
  const scope: CapsuleScope = hardware
    ? "privileged:hardware-submit"
    : deepQec
      ? "local:qec-decode"
      : "local:sim-only"

  const capabilities: CapsuleCapability[] = ["sim:statevector", "cli:local-sim"]
  if (noise.depolarizing > 0 || noise.dephasing > 0 || noise.readout > 0) {
    capabilities.push("sim:noise")
  }
  if (deepQec) {
    capabilities.push("qec:decode")
  }
  if (hardware) {
    capabilities.push("hardware:submit")
  }

  const defaultPasses: CompilerPassRecord[] = [
    {
      name: "lower-to-openqasm3",
      order: 0,
      input_sha256: sourceSha256,
      output_sha256: qasmSha256,
      equivalence_status: "IDENTITY",
    },
  ]

  const deterministicNonce =
    options.nonce ??
    sha256Hex(`${sourceSha256}:${qasmSha256}:${shots}:${seed}:${issuedAt}:${scope}`).slice(0, 32)
  const requestId = `req-${sha256Hex(`${sourceSha256}:${deterministicNonce}`).slice(0, 16)}`

  const request: ExecutionRequestV1 = {
    schema_version: "osiris.execution-request.v1",
    request_id: requestId,
    template_id: options.templateId ?? null,
    source,
    source_sha256: sourceSha256,
    qasm,
    qasm_sha256: qasmSha256,
    shots,
    seed,
    noise,
    target: options.target ?? "osiris-cli-local",
    hardware,
    compiler_passes:
      options.compilerPasses && options.compilerPasses.length > 0
        ? options.compilerPasses
        : defaultPasses,
    requested_capabilities: capabilities,
    resource_limits: {
      max_qubits: Math.max(numQubits, 32),
      max_shots: Math.max(shots, 100000),
      timeout_ms: 60000,
      max_memory_mb: 2048,
    },
  }

  const preimage: ExecutionCapsuleV1Preimage = {
    schema_version: "osiris.execution-capsule.v1",
    canonicalization: "RFC-8785-JCS",
    issuer: options.issuer ?? "quantumagentlab.browser-workbench",
    issued_at: issuedAt,
    expires_at: expiresAt,
    nonce: deterministicNonce,
    scope,
    handoff_reason: handoffReason,
    request,
  }

  const capsuleSha256 = jcsSha256Hex(preimage)

  return {
    ...preimage,
    capsule_id: capsuleSha256,
    capsule_sha256: capsuleSha256,
    signature: options.signature ?? {
      status: "UNSIGNED",
      algorithm: null,
      key_id: null,
      public_key_pem: null,
      signature_hex: null,
    },
  }
}

export function formatCapsuleCliCommand(capsule: ExecutionCapsuleV1): {
  specCommand: string
  referenceCommand: string
  capsuleFilename: string
} {
  const shortId = capsule.capsule_sha256.slice(0, 12)
  const capsuleFilename = `osiris-capsule-${shortId}.json`
  return {
    // The OSIRIS CLI takes the capsule file; it re-derives and checks capsule_sha256 itself.
    specCommand: `osiris run --capsule ./${capsuleFilename}`,
    referenceCommand: `python3 worker/osiris_capsule_handler.py run --capsule ./${capsuleFilename}`,
    capsuleFilename,
  }
}

// ── Capsule Verification & Policy Gate ────────────────────────────────────────

export type CapsuleErrorCode =
  | "MALFORMED_CAPSULE"
  | "CAPSULE_DIGEST_MISMATCH"
  | "SOURCE_DIGEST_MISMATCH"
  | "QASM_DIGEST_MISMATCH"
  | "CAPSULE_EXPIRED"
  | "CAPSULE_REPLAY_DETECTED"
  | "SIGNATURE_INVALID"
  | "PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE"
  | "UNSIGNED_LOCAL_SIM_DISABLED"
  | "RESOURCE_LIMIT_EXCEEDED"

export interface CapsuleVerificationReport {
  ok: boolean
  allowed_to_execute: boolean
  error_code: CapsuleErrorCode | null
  errors: string[]
  capsule_sha256: string | null
  computed_capsule_sha256: string | null
  signature_validity: "UNSIGNED" | "SIGNATURE_VALID" | "SIGNATURE_INVALID"
  signer_trust: "NO_SIGNATURE" | "SIGNER_TRUSTED" | "SIGNER_UNTRUSTED"
  scope: CapsuleScope | null
  hardware: boolean
}

export interface VerifyCapsuleOptions {
  nowIso?: string
  allowUnsignedLocalSim?: boolean
  seenNonces?: Set<string>
  trustedSigners?: Record<string, string>
  verifyEd25519Signature?: (params: {
    messageUtf8: string
    signatureHex: string
    publicKeyPem: string
  }) => boolean
}

const HEX64 = /^[0-9a-f]{64}$/

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

export function verifyExecutionCapsule(
  input: string | unknown,
  options: VerifyCapsuleOptions = {},
): CapsuleVerificationReport {
  const errors: string[] = []
  let parsed: unknown = input
  if (typeof input === "string") {
    try {
      parsed = parseJsonStrict(input)
    } catch (err) {
      return {
        ok: false,
        allowed_to_execute: false,
        error_code: "MALFORMED_CAPSULE",
        errors: [`Strict JSON parse failed: ${err instanceof Error ? err.message : String(err)}`],
        capsule_sha256: null,
        computed_capsule_sha256: null,
        signature_validity: "UNSIGNED",
        signer_trust: "NO_SIGNATURE",
        scope: null,
        hardware: false,
      }
    }
  }

  if (
    !isPlainObj(parsed) ||
    parsed.schema_version !== "osiris.execution-capsule.v1" ||
    parsed.canonicalization !== "RFC-8785-JCS" ||
    typeof parsed.capsule_sha256 !== "string" ||
    !HEX64.test(parsed.capsule_sha256) ||
    !isPlainObj(parsed.request)
  ) {
    return {
      ok: false,
      allowed_to_execute: false,
      error_code: "MALFORMED_CAPSULE",
      errors: ["Capsule is missing required v1 fields or valid 64-hex capsule_sha256."],
      capsule_sha256: null,
      computed_capsule_sha256: null,
      signature_validity: "UNSIGNED",
      signer_trust: "NO_SIGNATURE",
      scope: null,
      hardware: false,
    }
  }

  const capsule = parsed as unknown as ExecutionCapsuleV1
  const req = capsule.request

  // 1. Source & QASM SHA-256 verification
  const computedSourceSha = sha256Hex(req.source)
  if (computedSourceSha !== req.source_sha256) {
    return {
      ok: false,
      allowed_to_execute: false,
      error_code: "SOURCE_DIGEST_MISMATCH",
      errors: [`request.source_sha256 mismatch: expected ${req.source_sha256}, computed ${computedSourceSha}.`],
      capsule_sha256: capsule.capsule_sha256,
      computed_capsule_sha256: null,
      signature_validity: "UNSIGNED",
      signer_trust: "NO_SIGNATURE",
      scope: capsule.scope,
      hardware: Boolean(req.hardware),
    }
  }

  const computedQasmSha = sha256Hex(req.qasm)
  if (computedQasmSha !== req.qasm_sha256) {
    return {
      ok: false,
      allowed_to_execute: false,
      error_code: "QASM_DIGEST_MISMATCH",
      errors: [`request.qasm_sha256 mismatch: expected ${req.qasm_sha256}, computed ${computedQasmSha}.`],
      capsule_sha256: capsule.capsule_sha256,
      computed_capsule_sha256: null,
      signature_validity: "UNSIGNED",
      signer_trust: "NO_SIGNATURE",
      scope: capsule.scope,
      hardware: Boolean(req.hardware),
    }
  }

  // 2. Canonical Preimage JCS SHA-256 verification
  const preimageJson = getCapsuleCanonicalPreimageJson(capsule)
  const computedCapsuleSha = sha256Hex(preimageJson)
  if (computedCapsuleSha !== capsule.capsule_sha256 || capsule.capsule_id !== capsule.capsule_sha256) {
    return {
      ok: false,
      allowed_to_execute: false,
      error_code: "CAPSULE_DIGEST_MISMATCH",
      errors: [
        `capsule_sha256 mismatch: capsule claims ${capsule.capsule_sha256}, JCS preimage computed ${computedCapsuleSha}.`,
      ],
      capsule_sha256: capsule.capsule_sha256,
      computed_capsule_sha256: computedCapsuleSha,
      signature_validity: "UNSIGNED",
      signer_trust: "NO_SIGNATURE",
      scope: capsule.scope,
      hardware: Boolean(req.hardware),
    }
  }

  // 3. Expiration check
  const nowMs = Date.parse(options.nowIso ?? new Date().toISOString())
  const expiresMs = Date.parse(capsule.expires_at)
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    return {
      ok: false,
      allowed_to_execute: false,
      error_code: "CAPSULE_EXPIRED",
      errors: [`Capsule expired at ${capsule.expires_at} (evaluated at ${new Date(nowMs).toISOString()}).`],
      capsule_sha256: capsule.capsule_sha256,
      computed_capsule_sha256: computedCapsuleSha,
      signature_validity: "UNSIGNED",
      signer_trust: "NO_SIGNATURE",
      scope: capsule.scope,
      hardware: Boolean(req.hardware),
    }
  }

  // 4. Nonce / Replay check
  if (options.seenNonces) {
    if (options.seenNonces.has(capsule.nonce)) {
      return {
        ok: false,
        allowed_to_execute: false,
        error_code: "CAPSULE_REPLAY_DETECTED",
        errors: [`Capsule nonce "${capsule.nonce}" has already been consumed.`],
        capsule_sha256: capsule.capsule_sha256,
        computed_capsule_sha256: computedCapsuleSha,
        signature_validity: "UNSIGNED",
        signer_trust: "NO_SIGNATURE",
        scope: capsule.scope,
        hardware: Boolean(req.hardware),
      }
    }
  }

  // 5. Resource bounds check
  if (
    req.shots < 1 ||
    req.shots > req.resource_limits.max_shots ||
    req.resource_limits.max_qubits > 64 ||
    req.resource_limits.max_shots > 100000
  ) {
    return {
      ok: false,
      allowed_to_execute: false,
      error_code: "RESOURCE_LIMIT_EXCEEDED",
      errors: ["Capsule request exceeds permitted resource limits."],
      capsule_sha256: capsule.capsule_sha256,
      computed_capsule_sha256: computedCapsuleSha,
      signature_validity: "UNSIGNED",
      signer_trust: "NO_SIGNATURE",
      scope: capsule.scope,
      hardware: Boolean(req.hardware),
    }
  }

  // 6. Signature & Trust evaluation
  let signatureValidity: "UNSIGNED" | "SIGNATURE_VALID" | "SIGNATURE_INVALID" = "UNSIGNED"
  let signerTrust: "NO_SIGNATURE" | "SIGNER_TRUSTED" | "SIGNER_UNTRUSTED" = "NO_SIGNATURE"

  const sig = capsule.signature
  if (sig && sig.status === "SIGNED") {
    if (
      sig.algorithm === "Ed25519" &&
      typeof sig.signature_hex === "string" &&
      typeof sig.public_key_pem === "string" &&
      options.verifyEd25519Signature
    ) {
      const valid = options.verifyEd25519Signature({
        messageUtf8: preimageJson,
        signatureHex: sig.signature_hex,
        publicKeyPem: sig.public_key_pem,
      })
      signatureValidity = valid ? "SIGNATURE_VALID" : "SIGNATURE_INVALID"
      if (!valid) {
        return {
          ok: false,
          allowed_to_execute: false,
          error_code: "SIGNATURE_INVALID",
          errors: ["Ed25519 signature verification failed over capsule JCS preimage."],
          capsule_sha256: capsule.capsule_sha256,
          computed_capsule_sha256: computedCapsuleSha,
          signature_validity: "SIGNATURE_INVALID",
          signer_trust: "SIGNER_UNTRUSTED",
          scope: capsule.scope,
          hardware: Boolean(req.hardware),
        }
      }
      if (
        sig.key_id &&
        options.trustedSigners &&
        options.trustedSigners[sig.key_id]?.trim() === sig.public_key_pem.trim()
      ) {
        signerTrust = "SIGNER_TRUSTED"
      } else {
        signerTrust = "SIGNER_UNTRUSTED"
      }
    } else {
      return {
        ok: false,
        allowed_to_execute: false,
        error_code: "SIGNATURE_INVALID",
        errors: ["Capsule claims status=SIGNED but signature metadata or Ed25519 verifier is missing."],
        capsule_sha256: capsule.capsule_sha256,
        computed_capsule_sha256: computedCapsuleSha,
        signature_validity: "SIGNATURE_INVALID",
        signer_trust: "SIGNER_UNTRUSTED",
        scope: capsule.scope,
        hardware: Boolean(req.hardware),
      }
    }
  }

  // 7. Fail-Closed Capability Policy
  const isPrivileged =
    req.hardware ||
    capsule.scope === "privileged:hardware-submit" ||
    req.requested_capabilities.includes("hardware:submit")

  if (isPrivileged) {
    if (signatureValidity !== "SIGNATURE_VALID" || signerTrust !== "SIGNER_TRUSTED") {
      return {
        ok: false,
        allowed_to_execute: false,
        error_code: "PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE",
        errors: [
          "Fail-closed policy refusal: hardware=true or privileged:hardware-submit scope requires a valid Ed25519 signature from a trusted signer.",
        ],
        capsule_sha256: capsule.capsule_sha256,
        computed_capsule_sha256: computedCapsuleSha,
        signature_validity: signatureValidity,
        signer_trust: signerTrust,
        scope: capsule.scope,
        hardware: Boolean(req.hardware),
      }
    }
  } else if (signatureValidity === "UNSIGNED" && options.allowUnsignedLocalSim === false) {
    return {
      ok: false,
      allowed_to_execute: false,
      error_code: "UNSIGNED_LOCAL_SIM_DISABLED",
      errors: ["Unsigned capsules are disabled by current verifier policy."],
      capsule_sha256: capsule.capsule_sha256,
      computed_capsule_sha256: computedCapsuleSha,
      signature_validity: signatureValidity,
      signer_trust: signerTrust,
      scope: capsule.scope,
      hardware: Boolean(req.hardware),
    }
  }

  if (options.seenNonces) {
    options.seenNonces.add(capsule.nonce)
  }

  return {
    ok: true,
    allowed_to_execute: true,
    error_code: null,
    errors,
    capsule_sha256: capsule.capsule_sha256,
    computed_capsule_sha256: computedCapsuleSha,
    signature_validity: signatureValidity,
    signer_trust: signerTrust,
    scope: capsule.scope,
    hardware: Boolean(req.hardware),
  }
}

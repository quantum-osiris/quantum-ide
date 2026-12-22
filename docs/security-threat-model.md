# Phase 2 Security & Adversarial Threat Model

## 1. Threat Matrix & Implemented Controls

| Threat ID | Attack Vector | Target Plane | Implemented Mitigation | Verification Test |
| --- | --- | --- | --- | --- |
| **T1** | **Receipt Payload Tampering** (mutating shot counts, seed, noise, source, OpenQASM, or compiler pass hashes after execution) | Verification & Evidence Plane | `verifyEvidenceReceiptBundle` (TS) and `verify_evidence_receipt_bundle` (Python) recompute `source_sha256`, `qasm_sha256`, shot count sum, `output_sha256`, `legacy_v1_output_sha256`, and `receipt_sha256` over the RFC 8785 (JCS) preimage. Even a 1-shot mutation (`00=495, 11=529`) preserving total shots (`1024`) fails with `DIGEST_MISMATCH`. | `tests/phase2-workbench.test.mjs` (`P2-RECEIPT`), `worker/test_phase2_conformance.py`, `scripts/phase2-playwright-acceptance.mjs` |
| **T2** | **Canonicalization Ambiguity & Duplicate-Key Smuggling** (exploiting parser differences on duplicate JSON keys, non-BMP UTF-16 ordering, or `-0` / scientific float formatting) | Verification & Evidence Plane | `parseJsonStrict` (TS) and `parse_json_strict` (Python) reject duplicate keys at any depth, unpaired UTF-16 surrogates, `NaN`/`Infinity`, and leading zeros. `jcsCanonicalize` / `jcs_canonicalize` sort keys by UTF-16 code units (`\uD83D\uDE00` before `\uE000`) and format numbers via ECMA-262 rules. | `tests/phase2-workbench.test.mjs` (`P2-JCS`), `worker/test_phase2_conformance.py` |
| **T3** | **Prototype Pollution via Untrusted JSON** (`{"__proto__": {"polluted": true}}`) | Browser & Node Verifiers | `parseJsonStrict` defines properties via `Object.defineProperty(obj, key, ...)` on a clean object so `"__proto__"` never mutates `Object.prototype`. | `tests/phase2-workbench.test.mjs` (`P2-JCS`) |
| **T4** | **Client-Side Secret Extraction / Forged Hardware Capsules** (extracting a browser key to forge `hardware=true` or `privileged:hardware-submit` capsules) | Browser Workbench & CLI Capsule Handler | Zero private keys exist in client bundles. Browser capsules are `UNSIGNED` (`local:sim-only`). Both `verifyExecutionCapsule` and `worker/osiris_capsule_handler.py` fail closed (`PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE`) when `hardware=true` or `privileged:hardware-submit` is requested without a valid `Ed25519` signature from a trusted key. | `tests/phase2-workbench.test.mjs` (`P2-CAPSULE`), `worker/test_phase2_conformance.py` |
| **T5** | **Capsule Replay & Expiration Bypass** (replaying a captured capsule or nonce) | CLI Capsule Handler | Capsules bind `issued_at`, `expires_at`, and `nonce`. Expired capsules fail with `CAPSULE_EXPIRED`. Reused nonces on altered capsules fail with `CAPSULE_REPLAY_DETECTED`. Identical `capsule_sha256` submissions return the cached result idempotently (`replayed: true`). | `tests/phase2-workbench.test.mjs` (`P2-CAPSULE`), `worker/test_phase2_conformance.py` |
| **T6** | **Localhost Loopback DNS Rebinding & Cross-Origin Drive-By Execution** (malicious webpage POSTing to `http://127.0.0.1:8788`) | Loopback Bridge (`127.0.0.1:8788`) | `LoopbackBridgeService` validates the `Host` header (`403 INVALID_HOST_HEADER`), validates `Origin` against an explicit allowlist (`403 UNTRUSTED_ORIGIN`), enforces a 256 KiB body cap (`413 PAYLOAD_TOO_LARGE`), and requires a short-lived Bearer token issued only after presenting the local terminal pairing code (`POST /v1/pair`). | `worker/test_phase2_conformance.py` (`test_hardened_loopback_bridge_security_and_event_resume`) |
| **T7** | **Evidence Ledger Entry Mutation, Reordering, or Tail Truncation** | Evidence Ledger Plane | `EvidenceLedger` chains every entry via `previous_entry_sha256` from `GENESIS_PREV_HASH` (`"0".repeat(64)`) and hashes each entry's JCS preimage. `verifyLedgerChain(entries, checkpoint)` detects any payload edit, broken link, sequence gap, or tail truncation against a pinned checkpoint. | `tests/phase2-workbench.test.mjs` (`P2-LEDGER`) |
| **T8** | **Stale or Non-Equivalent Copilot Patch Injection** (applying a patch after the user edited the buffer, or silently applying an unverified >8Q patch) | Governed Copilot Tool Loop | Every `GovernedCopilotPatch` binds `baseSourceSha256`. `validatePatchApplication` blocks application if `sha256Hex(activeSource) !== patch.baseSourceSha256` (`STALE_BUFFER_SHA256_MISMATCH`), rejects `NOT_EQUIVALENT` patches, and requires explicit operator confirmation for `STATE-SPECIFIC AGREEMENT` or `UNVERIFIED-EQUIVALENCE`. | `tests/phase2-workbench.test.mjs` (`P2-COPILOT-GOVERNED-PATCH`) |

---

## 2. Content Security Policy (enforced baseline + Report-Only)

`next.config.mjs` attaches two headers:

- **Enforced `Content-Security-Policy`:**
  - `object-src 'none'`
  - `script-src 'self' 'unsafe-inline'`, plus `'unsafe-eval'` only under `next dev` and `https://vercel.live` only on
    Vercel preview deployments
  - `worker-src 'self' blob:`
  - `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`

  Pages are prerendered without per-request nonces, so Next.js's inline bootstrap scripts need `'unsafe-inline'`. The
  policy still blocks third-party script origins, `eval` in production, plugins, framing and `<base>` hijacking.
  `instrumentation-client.ts` sets zod to `jitless`, so its `new Function` probe never trips `script-src`.
  `tests/csp-policy.test.mjs` pins all of this.

- **`Content-Security-Policy-Report-Only`:** the comprehensive policy. It limits `worker-src` to `'self' blob:` and
  `connect-src` to `'self'`, optional loopback `http://127.0.0.1:8788`, Supabase, Zenodo and the GitHub APIs.
  - The only Report-Only violation seen across all 41 static routes (2026-12-22) is the HDR environment map that
    `components/dna-helix-background.tsx` fetches from raw.githack.com.
  - Self-host it before enforcing this policy.

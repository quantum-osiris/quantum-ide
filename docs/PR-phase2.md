# Draft Pull Request — Phase 2: Governed Execution, RFC 8785 Evidence Receipts, Dual-Language Verifiers, Evidence Ledger & OSIRIS CLI Capsule Bridge

- **Branch:** `feat/workbench-pipeline`
- **Base Commit (Phase 1):** `f712d050b1fae280ab8e72eb0b63c4fb9cd3ba1e`
- **Scope:** Phase 2 (Governed Execution, RFC 8785 JCS Receipt Engine, TS + Python Verifiers, Append-Only Evidence Ledger, OSIRIS CLI Capsule Protocol & Reference Loopback Handler, Scientific QEC Validation Suite, Governed Copilot Tool Loop, and 2–12Q Benchmarks). Phase 3 remains deferred pending explicit approval.

---

## Summary of Changes

1. **Versioned Schemas (`schemas/*.schema.json`):**
   - Added `execution-request.schema.json`, `execution-result.schema.json`, `evidence-receipt.schema.json`, `execution-capsule.schema.json`, and `execution-event.schema.json`.
2. **RFC 8785 (JCS) Canonicalizer, Strict I-JSON Parser & Dual-Language Receipt Verifier:**
   - Implemented `lib/osiris/jcs.ts` and `lib/quantum/evidence-receipt.ts` (TypeScript) and `worker/osiris_receipt_verifier.py` (Python).
   - Enforces UTF-16 code unit key sorting (`\uD83D\uDE00` before `\uE000`, `"00"` before `"11"`), ECMA-262 number formatting, duplicate-key rejection at any nesting depth, unpaired-surrogate rejection, and prototype-pollution protection.
   - Preserves byte-for-byte backward compatibility for legacy v1 (`receipt_version: "1.0"`) receipts (`bb6158...` and `174437...` on the Bell fixture) while computing RFC 8785 JCS `osiris.evidence-receipt.v2` receipts and 6 independent verification dimensions (`payload_integrity`, `signature_validity`, `signer_trust`, `ledger_inclusion`, `execution_provenance`, `hardware_provenance`).
3. **Append-Only Hash-Chained Evidence Ledger (`lib/osiris/evidence-ledger.ts`):**
   - Records `EXECUTION_INTENT` before execution, `AUTH_DISPOSITION`, `EXECUTION_START`, terminal `RESULT_*`, and `RECEIPT_INCLUDED` with JCS entry hashes, duplicate `idempotency_key` replay/conflict detection, and chain + checkpoint truncation verification.
4. **OSIRIS CLI Capsule Protocol & Reference Loopback Handler (`lib/osiris/capsule.ts`, `worker/osiris_capsule_handler.py`):**
   - Browser capsules default to `UNSIGNED` (`local:sim-only`, zero client secrets).
   - Pure-stdlib RFC 8032 Ed25519 implementation in `worker/osiris_capsule_handler.py` interoperates 100% with Node `node:crypto` SPKI/PKCS#8 PEM keys.
   - Enforces fail-closed refusal (`PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE`) when `hardware=true` or `privileged:hardware-submit` is requested without a trusted Ed25519 signature.
   - Hardened loopback bridge (`127.0.0.1:8788`) enforces `Host` header validation, `Origin` allowlist, explicit local pairing code (`POST /v1/pair`), 256 KiB payload limit, and cursor-resumable `osiris.execution-event.v1` streaming.
5. **Scientific Validation, Equivalence Semantics & Governed Copilot Tool Loop:**
   - Expanded `lib/quantum/adaptive-qec.ts` with a 14-case scientific validation suite (`runAdaptiveQecValidationSuite`) covering all 3 single-qubit $X$ error locations, logical basis/superposition preservation, weight-2 $X$ negative controls, phase-flip $Z$ negative control, and noisy QCCD/Heron regimes.
   - Added explicit equivalence classifications (`UNITARY_EQUIVALENT`, `STATE-SPECIFIC AGREEMENT`, `UNVERIFIED-EQUIVALENCE`, `NOT_EQUIVALENT`) in `lib/quantum/equivalence.ts`.
   - Added `lib/osiris/copilot-tools.ts` and wired the offline deterministic Copilot tool loop into `components/workbench/osiris-copilot-panel.tsx` and `app/api/osiris/copilot/route.ts` with `baseSourceSha256` stale-buffer protection, non-unitary confirmation gating, and 1-click Undo.
6. **Phase 2 Workbench UI (`components/workbench/evidence-receipt-tab.tsx`, `components/workbench/run-in-cli-modal.tsx`, `components/workbench/osiris-ide-workbench.tsx`):**
   - Added the 4th output tab **`Evidence Receipt (RFC 8785)`**, user-selectable `Seed` input (default `42`), explicit **STALE** badge when code or parameters change, and the **`Run in osiris-cli`** modal (auto-triggered for $>12$Q circuits, `Deep QEC (CLI)`, or `hardware=true (CLI)`).

---

## Verification & Quality Gates

- `pnpm install --frozen-lockfile` (`0` lockfile diffs)
- `pnpm test` (`373 passed, 0 failed`)
- `python3 -B -m unittest discover -s osiris/tests` (`23 passed`)
- `/home/osiris/.venvs/osiris/bin/python -B -m unittest discover -s worker -p 'test_*.py'` (`33 passed`, including `worker/test_phase2_conformance.py`)
- `pnpm exec tsc --noEmit` (`0 errors`)
- `pnpm run lint` (`0 errors`)
- `pnpm run build` (`exit 0`)
- `node scripts/phase2-benchmarks.mjs` (`2Q, 5Q, 8Q, 10Q, 12Q` benchmarks recorded in `docs/phase2-benchmark-results.md`)
- `node scripts/phase2-playwright-acceptance.mjs` (offline anonymous Bell run, receipt download, TS + Python verification, 1-shot tamper failure, Copilot patch + undo, 13Q capsule modal handoff, mobile dialog)

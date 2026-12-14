# Evidence Provenance — digest preimages and trust boundaries (Phase 7 §2)

Every digest below has an exact, reproducible preimage. Anything not listed here is
not a provenance anchor.

| Digest | Preimage | Produced by | Verified by |
|---|---|---|---|
| File SHA-256 (`file_sha256`) | Raw bytes of the file, `sha256sum` | filesystem | EVIDENCE-MANIFEST.json |
| `receipt_sha256` (canonical receipt SHA-256) | SHA-256 over the RFC 8785 JCS serialization of `extractReceiptV2Preimage(receipt)` — i.e. the receipt object **minus** `receipt_id`, `receipt_sha256`, `signature`, `ledger_proof` | `buildEvidenceReceiptV2` / `osiris_capsule_handler.py` | `verifyEvidenceReceiptBundle` (TS) and `verify_evidence_receipt_bundle` (Python, independent JCS) |
| `output_sha256` (result artifact SHA-256) | SHA-256 over JCS of `output_digest` = `{counts, probabilities, entropy_bits, parity_expectation}` | same | same |
| `source_sha256` / `qasm_sha256` (execution-input SHA-256) | SHA-256 over the UTF-8 bytes of the DNA-Lang source / emitted OpenQASM 3.0 | compiler | both verifiers + CI gate (`verify_osiris_pr.py` QASM binding) |
| `source_tree_sha256` | SHA-256 over the sorted list of per-file SHA-256 of all source files (excl. `.git`, `.next`, `node_modules`, `__pycache__`, `.env*`) | clean-room script | recorded in REQUIREMENTS-TRACEABILITY.json (clean-room: `750927eb…`) |
| `dirty_patch_sha256` (source snapshot / canonical patch digest) | SHA-256 over the raw output of `git diff --binary` — binds **uncommitted** modifications to receipts; a base commit hash alone is insufficient | `scripts/ship-advantage-claims.mjs`, carried in `verification_extension.source_snapshot` | any recipient can recompute with `git diff --binary \| sha256sum` |
| `verification_extension_sha256` | SHA-256 over JCS of the `verification_extension` object (`dna-lang.provenance-extension.v2`) | receipt builder | both verifiers (sidecar hash check) |
| `manifest_rfc8785_sha256` | SHA-256 over JCS of the manifest object without that field | `ship-advantage-claims.mjs` | recompute from `evidence/advantage-claims-manifest.json` |
| Ed25519 `signature.signature_hex` | Ed25519 signature over the canonical JCS preimage bytes (`receipt_preimage_json`) | capsule handler with `--sign-key` | verifier `signature_validity=SIGNATURE_VALID`, `signer_trust` requires trusted-signer policy |

## Trust boundary

- **Unsigned hash integrity** proves only that bytes match a digest. It does not
  authenticate the producer: `receipt_sha256` is self-attested unless `signature`
  is `SIGNED` with a trusted `key_id`/`public_key_pem`.
- **Authenticated provenance** additionally requires the Ed25519 signature over
  the canonical preimage and ledger inclusion (`ledger_proof`), which this
  phase does not claim (`NOT_IN_LEDGER` on all current receipts).
- Execution class is enforced fail-closed: `executor.hardware=true` without the
  G2/G4/G5 release requirements (shots ≥ 4096, trials ≥ 5, bootstrap CI, permutation
  p-value, provider job id, explicit physical backend id, routing/DD telemetry)
  is rejected by `validateHardwareReleaseRequirements` in both languages.

## Rejection behavior (all verified by tests)

Empty / malformed / tampered / replayed / ambiguous / unsupported artifacts are
rejected: 0-byte placeholders → `MALFORMED_PAYLOAD`; mutated counts →
`DIGEST_MISMATCH`; the legacy `osiris.rfc8785.v1` wrapper → unsupported schema;
identical async requests → `replayed=true` without re-execution.

## Correlated-defect analysis

The TS generator and TS verifier share `lib/osiris/jcs.ts`; that same-language
self-consistency is **not** treated as independent verification. The independent
control is the Python verifier (`worker/osiris_receipt_verifier.py`), a separate
stdlib JCS implementation that accepts the TS-generated receipts bit-for-bit, plus
golden-vector tests in `worker/test_receipt_provenance_defaults.py`.

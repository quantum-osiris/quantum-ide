# OSIRIS Evidence Receipt Specification (`osiris.evidence-receipt.v2` & Legacy `v1`)

- **Schema ID:** `https://quantumagentlab.com/schemas/evidence-receipt.schema.json`
- **Schema Version:** `osiris.evidence-receipt.v2`
- **Canonicalization:** RFC 8785 JSON Canonicalization Scheme (`RFC-8785-JCS`)
- **TypeScript Implementation:** `lib/osiris/jcs.ts`, `lib/quantum/evidence-receipt.ts`
- **Python Implementation:** `worker/osiris_receipt_verifier.py`

---

## 1. RFC 8785 (JCS) Canonicalization Rules

Both the TypeScript and Python implementations enforce strict RFC 8785 and RFC 7493 (I-JSON) rules:

1. **Strict Ingestion (`parseJsonStrict` / `parse_json_strict`):**
   - Rejects duplicate object keys at any nesting level.
   - Rejects `NaN`, `Infinity`, `-Infinity`, leading zeros, trailing tokens, and unpaired UTF-16 surrogates (`U+D800..U+DFFF`).
   - Defines parsed object properties safely so `"__proto__"` cannot mutate `Object.prototype`.
2. **UTF-16 Code Unit Key Sorting (RFC 8785 §3.2.3):**
   - Object keys are sorted by 16-bit UTF-16 code unit sequence (`compareUtf16CodeUnits` in TS; `s.encode("utf-16-be")` in Python).
   - Non-BMP characters above `U+FFFF` (e.g., `U+1F600` `\uD83D\uDE00`) sort before BMP characters above `U+DFFF` (e.g., `U+E000`).
   - Numeric-looking keys (e.g., `"00"`, `"10"`, `"11"`, `"2"`) sort strictly by UTF-16 code units (`"00"`, `"10"`, `"11"`, `"2"`), overriding V8's default `OwnPropertyKeys` integer-index ordering.
3. **IEEE-754 Number Formatting (RFC 8785 §3.2.2.3):**
   - Follows ECMA-262 `Number.prototype.toString()` (`-0.0` $\to$ `"0"`, fixed decimal for $10^{-6} \le |x| < 10^{21}$, scientific notation outside that range).

---

## 2. Canonical Preimage of `osiris.evidence-receipt.v2`

Given an `EvidenceReceiptV2` object, `extractReceiptV2Preimage(receipt)` extracts the exact canonical preimage fields:

- `schema_version`: `"osiris.evidence-receipt.v2"`
- `canonicalization`: `"RFC-8785-JCS"`
- `evidence_class`: `"SIMULATED" | "MODELED" | "ESTIMATED" | "HARDWARE_VERIFIED"`
- `scientific_validity`: `"NOT_ESTABLISHED_BY_RECEIPT"`
- `created_at`: ISO-8601 UTC timestamp
- `executor`: `{ engine, version, execution_mode, hardware, prng }`
- `source_sha256`: 64-hex SHA-256 of UTF-8 source code
- `qasm_sha256`: 64-hex SHA-256 of UTF-8 lowered OpenQASM 3.0
- `compiler_passes`: ordered array of `{ name, order, input_sha256, output_sha256, equivalence_status }`
- `execution_parameters`: `{ num_qubits, shots, seed, noise: { depolarizing, dephasing, readout } }`
- `output_digest`: `{ counts, probabilities, entropy_bits, parity_expectation }`
- `output_sha256`: `sha256Hex(jcsCanonicalize(output_digest))`
- `legacy_v1_output_sha256`: byte-compatible v1 output SHA-256
- `legacy_v1_receipt_sha256`: byte-compatible v1 receipt SHA-256

The self-referential and post-digest fields (`receipt_id`, `receipt_sha256`, `signature`, `ledger_proof`) are excluded from the preimage. Then:

$$\text{receipt\_sha256} = \text{SHA-256}_{\text{hex}}\left(\text{ UTF-8 }\left(\text{JCS}(\text{preimage})\right)\right)$$

---

## 3. Six Independent Verification Dimensions

Verifiers (`verifyEvidenceReceiptBundle` in TypeScript and `verify_evidence_receipt_bundle` in Python) never collapse verification into an undifferentiated boolean. Every verification report returns six explicit dimensions:

| Dimension | Allowed States | Meaning |
| --- | --- | --- |
| `payload_integrity` | `INTEGRITY_VERIFIED`, `DIGEST_MISMATCH`, `MALFORMED_PAYLOAD` | Whether `source_sha256`, `qasm_sha256`, `output_sha256`, shot sum, `legacy_v1_output_sha256`, and `receipt_sha256` match recomputed digests. |
| `signature_validity` | `UNSIGNED`, `SIGNATURE_VALID`, `SIGNATURE_INVALID` | Whether an optional Ed25519 signature verifies over the canonical JCS preimage. |
| `signer_trust` | `NO_SIGNATURE`, `SIGNER_TRUSTED`, `SIGNER_UNTRUSTED` | Whether `signature.key_id` and `public_key_pem` match an entry in the caller's trusted signer registry. |
| `ledger_inclusion` | `NOT_IN_LEDGER`, `INCLUDED_VERIFIED`, `INCLUSION_UNVERIFIED`, `INCLUSION_MISMATCH` | Whether `ledger_proof` verifies against a hash-chained ledger. `INCLUDED_VERIFIED` only comes from the `verifyLedgerProof` callback (a ledger the caller vouches for, e.g. the in-session `EvidenceLedger`). Caller-supplied, unsigned `ledgerEntries` / checkpoints that match give `INCLUSION_UNVERIFIED`, the same result `osiris verify-receipt --ledger --checkpoint` gives. |
| `execution_provenance` | `SIMULATED`, `MODELED`, `ESTIMATED`, `HARDWARE_VERIFIED` | Provenance class of the underlying computation. |
| `hardware_provenance` | `SIMULATION_ONLY`, `HARDWARE_ATTESTED`, `HARDWARE_UNVERIFIED` | `HARDWARE_ATTESTED` requires `hardware=true`, `HARDWARE_VERIFIED`, `SIGNATURE_VALID`, and `SIGNER_TRUSTED`. |

---

## 4. Reference Bell Fixture Digests (`bell-2q`, 1,024 shots, seed 42, 0 noise)

- **Timestamp:** `2026-11-30T00:00:00.000Z`
- **Counts:** `{"00": 494, "11": 530}`
- **`source_sha256`:** `9f9c2d93bdcdab0e8532a1021992d0d98d13ea950f2b909a4951e3670c646151`
- **`qasm_sha256`:** `d968a17773b836bfcab2ce5eebf273c94697438547217c362f734c9c94bb0ffa`
- **`legacy_v1_output_sha256`:** `bb6158efeec83f680a220036ff9fb59b889e6172094854f5951c65ea4474f5e1`
- **`legacy_v1_receipt_sha256`:** `174437a509c496cc80541f1e99b5413cf19e4717abc8bd0dbe907ab0ec57ec9f`
- **`output_sha256` (v2 RFC 8785 JCS):** `75aaceb741ced419dcf46139e6147fac764a2967c36a8b8e31a6b19562af4293`
- **`receipt_sha256` (v2 RFC 8785 JCS, `web-worker-ts`):** `6b51f3e2762fab660f9ffa34af7b8d1117445ef216552dde595ca594e09628b9`

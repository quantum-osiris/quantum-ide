# OSIRIS CLI Execution Capsule Specification (`osiris.execution-capsule.v1`)

- **Schema ID:** `https://quantumagentlab.com/schemas/execution-capsule.schema.json`
- **Schema Version:** `osiris.execution-capsule.v1`
- **Canonicalization:** `RFC-8785-JCS` (JSON Canonicalization Scheme, RFC 8785)
- **TypeScript Producer/Verifier:** `lib/osiris/capsule.ts`
- **Python Reference Handler:** `worker/osiris_capsule_handler.py`

---

## 1. Purpose & Sibling Repository Status

When a browser workbench circuit exceeds the 12-qubit in-browser statevector limit (`MAX_QUBITS = 12`), requests deeper QEC syndrome decoding, or sets `hardware=true`, the browser packages the execution request into a deterministic, content-addressed **Execution Capsule** (`osiris.execution-capsule.v1`).

> [!IMPORTANT]
> `osiris-cli` implements `osiris run --capsule <path>` (`osiris_cli/execution_capsule.py`). It takes the capsule **file**, recomputes `capsule_sha256`, and rejects a mismatch; a bare digest is not accepted. Verified 2026-12-04 against a capsule from `buildExecutionCapsule` with the Run-in-CLI dialog's parameters: Bell seed 42, 1024 shots gave `00: 494, 11: 530`, a repeat run returned `CAPSULE_REPLAY_DETECTED`, and `osiris verify-receipt` passed. `worker/osiris_capsule_handler.py` remains the in-repo reference implementation.

---

## 2. Capsule Envelope & Canonical Preimage

An `ExecutionCapsuleV1` document contains:

```json
{
  "schema_version": "osiris.execution-capsule.v1",
  "capsule_id": "<64-hex-sha256>",
  "capsule_sha256": "<64-hex-sha256>",
  "canonicalization": "RFC-8785-JCS",
  "issuer": "quantumagentlab.browser-workbench",
  "issued_at": "2026-11-30T00:00:00.000Z",
  "expires_at": "2026-11-30T01:00:00.000Z",
  "nonce": "<16..128 char idempotency nonce>",
  "scope": "local:sim-only",
  "handoff_reason": "QUBIT_COUNT_EXCEEDS_BROWSER_LIMIT",
  "request": {
    "schema_version": "osiris.execution-request.v1",
    "request_id": "req-...",
    "template_id": "bell-2q",
    "source": "...",
    "source_sha256": "<64-hex-sha256>",
    "qasm": "OPENQASM 3.0; ...",
    "qasm_sha256": "<64-hex-sha256>",
    "shots": 1024,
    "seed": 42,
    "noise": { "depolarizing": 0, "dephasing": 0, "readout": 0 },
    "target": "osiris-cli-local",
    "hardware": false,
    "compiler_passes": [
      {
        "name": "lower-to-openqasm3",
        "order": 0,
        "input_sha256": "<source_sha256>",
        "output_sha256": "<qasm_sha256>",
        "equivalence_status": "IDENTITY"
      }
    ],
    "requested_capabilities": ["sim:statevector", "cli:local-sim"],
    "resource_limits": {
      "max_qubits": 32,
      "max_shots": 100000,
      "timeout_ms": 60000,
      "max_memory_mb": 2048
    }
  },
  "signature": {
    "status": "UNSIGNED",
    "algorithm": null,
    "key_id": null,
    "public_key_pem": null,
    "signature_hex": null
  }
}
```

### Canonical Preimage Rule
`capsule_sha256` (and `capsule_id`, which must equal `capsule_sha256`) is the lowercase hexadecimal SHA-256 of the UTF-8 bytes of `jcsCanonicalize(preimage)`, where `preimage` contains:
- `schema_version`
- `canonicalization`
- `issuer`
- `issued_at`
- `expires_at`
- `nonce`
- `scope`
- `handoff_reason`
- `request`

The post-digest fields `capsule_id`, `capsule_sha256`, and `signature` are excluded from the preimage.

---

## 3. Authentication & Fail-Closed Capability Policy

1. **Zero Browser Secrets:** The browser bundle never holds any private signing key. Browser-generated capsules always emit `signature.status = "UNSIGNED"`.
2. **Local Simulation Scope (`local:sim-only`, `local:qec-decode` with `hardware: false`):**
   - Permitted when `UNSIGNED` in local developer mode (`allow_unsigned_local_sim = True`), provided `source_sha256`, `qasm_sha256`, `capsule_sha256`, expiration, nonce uniqueness, and resource limits all pass.
3. **Privileged / Hardware Scope (`privileged:hardware-submit` or `request.hardware === true`):**
   - **Fail-Closed Gate:** Requires `signature.status === "SIGNED"`, `algorithm === "Ed25519"`, a valid RFC 8032 Ed25519 signature over the canonical JCS preimage, and `key_id` matching an explicitly trusted SPKI public key in `trusted_signers`.
   - Any unsigned, invalidly signed, or untrusted capsule requesting `hardware=true` or `privileged:hardware-submit` is rejected with `PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE`.
4. **Replay & Expiration Defense:**
   - Capsules with `now >= expires_at` fail closed with `CAPSULE_EXPIRED`.
   - Reusing a consumed `nonce` on a different capsule fails closed with `CAPSULE_REPLAY_DETECTED`.
   - Re-submitting the identical `capsule_sha256` returns the cached completed execution outcome idempotently (`replayed: true`) without re-executing.

---

## 4. CLI & Hardened Loopback Bridge Protocol

### Offline CLI Commands
```bash
# Verify a capsule without executing
python3 worker/osiris_capsule_handler.py verify --capsule ./osiris-capsule-<short>.json

# Execute a capsule and write the RFC 8785 Evidence Receipt bundle
python3 worker/osiris_capsule_handler.py run --capsule ./osiris-capsule-<short>.json --out ./receipt-bundle.json
```

### Hardened Loopback Bridge (`127.0.0.1:8788`)
- Binds strictly to `127.0.0.1` or `localhost` (refuses non-loopback interfaces).
- **DNS Rebinding Defense:** Rejects requests whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>` (`403 INVALID_HOST_HEADER`).
- **Cross-Origin Defense:** Rejects requests with an `Origin` header outside `{"http://localhost:3000", "http://127.0.0.1:3000", "https://quantumagentlab.com"}` (`403 UNTRUSTED_ORIGIN`).
- **Explicit Pairing Ceremony:** `POST /v1/pair` requires the local terminal pairing code (`X-OSIRIS-Pairing-Code`) and issues a 15-minute scoped Bearer token.
- **Resumable Event Stream (`osiris.execution-event.v1`):** `GET /v1/capsules/<capsule_sha256>/events?after=<sequence>` returns ordered events (`CAPSULE_ACCEPTED`, `AUTH_VERIFIED`, `EXECUTION_STARTED`, `EXECUTION_COMPLETED`, `RECEIPT_GENERATED`) after sequence `after`.

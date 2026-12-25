#!/usr/bin/env python3
"""
OSIRIS Independent RFC 8785 (JCS) Canonicalizer & Evidence Receipt Verifier (Python).

Verifies both:
- `osiris.evidence-receipt.v2` / `osiris.evidence-bundle.v2` (RFC 8785 JSON Canonicalization Scheme)
- Legacy v1 (`receipt_version: "1.0"`) execution receipts

Can be invoked as a standalone CLI verifier:
    python3 worker/osiris_receipt_verifier.py path/to/receipt-bundle.json
or imported by `worker/test_phase2_conformance.py` and `worker/osiris_capsule_handler.py`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
from decimal import Decimal
from typing import Any, Callable

HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
RECEIPT_DISCLAIMER = (
    "Cryptographic receipt verification proves payload integrity and deterministic hash binding under "
    "RFC 8785 (JCS). It does not by itself establish external hardware execution or scientific validity."
)


def has_unpaired_surrogate(s: str) -> bool:
    for ch in s:
        code = ord(ch)
        if 0xD800 <= code <= 0xDFFF:
            return True
    return False


def utf16_code_unit_sort_key(s: str) -> bytes:
    """
    RFC 8785 §3.2.3 requires object member names to be sorted by UTF-16 code units.
    Encoding as big-endian UTF-16 (`utf-16-be`) produces the exact 16-bit code units
    (including surrogate pairs for code points > U+FFFF) in big-endian byte order.
    """
    if has_unpaired_surrogate(s):
        raise TypeError("RFC 8785 JCS rejects strings containing unpaired UTF-16 surrogates.")
    return s.encode("utf-16-be")


def jcs_format_string(s: str) -> str:
    if not isinstance(s, str):
        raise TypeError(f"Expected str, got {type(s).__name__}")
    if has_unpaired_surrogate(s):
        raise TypeError("RFC 8785 JCS rejects strings containing unpaired UTF-16 surrogates.")
    out = ['"']
    for ch in s:
        code = ord(ch)
        if code == 0x22:
            out.append('\\"')
        elif code == 0x5C:
            out.append("\\\\")
        elif code == 0x08:
            out.append("\\b")
        elif code == 0x09:
            out.append("\\t")
        elif code == 0x0A:
            out.append("\\n")
        elif code == 0x0C:
            out.append("\\f")
        elif code == 0x0D:
            out.append("\\r")
        elif code < 0x20:
            out.append(f"\\u{code:04x}")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def jcs_format_number(val: int | float) -> str:
    """
    Format an IEEE-754 double according to RFC 8785 §3.2.2.3 / ECMA-262 §6.1.6.1.20 Number::toString.
    """
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise TypeError(f"RFC 8785 JCS expected finite number, got {type(val).__name__}")
    f = float(val)
    if math.isnan(f) or math.isinf(f):
        raise TypeError(f"RFC 8785 JCS rejects non-finite number: {val}")
    if f == 0.0:
        return "0"

    negative = f < 0
    abs_f = -f if negative else f

    # Python 3's float repr uses the shortest round-trip decimal representation (David Gay / Ryū)
    d = Decimal(repr(abs_f)).normalize()
    sign, digits_tuple, exp = d.as_tuple()
    s = "".join(str(x) for x in digits_tuple)
    # Remove any trailing zeros after normalize (Decimal('0E+2').normalize() -> digits=(0,))
    s = s.rstrip("0") or "0"
    k = len(s)
    # Value is int(s) * 10**exp, so in ECMA-262 notation 0.s * 10**n where n = exp + k
    # Wait: if d = Decimal('100'), normalize() gives digits=(1,), exp=2 -> k=1, n = 2 + 1 = 3.
    # Need to use the original un-stripped exponent when digits were stripped:
    raw_digits = "".join(str(x) for x in digits_tuple)
    n = exp + len(raw_digits)
    s = raw_digits.rstrip("0") or "0"
    k = len(s)

    if k <= n <= 21:
        body = s + ("0" * (n - k))
    elif 0 < n <= 21 and n < k:
        body = s[:n] + "." + s[n:]
    elif -5 <= n <= 0:
        body = "0." + ("0" * (-n)) + s
    else:
        mant = s[0] if k == 1 else s[0] + "." + s[1:]
        sci_exp = n - 1
        exp_sign = "+" if sci_exp > 0 else "-"
        body = f"{mant}e{exp_sign}{abs(sci_exp)}"

    return f"-{body}" if negative else body


def jcs_canonicalize(value: Any) -> str:
    """
    Serialize a Python JSON value to its canonical RFC 8785 (JCS) UTF-8 string.
    """
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return jcs_format_number(value)
    if isinstance(value, str):
        return jcs_format_string(value)
    if isinstance(value, list):
        return "[" + ",".join(jcs_canonicalize(item) for item in value) + "]"
    if isinstance(value, dict):
        for k in value.keys():
            if not isinstance(k, str):
                raise TypeError(f"RFC 8785 JCS object keys must be strings, got {type(k).__name__}")
        sorted_keys = sorted(value.keys(), key=utf16_code_unit_sort_key)
        parts: list[str] = []
        for k in sorted_keys:
            parts.append(f"{jcs_format_string(k)}:{jcs_canonicalize(value[k])}")
        return "{" + ",".join(parts) + "}"
    raise TypeError(f"RFC 8785 JCS rejects non-JSON type: {type(value).__name__}")


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def jcs_sha256_hex(value: Any) -> str:
    return sha256_hex(jcs_canonicalize(value))


def parse_json_strict(raw: str, max_bytes: int = 1024 * 1024) -> Any:
    """
    Strict RFC 8259 / I-JSON (RFC 7493) parser:
    - Rejects duplicate keys at any object nesting level
    - Rejects NaN, Infinity, -Infinity
    - Rejects unpaired UTF-16 surrogates
    - Enforces byte size limit
    """
    if not isinstance(raw, str):
        raise ValueError("JSON input must be a string.")
    raw_bytes = raw.encode("utf-8", errors="surrogatepass")
    if len(raw_bytes) > max_bytes:
        raise ValueError(f"JSON payload exceeds maximum size ({len(raw_bytes)} > {max_bytes} bytes).")

    def reject_duplicate_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        obj: dict[str, Any] = {}
        for k, v in pairs:
            if has_unpaired_surrogate(k):
                raise ValueError(f"String key contains unpaired UTF-16 surrogate: {k!r}")
            if isinstance(v, str) and has_unpaired_surrogate(v):
                raise ValueError("String value contains unpaired UTF-16 surrogate.")
            if k in obj:
                raise ValueError(f'Duplicate object key "{k}" rejected by strict I-JSON / RFC 8785 parser.')
            obj[k] = v
        return obj

    def reject_constants(const_str: str) -> Any:
        raise ValueError(f"Non-standard JSON constant rejected: {const_str}")

    parsed = json.loads(
        raw,
        object_pairs_hook=reject_duplicate_pairs,
        parse_constant=reject_constants,
    )
    _check_json_values(parsed)
    return parsed


def _check_json_values(val: Any) -> None:
    # parse_constant does not catch valid JSON numerals that overflow binary64.
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        try:
            if not math.isfinite(val):
                raise ValueError("JSON number must be finite in binary64.")
        except OverflowError as exc:
            raise ValueError("JSON integer exceeds the finite binary64 range.") from exc
    elif isinstance(val, str):
        if has_unpaired_surrogate(val):
            raise ValueError("JSON string contains unpaired UTF-16 surrogate.")
    elif isinstance(val, list):
        for item in val:
            _check_json_values(item)
    elif isinstance(val, dict):
        for k, v in val.items():
            if has_unpaired_surrogate(k):
                raise ValueError("JSON key contains unpaired UTF-16 surrogate.")
            _check_json_values(v)


# ── Legacy v1 Digest Helpers ──────────────────────────────────────────────────


def _ecmascript_own_property_key(k: str) -> tuple[int, int | str]:
    """
    Reproduce ECMAScript [[OwnPropertyKeys]] enumeration order used by V8's
    `JSON.stringify(Object.fromEntries(...))` in legacy v1 receipts:
    array index keys (canonical uint32 strings like "0", "1", "11") are enumerated
    first in ascending numeric order, followed by non-index strings (like "00", "01")
    in lexicographical order.
    """
    if k == "0" or (k.isdigit() and not k.startswith("0")):
        val = int(k)
        if 0 <= val < 0xFFFFFFFF:
            return (0, val)
    return (1, k)


def compute_legacy_v1_output_sha256(
    counts: dict[str, int],
    shots: int,
    seed: int,
    noise: dict[str, float],
    num_qubits: int,
    qasm_sha256: str,
) -> str:
    sorted_counts = {k: counts[k] for k in sorted(counts.keys(), key=_ecmascript_own_property_key)}
    payload = {
        "counts": sorted_counts,
        "noise": {
            "depolarizing1Q": noise["depolarizing1Q"],
            "depolarizing2Q": noise["depolarizing2Q"],
            "readoutError": noise["readoutError"],
        },
        "numQubits": num_qubits,
        "qasmSha256": qasm_sha256,
        "seed": seed,
        "shots": shots,
    }
    canonical = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    return sha256_hex(canonical)


def compute_legacy_v1_receipt_sha256(
    *,
    engine: str,
    output_sha256: str,
    qasm_sha256: str,
    seed: int,
    shots: int,
    source_sha256: str,
    timestamp: str,
) -> str:
    payload = {
        "engine": engine,
        "evidence_class": "SIMULATED",
        "hardware": False,
        "output_sha256": output_sha256,
        "qasm_sha256": qasm_sha256,
        "seed": seed,
        "shots": shots,
        "source_sha256": source_sha256,
        "timestamp": timestamp,
    }
    canonical = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    return sha256_hex(canonical)


def extract_receipt_v2_preimage(receipt: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "schema_version",
        "canonicalization",
        "evidence_class",
        "scientific_validity",
        "created_at",
        "executor",
        "source_sha256",
        "qasm_sha256",
        "compiler_passes",
        "execution_parameters",
        "output_digest",
        "output_sha256",
        "legacy_v1_output_sha256",
        "legacy_v1_receipt_sha256",
    )
    return {k: receipt[k] for k in keys if k in receipt}


# ── Fail-closed PHYSICAL_QPU release gate (audit G2/G4/G5) ─────────────────────

MIN_HARDWARE_SHOTS = 4096
MIN_HARDWARE_TRIALS = 5
_MAX_SAFE_INTEGER = 2**53 - 1
_BACKEND_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$")
# Broker/device aliases that must never be accepted as a physical backend id (G2).
BROKER_ALIAS_DENYLIST = frozenset({
    "cpu", "gpu", "mps.cpu", "mps.gpu", "pauli-path", "pauli-path.gpu",
    "quantum", "mps", "pps", "pps.cpu", "pps.gpu", "sim", "simulator", "mock", "test",
})


# Mirror lib/quantum/research-backends.ts. Verifying a historical receipt
# does not authorize dispatch to its backend.
def _compact_backend(value: str) -> str:
    return re.sub(r"[\s._:/-]+", "", value.lower())


def is_offline_quantinuum_backend(value: str) -> bool:
    name = _compact_backend(value)
    return (
        re.search(r"(?:helios|h[12])[ ._:/-]*[0-9]+(?:sc|le|e|elite)(?:$|[^a-z0-9])", value.lower()) is not None
        or "quantinuumapioffline" in name
        or re.search(r"(?:helios|h[12])[0-9]*(?:sc|e|le|elite|emulator|simulator|syntaxchecker)$", name) is not None
        or name in {
            "quantinuum", "quantinuumnexus", "quantinuumqccdalltoall",
            "qnexus", "nexus", "helios", "h1", "h2", "qccd", "selene",
        }
    )


def is_retired_target(value: object) -> bool:
    if not isinstance(value, str):
        return False
    name = _compact_backend(value)
    return (
        is_offline_quantinuum_backend(value)
        or re.search(r"quantinuum|honeywell|helios", name) is not None
        or re.fullmatch(r"(?:qnexus|nexus|(?:systemmodel|nexus)?h[12][0-9]*)", name) is not None
        or re.search(r"(?:^|[\s._:/-])(?:nexus|h[12])(?:$|[\s._:/-])", value.lower()) is not None
    )


def is_physical_backend_id(value: object) -> bool:
    """Match the router's identifier policy. Provider confirmation is separate."""
    return (
        isinstance(value, str)
        and _BACKEND_ID_RE.fullmatch(value) is not None
        and value.lower() not in BROKER_ALIAS_DENYLIST
        and not is_offline_quantinuum_backend(value)
    )


def validate_routing_depth(rd: object) -> list[str]:
    """Check G5 telemetry supplied by the worker or the receipt sidecar."""
    if not isinstance(rd, dict):
        return ["PHYSICAL_QPU requires verification_extension.routing_depth telemetry (G5)."]
    violations = []
    for field in ("logical_depth", "physical_depth", "physical_2q_gates", "swap_count"):
        value = rd.get(field)
        if type(value) not in (int, float) or not 0 <= value <= _MAX_SAFE_INTEGER or int(value) != value:
            violations.append(f"routing_depth.{field} must be a non-negative safe integer.")
    dd = rd.get("dd_sequence")
    if not isinstance(dd, str) or not dd.strip():
        violations.append('routing_depth.dd_sequence must be a non-empty string (use "NONE" when no DD was applied).')
    return violations


def validate_hardware_release_requirements(receipt: dict[str, Any], bundle_extension: Any = None) -> list[str]:
    """Violations (empty = pass) for receipts claiming PHYSICAL_QPU execution.

    Mirrors lib/quantum/evidence-receipt.ts validateHardwareReleaseRequirements:
    statistical power minimums (G4), explicit physical backend id + provider job
    lineage (G2/G3), and dual depth/routing/DD telemetry (G5). Execution-class
    impersonation (hardware flag vs HARDWARE_VERIFIED class disagreeing) is rejected.
    SIMULATED / MODELED / ESTIMATED receipts are exempt (backward compatible).
    `bundle_extension` is the bundle-level verification_extension sidecar.
    """
    violations: list[str] = []
    executor = receipt.get("executor")
    executor = executor if isinstance(executor, dict) else {}
    params = receipt.get("execution_parameters")
    params = params if isinstance(params, dict) else {}
    ext = bundle_extension if isinstance(bundle_extension, dict) else None
    hw_flag = executor.get("hardware") is True
    hw_class = receipt.get("evidence_class") == "HARDWARE_VERIFIED"
    if not hw_flag and not hw_class:
        return violations
    if hw_flag != hw_class:
        violations.append(
            "Execution-class mismatch: executor.hardware and evidence_class=HARDWARE_VERIFIED must agree (impersonation rejected)."
        )
    shots = params.get("shots")
    if type(shots) is not int or not MIN_HARDWARE_SHOTS <= shots <= _MAX_SAFE_INTEGER:
        violations.append(f"PHYSICAL_QPU requires shots >= {MIN_HARDWARE_SHOTS} (got {shots!r}).")
    trials = params.get("trials")
    if type(trials) is not int or not MIN_HARDWARE_TRIALS <= trials <= _MAX_SAFE_INTEGER:
        violations.append(f"PHYSICAL_QPU requires trials >= {MIN_HARDWARE_TRIALS} (got {trials!r}).")
    ci = params.get("bootstrap_ci95")
    if (
        not isinstance(ci, list)
        or len(ci) != 2
        or not all(type(x) in (int, float) and -sys.float_info.max <= x <= sys.float_info.max for x in ci)
        or not ci[1] > ci[0]
    ):
        violations.append("PHYSICAL_QPU requires a non-degenerate bootstrap_ci95 [lower, upper] (non-zero trial variance).")
    p = params.get("permutation_p_value")
    if not isinstance(p, (int, float)) or isinstance(p, bool) or not 0 <= p <= 1:
        violations.append("PHYSICAL_QPU requires permutation_p_value in [0, 1] against the matched baseline.")
    job_id = params.get("provider_job_id")
    if not isinstance(job_id, str) or not job_id.strip():
        violations.append("PHYSICAL_QPU requires provider_job_id (job & shot lineage, G3).")
    if not is_physical_backend_id(params.get("backend_id")):
        violations.append("PHYSICAL_QPU requires an explicit physical backend_id (opaque broker aliases rejected, G2).")
    violations.extend(validate_routing_depth(ext.get("routing_depth") if ext is not None else None))
    return violations


# ── Dual-Version Receipt Bundle Verifier ──────────────────────────────────────


GENESIS_PREV_HASH = "0000000000000000000000000000000000000000000000000000000000000000"


def normalize_trusted_signers(raw_trust: dict[str, Any] | None) -> dict[str, dict[str, str]]:
    if not isinstance(raw_trust, dict):
        return {}
    source = raw_trust.get("signers") if isinstance(raw_trust.get("signers"), dict) else raw_trust
    out: dict[str, dict[str, str]] = {}
    for key_id, entry in source.items():
        if not isinstance(key_id, str):
            continue
        if isinstance(entry, str):
            out[key_id] = {"public_key_pem": entry.strip(), "status": "ACTIVE"}
        elif isinstance(entry, dict) and isinstance(entry.get("public_key_pem"), str):
            status = str(entry.get("status", "ACTIVE")).upper()
            out[key_id] = {"public_key_pem": entry["public_key_pem"].strip(), "status": status}
    return out


def is_signer_trusted_in_policy(
    key_id: str | None,
    pub_pem: str,
    trusted_signers: dict[str, Any] | None,
) -> bool:
    if not isinstance(key_id, str) or not key_id or not trusted_signers:
        return False
    policy = normalize_trusted_signers(trusted_signers)
    rec = policy.get(key_id)
    if not rec:
        return False
    return rec.get("status") == "ACTIVE" and rec.get("public_key_pem") == pub_pem.strip()


def verify_ledger_entries_inclusion(
    entries: list[dict[str, Any]],
    proof: dict[str, Any],
    receipt_sha256: str,
    output_sha256: str,
    expected_checkpoint: dict[str, Any] | None = None,
) -> bool:
    if not isinstance(entries, list) or not entries:
        return False
    ledger_id = entries[0].get("ledger_id")
    prev = GENESIS_PREV_HASH
    found = False
    for i, e in enumerate(entries):
        if (
            not isinstance(e, dict)
            or e.get("ledger_id") != ledger_id
            or e.get("sequence") != i
            or e.get("previous_entry_sha256") != prev
        ):
            return False
        body = {k: v for k, v in e.items() if k != "entry_sha256"}
        try:
            if jcs_sha256_hex(body) != e.get("entry_sha256"):
                return False
        except TypeError:
            return False
        prev = e["entry_sha256"]
        payload = e.get("payload")
        if (
            e["entry_sha256"] == proof.get("entry_sha256")
            and e.get("event_type") == "RECEIPT_INCLUDED"
            and isinstance(payload, dict)
            and payload.get("receipt_sha256") == receipt_sha256
            and (payload.get("output_sha256") is None or payload.get("output_sha256") == output_sha256)
            and (proof.get("sequence") is None or e.get("sequence") == proof.get("sequence"))
            and (proof.get("previous_entry_sha256") is None or e.get("previous_entry_sha256") == proof.get("previous_entry_sha256"))
        ):
            found = True
    if expected_checkpoint is not None:
        cp_count = expected_checkpoint.get("entry_count")
        cp_seq = expected_checkpoint.get("head_sequence")
        cp_head = expected_checkpoint.get("head_entry_sha256")
        if isinstance(cp_count, int) and len(entries) < cp_count:
            return False
        if isinstance(cp_seq, int) and entries[-1].get("sequence") != cp_seq:
            return False
        if isinstance(cp_head, str) and entries[-1].get("entry_sha256") != cp_head:
            return False
    return found


def verify_evidence_receipt_bundle(
    raw_or_obj: str | dict[str, Any],
    *,
    trusted_signers: dict[str, Any] | None = None,
    verify_ed25519_fn: Callable[[str, str, str], bool] | None = None,
    ledger_entries: list[dict[str, Any]] | None = None,
    expected_ledger_checkpoint: dict[str, Any] | None = None,
) -> dict[str, Any]:
    errors: list[str] = []
    checks: list[dict[str, Any]] = []

    if isinstance(raw_or_obj, str):
        try:
            parsed = parse_json_strict(raw_or_obj)
        except Exception as exc:
            return {
                "ok": False,
                "detected_version": "unknown",
                "dimensions": {
                    "payload_integrity": "MALFORMED_PAYLOAD",
                    "signature_validity": "UNSIGNED",
                    "signer_trust": "NO_SIGNATURE",
                    "ledger_inclusion": "NOT_IN_LEDGER",
                    "execution_provenance": "SIMULATED",
                    "hardware_provenance": "SIMULATION_ONLY",
                },
                "checks": [],
                "errors": [f"Strict JSON parse failed: {exc}"],
                "canonical_preimage_json": None,
                "computed_receipt_sha256": None,
                "computed_output_sha256": None,
                "computed_source_sha256": None,
                "computed_qasm_sha256": None,
                "disclaimer": RECEIPT_DISCLAIMER,
            }
    else:
        parsed = raw_or_obj

    if not isinstance(parsed, dict):
        return {
            "ok": False,
            "detected_version": "unknown",
            "dimensions": {
                "payload_integrity": "MALFORMED_PAYLOAD",
                "signature_validity": "UNSIGNED",
                "signer_trust": "NO_SIGNATURE",
                "ledger_inclusion": "NOT_IN_LEDGER",
                "execution_provenance": "SIMULATED",
                "hardware_provenance": "SIMULATION_ONLY",
            },
            "checks": [],
            "errors": ["Receipt bundle must be a JSON object."],
            "canonical_preimage_json": None,
            "computed_receipt_sha256": None,
            "computed_output_sha256": None,
            "computed_source_sha256": None,
            "computed_qasm_sha256": None,
            "disclaimer": RECEIPT_DISCLAIMER,
        }

    # Check if legacy v1
    maybe_v1 = (
        parsed
        if parsed.get("receipt_version") == "1.0"
        else parsed.get("receipt")
        if isinstance(parsed.get("receipt"), dict) and parsed["receipt"].get("receipt_version") == "1.0"
        else None
    )
    if maybe_v1 is not None:
        return _verify_legacy_v1(parsed, maybe_v1, checks, errors)

    bundle_source = parsed.get("source") if isinstance(parsed.get("source"), str) else None
    bundle_qasm = parsed.get("openqasm3") if isinstance(parsed.get("openqasm3"), str) else None
    receipt = (
        parsed
        if parsed.get("schema_version") in ("osiris.evidence-receipt.v2", "osiris.evidence-receipt.v3")
        else parsed.get("receipt")
        if isinstance(parsed.get("receipt"), dict)
        and parsed["receipt"].get("schema_version") in ("osiris.evidence-receipt.v2", "osiris.evidence-receipt.v3")
        else None
    )

    if not isinstance(receipt, dict):
        return {
            "ok": False,
            "detected_version": "unknown",
            "dimensions": {
                "payload_integrity": "MALFORMED_PAYLOAD",
                "signature_validity": "UNSIGNED",
                "signer_trust": "NO_SIGNATURE",
                "ledger_inclusion": "NOT_IN_LEDGER",
                "execution_provenance": "SIMULATED",
                "hardware_provenance": "SIMULATION_ONLY",
            },
            "checks": [],
            "errors": ['Unrecognized receipt schema_version (expected v3, v2 or legacy "1.0").'],
            "canonical_preimage_json": None,
            "computed_receipt_sha256": None,
            "computed_output_sha256": None,
            "computed_source_sha256": None,
            "computed_qasm_sha256": None,
            "disclaimer": RECEIPT_DISCLAIMER,
        }

    required_hex = ("source_sha256", "qasm_sha256", "output_sha256", "receipt_sha256")
    for field in required_hex:
        val = receipt.get(field)
        if not isinstance(val, str) or not HEX64_RE.match(val):
            return {
                "ok": False,
                "detected_version": "v3-rfc8785" if receipt.get("schema_version") == "osiris.evidence-receipt.v3" else "v2-rfc8785",
                "dimensions": {
                    "payload_integrity": "MALFORMED_PAYLOAD",
                    "signature_validity": "UNSIGNED",
                    "signer_trust": "NO_SIGNATURE",
                    "ledger_inclusion": "NOT_IN_LEDGER",
                    "execution_provenance": "SIMULATED",
                    "hardware_provenance": "SIMULATION_ONLY",
                },
                "checks": [],
                "errors": [f"Invalid or missing 64-hex SHA-256 field: {field}"],
                "canonical_preimage_json": None,
                "computed_receipt_sha256": None,
                "computed_output_sha256": None,
                "computed_source_sha256": None,
                "computed_qasm_sha256": None,
                "disclaimer": RECEIPT_DISCLAIMER,
            }

    computed_source_sha: str | None = None
    if bundle_source is not None:
        computed_source_sha = sha256_hex(bundle_source)
        match = computed_source_sha == receipt["source_sha256"]
        checks.append(
            {
                "field": "source_sha256",
                "expected": receipt["source_sha256"],
                "computed": computed_source_sha,
                "match": match,
            }
        )
        if not match:
            errors.append(
                f"source_sha256 mismatch: receipt claims {receipt['source_sha256']}, computed {computed_source_sha}."
            )

    computed_qasm_sha: str | None = None
    if bundle_qasm is not None:
        computed_qasm_sha = sha256_hex(bundle_qasm)
        match = computed_qasm_sha == receipt["qasm_sha256"]
        checks.append(
            {
                "field": "qasm_sha256",
                "expected": receipt["qasm_sha256"],
                "computed": computed_qasm_sha,
                "match": match,
            }
        )
        if not match:
            errors.append(
                f"qasm_sha256 mismatch: receipt claims {receipt['qasm_sha256']}, computed {computed_qasm_sha}."
            )

    v3 = receipt.get("schema_version") == "osiris.evidence-receipt.v3"
    expected_bundle = "osiris.evidence-bundle.v3" if v3 else "osiris.evidence-bundle.v2"
    if parsed.get("bundle_version", expected_bundle) != expected_bundle:
        errors.append("Receipt and bundle versions disagree.")
    output_digest = receipt.get("output_digest")
    exec_params = receipt.get("execution_parameters")
    if not isinstance(output_digest, dict) or not isinstance(exec_params, dict):
        errors.append("Missing output_digest or execution_parameters object.")
        computed_output_sha = None
    else:
        counts = output_digest.get("counts")
        shots = exec_params.get("shots", 0)
        if isinstance(counts, dict):
            total_shots = sum(int(v) for v in counts.values() if isinstance(v, (int, float)))
            shots_match = total_shots == shots
            checks.append(
                {
                    "field": "counts_shot_sum",
                    "expected": str(shots),
                    "computed": str(total_shots),
                    "match": shots_match,
                }
            )
            if not shots_match:
                errors.append(
                    f"Shot count sum mismatch: counts sum to {total_shots}, execution_parameters.shots is {shots}."
                )
        phys_carriers = exec_params.get("physical_carrier_count")
        num_q = exec_params.get("num_qubits")
        if phys_carriers is not None:
            valid_c = (
                not isinstance(phys_carriers, bool)
                and isinstance(phys_carriers, int)
                and isinstance(num_q, int)
                and 1 <= phys_carriers <= num_q
            )
            checks.append({
                "field": "execution_parameters.physical_carrier_count",
                "expected": f"1..{num_q}",
                "computed": str(phys_carriers),
                "match": valid_c,
            })
            if not valid_c:
                errors.append(f"Invalid physical_carrier_count ({phys_carriers}) for logical num_qubits ({num_q}).")
        if exec_params.get("ancilla_carrier_isolation_verified") is False:
            checks.append({
                "field": "execution_parameters.ancilla_carrier_isolation_verified",
                "expected": "true",
                "computed": "false",
                "match": False,
            })
            errors.append(
                "Polyqubit QEC provenance violation: syndrome ancillas must reside on dedicated monoqubit carriers to prevent sequential fluorescence readout collapse."
            )

        computed_output_sha = jcs_sha256_hex(output_digest)
        out_match = computed_output_sha == receipt["output_sha256"]
        checks.append(
            {
                "field": "output_sha256",
                "expected": receipt["output_sha256"],
                "computed": computed_output_sha,
                "match": out_match,
            }
        )
        if not out_match:
            errors.append(
                f"output_sha256 mismatch: receipt claims {receipt['output_sha256']}, JCS computed {computed_output_sha}."
            )

        legacy_out = receipt.get("legacy_v1_output_sha256")
        channels = ("depolarizing1Q", "depolarizing2Q", "readoutError")
        fields = channels if v3 else ("depolarizing", "dephasing", "readout")
        noise_raw = exec_params.get("noise")
        valid_noise = (isinstance(noise_raw, dict) and set(noise_raw) == set(fields)
                       and all(type(x) in (float, int) and 0 <= x <= 1 for x in noise_raw.values()))
        if v3 and (not isinstance(legacy_out, str) or not HEX64_RE.fullmatch(legacy_out)
                   or not isinstance(receipt.get("executor"), dict)
                   or receipt["executor"].get("hardware") is not False
                   or receipt.get("evidence_class") != "SIMULATED" or not valid_noise):
            errors.append("Invalid v3 simulator evidence or noise channels.")
        if isinstance(legacy_out, str) and HEX64_RE.match(legacy_out) and isinstance(counts, dict):
            if not valid_noise:
                errors.append("Noise does not match receipt version.")
            noise_v1 = {name: noise_raw[key] if valid_noise else 0 for name, key in zip(channels, fields)}
            computed_legacy_out = compute_legacy_v1_output_sha256(
                counts,
                int(exec_params["shots"]),
                int(exec_params["seed"]),
                noise_v1,
                int(exec_params["num_qubits"]),
                str(receipt["qasm_sha256"]),
            )
            legacy_match = computed_legacy_out == legacy_out
            checks.append(
                {
                    "field": "legacy_v1_output_sha256",
                    "expected": legacy_out,
                    "computed": computed_legacy_out,
                    "match": legacy_match,
                }
            )
            if not legacy_match:
                errors.append(
                    f"legacy_v1_output_sha256 mismatch: receipt claims {legacy_out}, computed {computed_legacy_out}."
                )

    preimage = extract_receipt_v2_preimage(receipt)
    canonical_preimage_json = jcs_canonicalize(preimage)
    computed_receipt_sha = sha256_hex(canonical_preimage_json)
    rcpt_match = computed_receipt_sha == receipt["receipt_sha256"]
    checks.append(
        {
            "field": "receipt_sha256",
            "expected": receipt["receipt_sha256"],
            "computed": computed_receipt_sha,
            "match": rcpt_match,
        }
    )
    if not rcpt_match:
        errors.append(
            f"receipt_sha256 mismatch: receipt claims {receipt['receipt_sha256']}, JCS preimage computed {computed_receipt_sha}."
        )

    payload_integrity = "INTEGRITY_VERIFIED" if len(errors) == 0 else "DIGEST_MISMATCH"

    # Signature & signer trust
    sig = receipt.get("signature", {})
    signature_validity = "UNSIGNED"
    signer_trust = "NO_SIGNATURE"
    if isinstance(sig, dict) and sig.get("status") == "SIGNED":
        alg = sig.get("algorithm")
        sig_hex = sig.get("signature_hex")
        pub_pem = sig.get("public_key_pem")
        key_id = sig.get("key_id")
        active_verify_fn = verify_ed25519_fn
        if active_verify_fn is None:
            try:
                from osiris_capsule_handler import verify_ed25519_pem_signature as _default_ed25519_verify
                active_verify_fn = _default_ed25519_verify
            except ImportError:
                active_verify_fn = None
        if alg == "Ed25519" and isinstance(sig_hex, str) and isinstance(pub_pem, str) and active_verify_fn:
            valid = active_verify_fn(canonical_preimage_json, sig_hex, pub_pem)
            signature_validity = "SIGNATURE_VALID" if valid else "SIGNATURE_INVALID"
            if not valid:
                errors.append("Ed25519 signature verification failed over canonical JCS preimage.")
            if valid and is_signer_trusted_in_policy(key_id, pub_pem, trusted_signers):
                signer_trust = "SIGNER_TRUSTED"
            else:
                signer_trust = "SIGNER_UNTRUSTED"
        else:
            signature_validity = "SIGNATURE_INVALID"
            signer_trust = "SIGNER_UNTRUSTED"
            errors.append("Receipt claims status=SIGNED but signature metadata or verifier is missing.")

    proof = receipt.get("ledger_proof", {})
    ledger_inclusion = "NOT_IN_LEDGER"
    if isinstance(proof, dict) and proof.get("status") not in (None, "NOT_IN_LEDGER"):
        valid_proof_shape = (
            proof.get("status") in ("LOCAL_LEDGER_INCLUDED", "REMOTE_LEDGER_INCLUDED")
            and isinstance(proof.get("entry_sha256"), str)
            and bool(HEX64_RE.match(proof["entry_sha256"]))
            and isinstance(proof.get("sequence"), int)
            and not isinstance(proof.get("sequence"), bool)
            and proof["sequence"] >= 0
        )
        if not valid_proof_shape:
            ledger_inclusion = "INCLUSION_MISMATCH"
            errors.append("Malformed ledger_proof attached to receipt.")
        elif ledger_entries is not None or expected_ledger_checkpoint is not None:
            if verify_ledger_entries_inclusion(
                ledger_entries or [],
                proof,
                receipt["receipt_sha256"],
                receipt["output_sha256"],
                expected_ledger_checkpoint,
            ):
                # The chain binds this receipt, but the entries and any checkpoint were supplied by the
                # caller and are unsigned, so inclusion is consistent yet not authenticated
                # (same rule as osiris-cli verify-receipt).
                ledger_inclusion = "INCLUSION_UNVERIFIED"
            else:
                ledger_inclusion = "INCLUSION_MISMATCH"
                errors.append("Ledger inclusion proof did not match the active Evidence Ledger hash chain.")
        else:
            ledger_inclusion = "NOT_IN_LEDGER"

    execution_provenance = receipt.get("evidence_class", "SIMULATED")
    executor = receipt.get("executor", {})
    is_hw = bool(isinstance(executor, dict) and executor.get("hardware"))
    hardware_provenance = (
        "HARDWARE_ATTESTED"
        if is_hw
        and execution_provenance == "HARDWARE_VERIFIED"
        and signature_validity == "SIGNATURE_VALID"
        and signer_trust == "SIGNER_TRUSTED"
        else "HARDWARE_UNVERIFIED"
        if is_hw
        else "SIMULATION_ONLY"
    )

    # Fail-closed PHYSICAL_QPU release requirements (G2/G4/G5); SIMULATED receipts exempt.
    hw_violations = validate_hardware_release_requirements(receipt, parsed.get("verification_extension"))
    errors.extend(hw_violations)

    return {
        "ok": payload_integrity == "INTEGRITY_VERIFIED" and signature_validity != "SIGNATURE_INVALID" and ledger_inclusion != "INCLUSION_MISMATCH" and not hw_violations,
        "detected_version": "v3-rfc8785" if receipt.get("schema_version") == "osiris.evidence-receipt.v3" else "v2-rfc8785",
        "dimensions": {
            "payload_integrity": payload_integrity,
            "signature_validity": signature_validity,
            "signer_trust": signer_trust,
            "ledger_inclusion": ledger_inclusion,
            "execution_provenance": execution_provenance,
            "hardware_provenance": hardware_provenance,
        },
        "checks": checks,
        "errors": errors,
        "canonical_preimage_json": canonical_preimage_json,
        "computed_receipt_sha256": computed_receipt_sha,
        "computed_output_sha256": computed_output_sha,
        "computed_source_sha256": computed_source_sha,
        "computed_qasm_sha256": computed_qasm_sha,
        "disclaimer": RECEIPT_DISCLAIMER,
    }


def _verify_legacy_v1(
    container: dict[str, Any],
    v1: dict[str, Any],
    checks: list[dict[str, Any]],
    errors: list[str],
) -> dict[str, Any]:
    source = container.get("source") if isinstance(container.get("source"), str) else None
    qasm = container.get("openqasm3") if isinstance(container.get("openqasm3"), str) else None
    counts = container.get("counts") if isinstance(container.get("counts"), dict) else None

    source_sha = str(v1.get("source_sha256", ""))
    qasm_sha = str(v1.get("qasm_sha256", ""))
    out_sha = str(v1.get("output_sha256", ""))
    rcpt_sha = str(v1.get("receipt_sha256", ""))
    shots = int(v1.get("shots", 0))
    seed = int(v1.get("seed", 0))
    timestamp = str(v1.get("timestamp", ""))
    engine = str(v1.get("engine", "dna-lang-ts-statevector/1.0"))
    noise_raw = v1.get("noise", {}) if isinstance(v1.get("noise"), dict) else {}
    noise = {
        "depolarizing1Q": noise_raw.get("depolarizing1Q", 0),
        "depolarizing2Q": noise_raw.get("depolarizing2Q", 0),
        "readoutError": noise_raw.get("readoutError", 0),
    }

    computed_source_sha = None
    if source is not None:
        computed_source_sha = sha256_hex(source)
        m = computed_source_sha == source_sha
        checks.append({"field": "source_sha256", "expected": source_sha, "computed": computed_source_sha, "match": m})
        if not m:
            errors.append("Legacy v1 source_sha256 mismatch.")

    computed_qasm_sha = None
    if qasm is not None:
        computed_qasm_sha = sha256_hex(qasm)
        m = computed_qasm_sha == qasm_sha
        checks.append({"field": "qasm_sha256", "expected": qasm_sha, "computed": computed_qasm_sha, "match": m})
        if not m:
            errors.append("Legacy v1 qasm_sha256 mismatch.")

    num_qubits = (
        int(container["numQubits"])
        if isinstance(container.get("numQubits"), int)
        else len(next(iter(counts.keys())))
        if counts
        else 0
    )

    computed_out_sha = None
    if counts is not None and num_qubits > 0 and qasm_sha:
        computed_out_sha = compute_legacy_v1_output_sha256(
            counts, shots, seed, noise, num_qubits, qasm_sha
        )
        m = computed_out_sha == out_sha
        checks.append({"field": "output_sha256", "expected": out_sha, "computed": computed_out_sha, "match": m})
        if not m:
            errors.append("Legacy v1 output_sha256 mismatch.")

    computed_rcpt_sha = compute_legacy_v1_receipt_sha256(
        engine=engine,
        output_sha256=out_sha,
        qasm_sha256=qasm_sha,
        seed=seed,
        shots=shots,
        source_sha256=source_sha,
        timestamp=timestamp,
    )
    m_rcpt = computed_rcpt_sha == rcpt_sha
    checks.append({"field": "receipt_sha256", "expected": rcpt_sha, "computed": computed_rcpt_sha, "match": m_rcpt})
    if not m_rcpt:
        errors.append("Legacy v1 receipt_sha256 mismatch.")

    return {
        "ok": len(errors) == 0,
        "detected_version": "v1-legacy",
        "dimensions": {
            "payload_integrity": "INTEGRITY_VERIFIED" if len(errors) == 0 else "DIGEST_MISMATCH",
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "ledger_inclusion": "NOT_IN_LEDGER",
            "execution_provenance": "SIMULATED",
            "hardware_provenance": "SIMULATION_ONLY",
        },
        "checks": checks,
        "errors": errors,
        "canonical_preimage_json": None,
        "computed_receipt_sha256": computed_rcpt_sha,
        "computed_output_sha256": computed_out_sha,
        "computed_source_sha256": computed_source_sha,
        "computed_qasm_sha256": computed_qasm_sha,
        "disclaimer": RECEIPT_DISCLAIMER,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify an OSIRIS Evidence Receipt bundle (RFC 8785 JCS v2 or v1).")
    parser.add_argument("bundle_path", help="Path to receipt bundle JSON file")
    parser.add_argument("--trusted-signers", help="Optional path to trusted_signers.json policy bundle")
    parser.add_argument("--ledger", help="Optional path to capsule_ledger.jsonl file")
    parser.add_argument("--checkpoint", help="Optional path to ledger checkpoint JSON file")
    args = parser.parse_args(argv)

    with open(args.bundle_path, "r", encoding="utf-8") as fh:
        raw = fh.read()

    trust_obj = None
    if args.trusted_signers:
        with open(args.trusted_signers, "r", encoding="utf-8") as tf:
            trust_obj = parse_json_strict(tf.read())

    ledger_entries = None
    if args.ledger:
        with open(args.ledger, "r", encoding="utf-8") as lf:
            ledger_entries = [parse_json_strict(line) for line in lf.read().splitlines() if line.strip()]

    cp_obj = None
    if args.checkpoint:
        with open(args.checkpoint, "r", encoding="utf-8") as cf:
            cp_obj = parse_json_strict(cf.read())

    report = verify_evidence_receipt_bundle(
        raw,
        trusted_signers=trust_obj,
        ledger_entries=ledger_entries,
        expected_ledger_checkpoint=cp_obj,
    )
    print(json.dumps(report, indent=2))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())

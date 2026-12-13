#!/usr/bin/env python3
"""
OSIRIS CLI Reference Capsule Handler & Hardened Loopback Bridge (`osiris.execution-capsule.v1`).

Provides:
1. Pure-stdlib RFC 8032 Ed25519 signing & SPKI/PKCS#8 PEM verification (100% interoperable with Node `node:crypto`).
2. Fail-closed verification and idempotent local execution of `osiris.execution-capsule.v1` bundles.
3. Structured `osiris.execution-event.v1` event stream with cursor-based resume (`after_sequence`).
4. Hardened loopback HTTP bridge (`127.0.0.1:8788`) enforcing:
   - Strict `Host` header validation (blocks DNS rebinding)
   - Strict `Origin` allowlist validation (blocks cross-origin drive-by requests)
   - Explicit local pairing ceremony (`POST /v1/pair` with local pairing code -> short-lived Bearer token)
   - Payload size cap and strict duplicate-key-rejecting JSON parsing
5. CLI entrypoint:
   - `python3 worker/osiris_capsule_handler.py run --capsule path/to/capsule.json [--out result-bundle.json]`
   - `python3 worker/osiris_capsule_handler.py verify --capsule path/to/capsule.json`
   - `python3 worker/osiris_capsule_handler.py serve --host 127.0.0.1 --port 8788`
"""

from __future__ import annotations

import argparse
import ast
import base64
import hashlib
import hmac
import http.server
import json
import math
import os
import re
import secrets
import sys
import time
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Ensure sibling imports from worker/ work regardless of cwd
WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from osiris_receipt_verifier import (  # noqa: E402
    HEX64_RE,
    compute_legacy_v1_output_sha256,
    compute_legacy_v1_receipt_sha256,
    extract_receipt_v2_preimage,
    jcs_canonicalize,
    jcs_sha256_hex,
    parse_json_strict,
    sha256_hex,
)

# ── Pure-Stdlib RFC 8032 Ed25519 (Interoperable with Node.js `node:crypto`) ───

_ED25519_P = 2**255 - 19
_ED25519_L = 2**252 + 27742317777372353535851937790883648493
_ED25519_D = -121665 * pow(121666, _ED25519_P - 2, _ED25519_P) % _ED25519_P
_ED25519_I = pow(2, (_ED25519_P - 1) // 4, _ED25519_P)

# SPKI DER prefix for Ed25519 public key (OID 1.3.101.112): 12 bytes + 32-byte raw key = 44 bytes
_SPKI_ED25519_PREFIX = bytes.fromhex("302a300506032b6570032100")
# PKCS#8 DER prefix for Ed25519 private seed (OID 1.3.101.112): 16 bytes + 32-byte raw seed = 48 bytes
_PKCS8_ED25519_PREFIX = bytes.fromhex("302e020100300506032b657004220420")


def _ed_xrecover(y: int) -> int:
    xx = (y * y - 1) * pow(_ED25519_D * y * y + 1, _ED25519_P - 2, _ED25519_P) % _ED25519_P
    x = pow(xx, (_ED25519_P + 3) // 8, _ED25519_P)
    if (x * x - xx) % _ED25519_P != 0:
        x = (x * _ED25519_I) % _ED25519_P
    if x % 2 != 0:
        x = _ED25519_P - x
    return x


_BY = 4 * pow(5, _ED25519_P - 2, _ED25519_P) % _ED25519_P
_BX = _ed_xrecover(_BY)
_ED25519_B = (_BX % _ED25519_P, _BY % _ED25519_P, 1, (_BX * _BY) % _ED25519_P)
_ED25519_ZERO = (0, 1, 1, 0)


def _ed_add(P: tuple[int, int, int, int], Q: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    x1, y1, z1, t1 = P
    x2, y2, z2, t2 = Q
    a = (y1 - x1) * (y2 - x2) % _ED25519_P
    b = (y1 + x1) * (y2 + x2) % _ED25519_P
    c = t1 * 2 * _ED25519_D * t2 % _ED25519_P
    d = z1 * 2 * z2 % _ED25519_P
    e = (b - a) % _ED25519_P
    f = (d - c) % _ED25519_P
    g = (d + c) % _ED25519_P
    h = (b + a) % _ED25519_P
    return (e * f % _ED25519_P, g * h % _ED25519_P, f * g % _ED25519_P, e * h % _ED25519_P)


def _ed_scalarmult(P: tuple[int, int, int, int], e: int) -> tuple[int, int, int, int]:
    Q = _ED25519_ZERO
    cur = P
    while e > 0:
        if e & 1:
            Q = _ed_add(Q, cur)
        cur = _ed_add(cur, cur)
        e >>= 1
    return Q


def _ed_encodepoint(P: tuple[int, int, int, int]) -> bytes:
    x, y, z, _ = P
    zi = pow(z, _ED25519_P - 2, _ED25519_P)
    x = (x * zi) % _ED25519_P
    y = (y * zi) % _ED25519_P
    val = y | ((x & 1) << 255)
    return val.to_bytes(32, "little")


def _ed_decodepoint(b: bytes) -> tuple[int, int, int, int]:
    if len(b) != 32:
        raise ValueError("Invalid Ed25519 point length")
    unpacked = int.from_bytes(b, "little")
    xs = unpacked >> 255
    y = unpacked & ((1 << 255) - 1)
    if y >= _ED25519_P:
        raise ValueError("Ed25519 y coordinate out of range")
    xx = (y * y - 1) * pow(_ED25519_D * y * y + 1, _ED25519_P - 2, _ED25519_P) % _ED25519_P
    x = pow(xx, (_ED25519_P + 3) // 8, _ED25519_P)
    if (x * x - xx) % _ED25519_P != 0:
        x = (x * _ED25519_I) % _ED25519_P
    if (x * x - xx) % _ED25519_P != 0:
        raise ValueError("Point is not on Ed25519 curve")
    if x == 0 and xs == 1:
        raise ValueError("Invalid x=0 with sign bit 1")
    if (x & 1) != xs:
        x = _ED25519_P - x
    return (x, y, 1, (x * y) % _ED25519_P)


def ed25519_public_key_from_seed(seed32: bytes) -> bytes:
    if len(seed32) != 32:
        raise ValueError("Ed25519 seed must be 32 bytes")
    h = hashlib.sha512(seed32).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    A = _ed_scalarmult(_ED25519_B, a)
    return _ed_encodepoint(A)


def ed25519_sign_raw(seed32: bytes, msg: bytes) -> bytes:
    h = hashlib.sha512(seed32).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    prefix = h[32:]
    A_bytes = _ed_encodepoint(_ed_scalarmult(_ED25519_B, a))
    r = int.from_bytes(hashlib.sha512(prefix + msg).digest(), "little") % _ED25519_L
    R_bytes = _ed_encodepoint(_ed_scalarmult(_ED25519_B, r))
    k = int.from_bytes(hashlib.sha512(R_bytes + A_bytes + msg).digest(), "little") % _ED25519_L
    S = (r + k * a) % _ED25519_L
    return R_bytes + S.to_bytes(32, "little")


def ed25519_verify_raw(pub32: bytes, msg: bytes, sig64: bytes) -> bool:
    try:
        if len(pub32) != 32 or len(sig64) != 64:
            return False
        A = _ed_decodepoint(pub32)
        R_bytes = sig64[:32]
        R = _ed_decodepoint(R_bytes)
        S = int.from_bytes(sig64[32:], "little")
        if S >= _ED25519_L:
            return False
        k = int.from_bytes(hashlib.sha512(R_bytes + pub32 + msg).digest(), "little") % _ED25519_L
        lhs = _ed_scalarmult(_ED25519_B, S)
        rhs = _ed_add(R, _ed_scalarmult(A, k))
        return _ed_encodepoint(lhs) == _ed_encodepoint(rhs)
    except Exception:
        return False


def encode_ed25519_spki_pem(pub32: bytes) -> str:
    der = _SPKI_ED25519_PREFIX + pub32
    b64 = base64.b64encode(der).decode("ascii")
    return f"-----BEGIN PUBLIC KEY-----\n{b64}\n-----END PUBLIC KEY-----\n"


def decode_ed25519_spki_pem(pem: str) -> bytes:
    lines = [ln.strip() for ln in pem.strip().splitlines() if not ln.strip().startswith("-----")]
    der = base64.b64decode("".join(lines))
    if len(der) == 44 and der.startswith(_SPKI_ED25519_PREFIX):
        return der[12:]
    if len(der) == 32:
        return der
    raise ValueError("Unsupported Ed25519 SPKI public key format")


def encode_ed25519_pkcs8_pem(seed32: bytes) -> str:
    der = _PKCS8_ED25519_PREFIX + seed32
    b64 = base64.b64encode(der).decode("ascii")
    return f"-----BEGIN PRIVATE KEY-----\n{b64}\n-----END PRIVATE KEY-----\n"


def decode_ed25519_pkcs8_pem(pem: str) -> bytes:
    lines = [ln.strip() for ln in pem.strip().splitlines() if not ln.strip().startswith("-----")]
    der = base64.b64decode("".join(lines))
    if len(der) == 48 and der.startswith(_PKCS8_ED25519_PREFIX):
        return der[16:]
    if len(der) == 32:
        return der
    raise ValueError("Unsupported Ed25519 PKCS#8 private key format")


def verify_ed25519_pem_signature(message_utf8: str, signature_hex: str, public_key_pem: str) -> bool:
    try:
        pub32 = decode_ed25519_spki_pem(public_key_pem)
        sig64 = bytes.fromhex(signature_hex)
        return ed25519_verify_raw(pub32, message_utf8.encode("utf-8"), sig64)
    except Exception:
        return False


def sign_ed25519_pem_message(message_utf8: str, private_key_pem: str) -> str:
    seed32 = decode_ed25519_pkcs8_pem(private_key_pem)
    return ed25519_sign_raw(seed32, message_utf8.encode("utf-8")).hex()


# ── Capsule Preimage & Policy Verification ────────────────────────────────────


def extract_capsule_preimage(capsule: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "schema_version",
        "canonicalization",
        "issuer",
        "issued_at",
        "expires_at",
        "nonce",
        "scope",
        "handoff_reason",
        "request",
    )
    return {k: capsule[k] for k in keys if k in capsule}


def _parse_iso_timestamp(ts: str) -> float:
    cleaned = ts.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    return datetime.fromisoformat(cleaned).timestamp()


def verify_capsule(
    raw_or_obj: str | dict[str, Any],
    *,
    now_iso: str | None = None,
    allow_unsigned_local_sim: bool = True,
    seen_nonces: set[str] | None = None,
    trusted_signers: dict[str, str] | None = None,
) -> dict[str, Any]:
    if isinstance(raw_or_obj, str):
        try:
            capsule = parse_json_strict(raw_or_obj)
        except Exception as exc:
            return {
                "ok": False,
                "allowed_to_execute": False,
                "error_code": "MALFORMED_CAPSULE",
                "errors": [f"Strict JSON parse failed: {exc}"],
                "capsule_sha256": None,
                "computed_capsule_sha256": None,
                "signature_validity": "UNSIGNED",
                "signer_trust": "NO_SIGNATURE",
                "scope": None,
                "hardware": False,
            }
    else:
        capsule = raw_or_obj

    if (
        not isinstance(capsule, dict)
        or capsule.get("schema_version") != "osiris.execution-capsule.v1"
        or capsule.get("canonicalization") != "RFC-8785-JCS"
        or not isinstance(capsule.get("capsule_sha256"), str)
        or not HEX64_RE.match(capsule["capsule_sha256"])
        or not isinstance(capsule.get("request"), dict)
    ):
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "MALFORMED_CAPSULE",
            "errors": ["Capsule is missing required v1 fields or valid 64-hex capsule_sha256."],
            "capsule_sha256": None,
            "computed_capsule_sha256": None,
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "scope": None,
            "hardware": False,
        }

    req = capsule["request"]
    capsule_sha = capsule["capsule_sha256"]
    scope = capsule.get("scope")
    hardware = bool(req.get("hardware", False))

    # 1. Source & QASM SHA-256 verification
    computed_source_sha = sha256_hex(str(req.get("source", "")))
    if computed_source_sha != req.get("source_sha256"):
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "SOURCE_DIGEST_MISMATCH",
            "errors": [
                f"request.source_sha256 mismatch: expected {req.get('source_sha256')}, computed {computed_source_sha}."
            ],
            "capsule_sha256": capsule_sha,
            "computed_capsule_sha256": None,
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "scope": scope,
            "hardware": hardware,
        }

    computed_qasm_sha = sha256_hex(str(req.get("qasm", "")))
    if computed_qasm_sha != req.get("qasm_sha256"):
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "QASM_DIGEST_MISMATCH",
            "errors": [
                f"request.qasm_sha256 mismatch: expected {req.get('qasm_sha256')}, computed {computed_qasm_sha}."
            ],
            "capsule_sha256": capsule_sha,
            "computed_capsule_sha256": None,
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "scope": scope,
            "hardware": hardware,
        }

    # 2. Canonical Preimage JCS SHA-256 verification
    preimage_json = jcs_canonicalize(extract_capsule_preimage(capsule))
    computed_capsule_sha = sha256_hex(preimage_json)
    if computed_capsule_sha != capsule_sha or capsule.get("capsule_id") != capsule_sha:
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "CAPSULE_DIGEST_MISMATCH",
            "errors": [
                f"capsule_sha256 mismatch: capsule claims {capsule_sha}, JCS preimage computed {computed_capsule_sha}."
            ],
            "capsule_sha256": capsule_sha,
            "computed_capsule_sha256": computed_capsule_sha,
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "scope": scope,
            "hardware": hardware,
        }

    # 3. Expiration check
    try:
        now_ts = (
            _parse_iso_timestamp(now_iso)
            if now_iso is not None
            else datetime.now(timezone.utc).timestamp()
        )
        expires_ts = _parse_iso_timestamp(str(capsule.get("expires_at", "")))
    except Exception:
        now_ts = 1.0
        expires_ts = 0.0

    if now_ts >= expires_ts:
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "CAPSULE_EXPIRED",
            "errors": [f"Capsule expired at {capsule.get('expires_at')}."],
            "capsule_sha256": capsule_sha,
            "computed_capsule_sha256": computed_capsule_sha,
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "scope": scope,
            "hardware": hardware,
        }

    # 4. Nonce replay check
    nonce = str(capsule.get("nonce", ""))
    if seen_nonces is not None and nonce in seen_nonces:
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "CAPSULE_REPLAY_DETECTED",
            "errors": [f'Capsule nonce "{nonce}" has already been consumed.'],
            "capsule_sha256": capsule_sha,
            "computed_capsule_sha256": computed_capsule_sha,
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "scope": scope,
            "hardware": hardware,
        }

    # 5. Resource limits check
    limits = req.get("resource_limits", {})
    shots = int(req.get("shots", 0))
    if (
        not isinstance(limits, dict)
        or shots < 1
        or shots > int(limits.get("max_shots", 100000))
        or int(limits.get("max_qubits", 64)) > 64
        or int(limits.get("max_shots", 100000)) > 100000
    ):
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "RESOURCE_LIMIT_EXCEEDED",
            "errors": ["Capsule request exceeds permitted resource limits."],
            "capsule_sha256": capsule_sha,
            "computed_capsule_sha256": computed_capsule_sha,
            "signature_validity": "UNSIGNED",
            "signer_trust": "NO_SIGNATURE",
            "scope": scope,
            "hardware": hardware,
        }

    # 6. Signature & Trust evaluation
    sig = capsule.get("signature", {})
    sig_validity = "UNSIGNED"
    signer_trust = "NO_SIGNATURE"
    if isinstance(sig, dict) and sig.get("status") == "SIGNED":
        alg = sig.get("algorithm")
        sig_hex = sig.get("signature_hex")
        pub_pem = sig.get("public_key_pem")
        key_id = sig.get("key_id")
        if alg == "Ed25519" and isinstance(sig_hex, str) and isinstance(pub_pem, str):
            valid = verify_ed25519_pem_signature(preimage_json, sig_hex, pub_pem)
            if not valid:
                return {
                    "ok": False,
                    "allowed_to_execute": False,
                    "error_code": "SIGNATURE_INVALID",
                    "errors": ["Ed25519 signature verification failed over capsule JCS preimage."],
                    "capsule_sha256": capsule_sha,
                    "computed_capsule_sha256": computed_capsule_sha,
                    "signature_validity": "SIGNATURE_INVALID",
                    "signer_trust": "SIGNER_UNTRUSTED",
                    "scope": scope,
                    "hardware": hardware,
                }
            sig_validity = "SIGNATURE_VALID"
            if (
                isinstance(key_id, str)
                and trusted_signers
                and trusted_signers.get(key_id, "").strip() == pub_pem.strip()
            ):
                signer_trust = "SIGNER_TRUSTED"
            else:
                signer_trust = "SIGNER_UNTRUSTED"
        else:
            return {
                "ok": False,
                "allowed_to_execute": False,
                "error_code": "SIGNATURE_INVALID",
                "errors": ["Capsule claims status=SIGNED but signature metadata is invalid."],
                "capsule_sha256": capsule_sha,
                "computed_capsule_sha256": computed_capsule_sha,
                "signature_validity": "SIGNATURE_INVALID",
                "signer_trust": "SIGNER_UNTRUSTED",
                "scope": scope,
                "hardware": hardware,
            }

    # 7. Fail-closed capability policy
    capabilities = req.get("requested_capabilities", [])
    is_privileged = (
        hardware
        or scope == "privileged:hardware-submit"
        or (isinstance(capabilities, list) and "hardware:submit" in capabilities)
    )
    if is_privileged:
        if sig_validity != "SIGNATURE_VALID" or signer_trust != "SIGNER_TRUSTED":
            return {
                "ok": False,
                "allowed_to_execute": False,
                "error_code": "PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE",
                "errors": [
                    "Fail-closed policy refusal: hardware=true or privileged:hardware-submit scope requires a valid Ed25519 signature from a trusted signer."
                ],
                "capsule_sha256": capsule_sha,
                "computed_capsule_sha256": computed_capsule_sha,
                "signature_validity": sig_validity,
                "signer_trust": signer_trust,
                "scope": scope,
                "hardware": hardware,
            }
    elif sig_validity == "UNSIGNED" and not allow_unsigned_local_sim:
        return {
            "ok": False,
            "allowed_to_execute": False,
            "error_code": "UNSIGNED_LOCAL_SIM_DISABLED",
            "errors": ["Unsigned capsules are disabled by current verifier policy."],
            "capsule_sha256": capsule_sha,
            "computed_capsule_sha256": computed_capsule_sha,
            "signature_validity": sig_validity,
            "signer_trust": signer_trust,
            "scope": scope,
            "hardware": hardware,
        }

    if seen_nonces is not None:
        seen_nonces.add(nonce)

    return {
        "ok": True,
        "allowed_to_execute": True,
        "error_code": None,
        "errors": [],
        "capsule_sha256": capsule_sha,
        "computed_capsule_sha256": computed_capsule_sha,
        "signature_validity": sig_validity,
        "signer_trust": signer_trust,
        "scope": scope,
        "hardware": hardware,
    }


# ── Mulberry32 PRNG (Bit-Identical to TypeScript `lib/quantum/engine.ts`) ─────


def _imul32(a: int, b: int) -> int:
    res = ((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF)) & 0xFFFFFFFF
    return res - 0x100000000 if res & 0x80000000 else res


class Mulberry32:
    """Bit-exact Python port of `mulberry32(seed)` in `lib/quantum/engine.ts`."""

    def __init__(self, seed: int) -> None:
        self.a = seed & 0xFFFFFFFF

    def next_float(self) -> float:
        self.a = (self.a + 0x6D2B79F5) & 0xFFFFFFFF
        t = _imul32(self.a ^ (self.a >> 15), 1 | self.a) & 0xFFFFFFFF
        t = (t + _imul32(t ^ (t >> 7), 61 | t)) ^ t
        t &= 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0


# ── Local QASM Statevector Simulator for Reference Capsule Execution ──────────


def _eval_qasm_angle(expr: str) -> float:
    """Safely evaluates OpenQASM angle expressions (numbers, pi, +, -, *, /) via AST."""
    tree = ast.parse(expr.strip(), mode="eval")

    def _walk(node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return _walk(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return float(node.value)
        if isinstance(node, ast.Name) and node.id == "pi":
            return math.pi
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            val = _walk(node.operand)
            return val if isinstance(node.op, ast.UAdd) else -val
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):
            left = _walk(node.left)
            right = _walk(node.right)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            return left / right
        raise ValueError(f"Unsupported QASM angle expression: {expr!r}")

    val = _walk(tree)
    if not math.isfinite(val):
        raise ValueError(f"Non-finite QASM angle value in {expr!r}")
    return val


def _parse_and_simulate_qasm(qasm: str, shots: int, seed: int) -> tuple[int, dict[str, int]]:
    """
    Lightweight statevector simulator for OpenQASM 3.0 circuits emitted by DNA-Lang lowering.
    Uses Mulberry32 sampling so ideal statevector runs produce bit-identical shot counts to TypeScript,
    and fails closed on any unrecognized gate rather than silently skipping instructions.
    """
    qubit_match = re.search(r"qubit\[(\d+)\]", qasm)
    qreg_match = re.search(r"qreg\s+\w+\[(\d+)\]", qasm)
    num_qubits = int(qubit_match.group(1)) if qubit_match else int(qreg_match.group(1)) if qreg_match else 2
    if num_qubits < 1 or num_qubits > 16:
        raise ValueError(f"Qubit count {num_qubits} outside supported statevector range 1..16.")
    dim = 1 << num_qubits

    re_vec = [0.0] * dim
    im_vec = [0.0] * dim
    re_vec[0] = 1.0
    inv_sqrt2 = 1.0 / math.sqrt(2.0)

    def _check_qubits(*qs: int) -> None:
        for q in qs:
            if q < 0 or q >= num_qubits:
                raise ValueError(f"Qubit index q[{q}] out of bounds for {num_qubits}-qubit register.")
        if len(set(qs)) != len(qs):
            raise ValueError(f"Duplicate qubit operands in gate on {qs}.")

    def apply_1q(q: int, u00r: float, u00i: float, u01r: float, u01i: float, u10r: float, u10i: float, u11r: float, u11i: float) -> None:
        _check_qubits(q)
        step = 1 << q
        for base in range(0, dim, step << 1):
            for offset in range(step):
                i0 = base + offset
                i1 = i0 + step
                a0r, a0i = re_vec[i0], im_vec[i0]
                a1r, a1i = re_vec[i1], im_vec[i1]
                re_vec[i0] = u00r * a0r - u00i * a0i + u01r * a1r - u01i * a1i
                im_vec[i0] = u00r * a0i + u00i * a0r + u01r * a1i + u01i * a1r
                re_vec[i1] = u10r * a0r - u10i * a0i + u11r * a1r - u11i * a1i
                im_vec[i1] = u10r * a0i + u10i * a0r + u11r * a1i + u11i * a1r

    def apply_cx(ctrl: int, tgt: int) -> None:
        _check_qubits(ctrl, tgt)
        c_mask = 1 << ctrl
        t_mask = 1 << tgt
        for idx in range(dim):
            if (idx & c_mask) and not (idx & t_mask):
                j = idx | t_mask
                re_vec[idx], re_vec[j] = re_vec[j], re_vec[idx]
                im_vec[idx], im_vec[j] = im_vec[j], im_vec[idx]

    def apply_cz(q0: int, q1: int) -> None:
        _check_qubits(q0, q1)
        m0 = 1 << q0
        m1 = 1 << q1
        for idx in range(dim):
            if (idx & m0) and (idx & m1):
                re_vec[idx] = -re_vec[idx]
                im_vec[idx] = -im_vec[idx]

    def apply_swap(q0: int, q1: int) -> None:
        _check_qubits(q0, q1)
        m0 = 1 << q0
        m1 = 1 << q1
        for idx in range(dim):
            b0 = 1 if (idx & m0) else 0
            b1 = 1 if (idx & m1) else 0
            if b0 == 0 and b1 == 1:
                j = (idx | m0) & ~m1
                re_vec[idx], re_vec[j] = re_vec[j], re_vec[idx]
                im_vec[idx], im_vec[j] = im_vec[j], im_vec[idx]

    def apply_rzz(q0: int, q1: int, theta: float) -> None:
        _check_qubits(q0, q1)
        m0 = 1 << q0
        m1 = 1 << q1
        c = math.cos(theta / 2.0)
        s = math.sin(theta / 2.0)
        for idx in range(dim):
            same = ((idx & m0) != 0) == ((idx & m1) != 0)
            sign = -1.0 if same else 1.0
            ar, ai = re_vec[idx], im_vec[idx]
            re_vec[idx] = ar * c - ai * sign * s
            im_vec[idx] = ar * sign * s + ai * c

    def apply_ccx(c0: int, c1: int, tgt: int) -> None:
        _check_qubits(c0, c1, tgt)
        c_mask = (1 << c0) | (1 << c1)
        t_mask = 1 << tgt
        for idx in range(dim):
            if (idx & c_mask) == c_mask and (idx & t_mask) == 0:
                j = idx | t_mask
                re_vec[idx], re_vec[j] = re_vec[j], re_vec[idx]
                im_vec[idx], im_vec[j] = im_vec[j], im_vec[idx]

    def apply_cswap(ctrl: int, q0: int, q1: int) -> None:
        _check_qubits(ctrl, q0, q1)
        c_mask = 1 << ctrl
        m0 = 1 << q0
        m1 = 1 << q1
        for idx in range(dim):
            if (idx & c_mask) == c_mask:
                b0 = 1 if (idx & m0) else 0
                b1 = 1 if (idx & m1) else 0
                if b0 == 0 and b1 == 1:
                    j = (idx | m0) & ~m1
                    re_vec[idx], re_vec[j] = re_vec[j], re_vec[idx]
                    im_vec[idx], im_vec[j] = im_vec[j], im_vec[idx]

    # Pre-scan lowered OpenQASM 3.0 lines to detect dynamic mid-circuit reset / classical feed-forward `if (...)`
    cleaned_lines: list[str] = []
    has_dynamic = False
    max_cbit = num_qubits - 1
    bit_decl = re.search(r"bit\[(\d+)\]", qasm)
    if bit_decl:
        max_cbit = max(max_cbit, int(bit_decl.group(1)) - 1)

    for raw_line in qasm.splitlines():
        line = raw_line.split("//", 1)[0].strip().rstrip(";").strip()
        if not line or line.startswith(("OPENQASM", "include", "qubit", "bit", "qreg", "creg", "barrier")):
            continue
        if line.startswith("if ") or line.startswith("if(") or line.startswith("reset "):
            has_dynamic = True
        cleaned_lines.append(line)

    def exec_single_op(op_line: str) -> None:
        m_3q = re.match(r"^(ccx|toffoli|cswap|fredkin)\s+\w+\[(\d+)\]\s*,\s*\w+\[(\d+)\]\s*,\s*\w+\[(\d+)\]$", op_line)
        if m_3q:
            op, q0, q1, q2 = m_3q.group(1), int(m_3q.group(2)), int(m_3q.group(3)), int(m_3q.group(4))
            if op in ("ccx", "toffoli"):
                apply_ccx(q0, q1, q2)
            else:
                apply_cswap(q0, q1, q2)
            return
        m_2q = re.match(r"^(cx|cz|swap)\s+\w+\[(\d+)\]\s*,\s*\w+\[(\d+)\]$", op_line)
        if m_2q:
            op, q0, q1 = m_2q.group(1), int(m_2q.group(2)), int(m_2q.group(3))
            if op == "cx":
                apply_cx(q0, q1)
            elif op == "cz":
                apply_cz(q0, q1)
            elif op == "swap":
                apply_swap(q0, q1)
            return
        m_rzz = re.match(r"^rzz\(([^)]+)\)\s+\w+\[(\d+)\]\s*,\s*\w+\[(\d+)\]$", op_line)
        if m_rzz:
            theta = _eval_qasm_angle(m_rzz.group(1))
            apply_rzz(int(m_rzz.group(2)), int(m_rzz.group(3)), theta)
            return
        m_1q = re.match(r"^(id|h|x|y|z|s|sdg|t|tdg|sx)\s+\w+\[(\d+)\]$", op_line)
        if m_1q:
            op, q = m_1q.group(1), int(m_1q.group(2))
            if op == "id":
                _check_qubits(q)
            elif op == "h":
                apply_1q(q, inv_sqrt2, 0, inv_sqrt2, 0, inv_sqrt2, 0, -inv_sqrt2, 0)
            elif op == "x":
                apply_1q(q, 0, 0, 1, 0, 1, 0, 0, 0)
            elif op == "y":
                apply_1q(q, 0, 0, 0, -1, 0, 1, 0, 0)
            elif op == "z":
                apply_1q(q, 1, 0, 0, 0, 0, 0, -1, 0)
            elif op == "s":
                apply_1q(q, 1, 0, 0, 0, 0, 0, 0, 1)
            elif op == "sdg":
                apply_1q(q, 1, 0, 0, 0, 0, 0, 0, -1)
            elif op == "t":
                apply_1q(q, 1, 0, 0, 0, 0, 0, inv_sqrt2, inv_sqrt2)
            elif op == "tdg":
                apply_1q(q, 1, 0, 0, 0, 0, 0, inv_sqrt2, -inv_sqrt2)
            elif op == "sx":
                apply_1q(q, 0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5)
            return
        m_rot = re.match(r"^(rx|ry|rz|p)\(([^)]+)\)\s+\w+\[(\d+)\]$", op_line)
        if m_rot:
            op, theta_str, q = m_rot.group(1), m_rot.group(2), int(m_rot.group(3))
            theta = _eval_qasm_angle(theta_str)
            c = math.cos(theta / 2.0)
            s = math.sin(theta / 2.0)
            if op == "rx":
                apply_1q(q, c, 0, 0, -s, 0, -s, c, 0)
            elif op == "ry":
                apply_1q(q, c, 0, -s, 0, s, 0, c, 0)
            elif op == "rz":
                apply_1q(q, c, -s, 0, 0, 0, 0, c, s)
            elif op == "p":
                apply_1q(q, 1, 0, 0, 0, 0, 0, math.cos(theta), math.sin(theta))
            return
        raise ValueError(f"Unsupported or malformed OpenQASM statement: {op_line!r}")

    if not has_dynamic:
        for line in cleaned_lines:
            if re.match(r"^(?:\w+(?:\[\d+\])?\s*=\s*)?measure\s+\w+(?:\[\d+\])?(?:\s*->\s*\w+(?:\[\d+\])?)?$", line):
                continue
            exec_single_op(line)

        # Build CDF and sample using Mulberry32 (100% bit-identical to TypeScript exact statevector path)
        probs = [re_vec[i] * re_vec[i] + im_vec[i] * im_vec[i] for i in range(dim)]
        cdf = [0.0] * dim
        running = 0.0
        for i in range(dim):
            running += probs[i]
            cdf[i] = running
        cdf[dim - 1] = 1.0

        rng = Mulberry32(seed)
        counts: dict[str, int] = {}
        for _ in range(shots):
            u = rng.next_float()
            lo, hi = 0, dim - 1
            while lo < hi:
                mid = (lo + hi) >> 1
                if u < cdf[mid]:
                    hi = mid
                else:
                    lo = mid + 1
            bs = format(lo, f"0{num_qubits}b")
            counts[bs] = counts.get(bs, 0) + 1

        return num_qubits, counts

    # Dynamic CPTP trajectory execution (supports mid-circuit `measure`, `reset`, and classical `if (...)` feed-forward)
    def collapse_qubit_py(q: int, prng: Mulberry32) -> int:
        _check_qubits(q)
        mask = 1 << q
        p1 = 0.0
        for idx in range(dim):
            if idx & mask:
                p1 += re_vec[idx] * re_vec[idx] + im_vec[idx] * im_vec[idx]
        outcome = 1 if prng.next_float() < p1 else 0
        norm = math.sqrt(max(1e-15, p1 if outcome == 1 else 1.0 - p1))
        inv = 1.0 / norm
        for idx in range(dim):
            bit = 1 if (idx & mask) else 0
            if bit == outcome:
                re_vec[idx] *= inv
                im_vec[idx] *= inv
            else:
                re_vec[idx] = 0.0
                im_vec[idx] = 0.0
        return outcome

    rng = Mulberry32(seed)
    counts = {}
    has_explicit_measure = any("measure" in ln for ln in cleaned_lines)

    for _ in range(shots):
        for idx in range(dim):
            re_vec[idx] = 0.0
            im_vec[idx] = 0.0
        re_vec[0] = 1.0
        cbits = [0] * num_qubits
        flat_cbits = [0] * max(num_qubits, max_cbit + 1)

        for line in cleaned_lines:
            cur = line
            if cur.startswith("if ") or cur.startswith("if("):
                m_if = re.match(r"^if\s*\(([^)]+)\)\s*(.+)$", cur)
                if not m_if:
                    raise ValueError(f"Malformed conditional statement: {cur!r}")
                cond_expr = m_if.group(1)
                body_stmt = m_if.group(2).strip()
                if body_stmt.startswith("{") and body_stmt.endswith("}"):
                    body_stmt = body_stmt[1:-1].strip().rstrip(";").strip()
                fire = True
                for clause in cond_expr.split("&&"):
                    mc = re.match(r"^\s*\w+\[(\d+)\]\s*==\s*([01])\s*$", clause)
                    if not mc:
                        raise ValueError(f"Unsupported condition clause in capsule QASM: {clause!r}")
                    c_idx, expected = int(mc.group(1)), int(mc.group(2))
                    actual = flat_cbits[c_idx] if c_idx < len(flat_cbits) else 0
                    if actual != expected:
                        fire = False
                        break
                if not fire:
                    continue
                cur = body_stmt

            m_reset = re.match(r"^reset\s+\w+\[(\d+)\]$", cur)
            if m_reset:
                rq = int(m_reset.group(1))
                out_bit = collapse_qubit_py(rq, rng)
                if out_bit == 1:
                    apply_1q(rq, 0, 0, 1, 0, 1, 0, 0, 0)
                continue

            m_meas_c = re.match(r"^\w+\[(\d+)\]\s*=\s*measure\s+\w+\[(\d+)\]$", cur)
            if m_meas_c:
                c_slot, mq = int(m_meas_c.group(1)), int(m_meas_c.group(2))
                out_bit = collapse_qubit_py(mq, rng)
                cbits[mq] = out_bit
                while c_slot >= len(flat_cbits):
                    flat_cbits.append(0)
                flat_cbits[c_slot] = out_bit
                continue

            m_meas_2 = re.match(r"^measure\s+\w+\[(\d+)\](?:\s*->\s*\w+\[(\d+)\])?$", cur)
            if m_meas_2:
                mq = int(m_meas_2.group(1))
                c_slot = int(m_meas_2.group(2)) if m_meas_2.group(2) is not None else mq
                out_bit = collapse_qubit_py(mq, rng)
                cbits[mq] = out_bit
                while c_slot >= len(flat_cbits):
                    flat_cbits.append(0)
                flat_cbits[c_slot] = out_bit
                continue

            exec_single_op(cur)

        if not has_explicit_measure:
            for mq in range(num_qubits):
                cbits[mq] = collapse_qubit_py(mq, rng)

        bs = "".join("1" if cbits[q] else "0" for q in range(num_qubits - 1, -1, -1))
        counts[bs] = counts.get(bs, 0) + 1

    return num_qubits, counts


def _compute_entropy_and_parity(counts: dict[str, int], shots: int) -> tuple[float, float]:
    if shots <= 0:
        return 0.0, 0.0
    entropy = 0.0
    parity_sum = 0
    for bs, count in counts.items():
        p = count / shots
        if p > 0:
            entropy -= p * math.log2(p)
        ones = bs.count("1")
        parity_sum += (1 if ones % 2 == 0 else -1) * count
    return round(entropy, 4), round(parity_sum / shots, 6)


# ── Capsule Runtime & Event Store ─────────────────────────────────────────────


class CapsuleExecutionRuntime:
    """
    Stateful capsule execution engine with nonce tracking, idempotent replay by `capsule_sha256`,
    and cursor-resumable `osiris.execution-event.v1` streaming.
    """

    def __init__(
        self,
        *,
        allow_unsigned_local_sim: bool = True,
        trusted_signers: dict[str, str] | None = None,
    ) -> None:
        self.allow_unsigned_local_sim = allow_unsigned_local_sim
        self.trusted_signers = dict(trusted_signers or {})
        self.seen_nonces: set[str] = set()
        self.completed_by_capsule_sha: dict[str, dict[str, Any]] = {}
        self.events_by_capsule_sha: dict[str, list[dict[str, Any]]] = {}

    def _emit_event(
        self,
        capsule_sha256: str,
        request_id: str,
        event_type: str,
        payload: dict[str, Any],
        timestamp: str,
    ) -> dict[str, Any]:
        stream = self.events_by_capsule_sha.setdefault(capsule_sha256, [])
        evt = {
            "schema_version": "osiris.execution-event.v1",
            "capsule_sha256": capsule_sha256,
            "request_id": request_id,
            "sequence": len(stream),
            "event_type": event_type,
            "timestamp": timestamp,
            "payload": payload,
        }
        stream.append(evt)
        return evt

    def get_events(self, capsule_sha256: str, after_sequence: int = -1) -> list[dict[str, Any]]:
        stream = self.events_by_capsule_sha.get(capsule_sha256, [])
        return [e for e in stream if e["sequence"] > after_sequence]

    def execute_capsule(
        self,
        raw_or_obj: str | dict[str, Any],
        *,
        now_iso: str | None = None,
        created_at: str | None = None,
        sign_private_key_pem: str | None = None,
        sign_public_key_pem: str | None = None,
        sign_key_id: str | None = None,
    ) -> dict[str, Any]:
        # First check if this exact capsule_sha256 already completed (idempotent replay)
        parsed_preview: dict[str, Any] | None = None
        if isinstance(raw_or_obj, dict):
            parsed_preview = raw_or_obj
        elif isinstance(raw_or_obj, str):
            try:
                maybe = parse_json_strict(raw_or_obj)
                if isinstance(maybe, dict):
                    parsed_preview = maybe
            except Exception:
                parsed_preview = None

        if parsed_preview and isinstance(parsed_preview.get("capsule_sha256"), str):
            c_sha = parsed_preview["capsule_sha256"]
            if c_sha in self.completed_by_capsule_sha:
                # Verify that the submitted payload was not tampered before replaying
                preimage_sha = sha256_hex(jcs_canonicalize(extract_capsule_preimage(parsed_preview)))
                if preimage_sha == c_sha:
                    cached = dict(self.completed_by_capsule_sha[c_sha])
                    cached["replayed"] = True
                    return cached

        verification = verify_capsule(
            raw_or_obj,
            now_iso=now_iso,
            allow_unsigned_local_sim=self.allow_unsigned_local_sim,
            seen_nonces=self.seen_nonces,
            trusted_signers=self.trusted_signers,
        )
        if not verification["ok"] or not verification["allowed_to_execute"]:
            return {
                "ok": False,
                "replayed": False,
                "verification": verification,
                "result": None,
                "receipt_bundle": None,
                "events": [],
            }

        capsule = parsed_preview if isinstance(parsed_preview, dict) else parse_json_strict(str(raw_or_obj))
        req = capsule["request"]
        c_sha = capsule["capsule_sha256"]
        req_id = req["request_id"]
        ts = created_at or now_iso or datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

        self._emit_event(c_sha, req_id, "CAPSULE_ACCEPTED", {"capsule_sha256": c_sha}, ts)
        self._emit_event(
            c_sha,
            req_id,
            "AUTH_VERIFIED",
            {
                "scope": capsule["scope"],
                "signature_validity": verification["signature_validity"],
                "signer_trust": verification["signer_trust"],
            },
            ts,
        )
        self._emit_event(
            c_sha,
            req_id,
            "EXECUTION_STARTED",
            {"executor": "osiris-cli-python", "shots": req["shots"], "seed": req["seed"]},
            ts,
        )

        t0 = time.perf_counter()
        try:
            num_qubits, counts = _parse_and_simulate_qasm(req["qasm"], int(req["shots"]), int(req["seed"]))
        except ValueError as exc:
            err_ver = dict(verification)
            err_ver["ok"] = False
            err_ver["allowed_to_execute"] = False
            err_ver["error_code"] = "UNSUPPORTED_QASM_OPERATION"
            err_ver["errors"] = [str(exc)]
            self._emit_event(c_sha, req_id, "EXECUTION_FAILED", {"error_code": "UNSUPPORTED_QASM_OPERATION", "error": str(exc)}, ts)
            return {
                "ok": False,
                "replayed": False,
                "verification": err_ver,
                "result": None,
                "receipt_bundle": None,
                "events": self.get_events(c_sha),
            }
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)

        sorted_counts = {k: counts[k] for k in sorted(counts.keys())}
        shots = int(req["shots"])
        seed = int(req["seed"])
        sorted_probs = {k: round(v / shots, 6) for k, v in sorted_counts.items()}
        entropy_bits, parity_exp = _compute_entropy_and_parity(sorted_counts, shots)

        output_digest = {
            "counts": sorted_counts,
            "probabilities": sorted_probs,
            "entropy_bits": round(entropy_bits, 6),
            "parity_expectation": parity_exp,
        }
        output_sha256 = jcs_sha256_hex(output_digest)

        noise_req = req.get("noise", {"depolarizing": 0, "dephasing": 0, "readout": 0})
        legacy_v1_out_sha = compute_legacy_v1_output_sha256(
            counts,
            shots,
            seed,
            {
                "depolarizing1Q": noise_req.get("depolarizing", 0),
                "depolarizing2Q": noise_req.get("dephasing", 0),
                "readoutError": noise_req.get("readout", 0),
            },
            num_qubits,
            req["qasm_sha256"],
        )
        legacy_v1_rcpt_sha = compute_legacy_v1_receipt_sha256(
            engine="dna-lang-ts-statevector/1.0",
            output_sha256=legacy_v1_out_sha,
            qasm_sha256=req["qasm_sha256"],
            seed=seed,
            shots=shots,
            source_sha256=req["source_sha256"],
            timestamp=ts,
        )

        receipt_preimage = {
            "schema_version": "osiris.evidence-receipt.v2",
            "canonicalization": "RFC-8785-JCS",
            "evidence_class": "SIMULATED",
            "scientific_validity": "NOT_ESTABLISHED_BY_RECEIPT",
            "created_at": ts,
            "executor": {
                "engine": "dna-lang-ts-statevector",
                "version": "1.0.0",
                "execution_mode": "osiris-cli-python",
                "hardware": False,
                "prng": "mulberry32-v1",
            },
            "source_sha256": req["source_sha256"],
            "qasm_sha256": req["qasm_sha256"],
            "compiler_passes": req.get("compiler_passes", []),
            "execution_parameters": {
                "num_qubits": num_qubits,
                "shots": shots,
                "seed": seed,
                "noise": {
                    "depolarizing": noise_req.get("depolarizing", 0),
                    "dephasing": noise_req.get("dephasing", 0),
                    "readout": noise_req.get("readout", 0),
                },
            },
            "output_digest": output_digest,
            "output_sha256": output_sha256,
            "legacy_v1_output_sha256": legacy_v1_out_sha,
            "legacy_v1_receipt_sha256": legacy_v1_rcpt_sha,
        }
        receipt_preimage_json = jcs_canonicalize(receipt_preimage)
        receipt_sha256 = sha256_hex(receipt_preimage_json)
        sig_block: dict[str, Any] = {
            "status": "UNSIGNED",
            "algorithm": None,
            "key_id": None,
            "public_key_pem": None,
            "signature_hex": None,
        }
        if sign_private_key_pem and sign_public_key_pem:
            sig_block = {
                "status": "SIGNED",
                "algorithm": "Ed25519",
                "key_id": sign_key_id or "osiris-cli-node-beta",
                "public_key_pem": sign_public_key_pem,
                "signature_hex": sign_ed25519_pem_message(receipt_preimage_json, sign_private_key_pem),
            }
        receipt = {
            **receipt_preimage,
            "receipt_id": f"osiris-rcpt-v2-{receipt_sha256[:16]}",
            "receipt_sha256": receipt_sha256,
            "signature": sig_block,
            "ledger_proof": {
                "status": "NOT_IN_LEDGER",
                "ledger_id": None,
                "sequence": None,
                "entry_sha256": None,
                "previous_entry_sha256": None,
            },
        }

        receipt_bundle = {
            "bundle_version": "osiris.evidence-bundle.v2",
            "template_id": req.get("template_id"),
            "source": req["source"],
            "openqasm3": req["qasm"],
            "receipt": receipt,
            "legacy_v1_receipt": None,
        }

        execution_result = {
            "schema_version": "osiris.execution-result.v1",
            "request_id": req_id,
            "status": "COMPLETED",
            "evidence_class": "SIMULATED",
            "executor": {
                "engine": "dna-lang-ts-statevector",
                "version": "1.0.0",
                "execution_mode": "osiris-cli-python",
                "prng": "mulberry32-v1",
            },
            "num_qubits": num_qubits,
            "shots": shots,
            "seed": seed,
            "counts": sorted_counts,
            "probabilities": sorted_probs,
            "metrics": {
                "depth": max(1, len(req["qasm"].splitlines())),
                "gate_count": max(1, len(req["qasm"].splitlines())),
                "two_qubit_gates": req["qasm"].count("cx ") + req["qasm"].count("cz "),
                "entropy_bits": round(entropy_bits, 6),
                "parity_expectation": parity_exp,
                "elapsed_ms": elapsed_ms,
            },
            "output_sha256": output_sha256,
            "completed_at": ts,
            "error_code": None,
            "error_message": None,
        }

        self._emit_event(
            c_sha,
            req_id,
            "EXECUTION_COMPLETED",
            {"output_sha256": output_sha256, "counts": sorted_counts},
            ts,
        )
        self._emit_event(
            c_sha,
            req_id,
            "RECEIPT_GENERATED",
            {"receipt_id": receipt["receipt_id"], "receipt_sha256": receipt_sha256},
            ts,
        )

        outcome = {
            "ok": True,
            "replayed": False,
            "verification": verification,
            "result": execution_result,
            "receipt_bundle": receipt_bundle,
            "events": self.get_events(c_sha),
        }
        self.completed_by_capsule_sha[c_sha] = outcome
        return outcome


# ── Hardened Loopback Bridge HTTP Request Dispatcher ──────────────────────────

ALLOWED_LOOPBACK_ORIGINS = frozenset(
    {
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://quantumagentlab.com",
        "https://www.quantumagentlab.com",
        "https://quantumosiris.com",
        "https://www.quantumosiris.com",
    }
)


class LoopbackBridgeService:
    """
    Pure request-handling logic for the local `127.0.0.1:8788` reference bridge so unit tests
    can exercise Host/Origin validation, pairing token issuance, payload size caps, and event
    replay directly or over an actual TCP socket.
    """

    def __init__(
        self,
        *,
        expected_host: str = "127.0.0.1:8788",
        pairing_code: str | None = None,
        runtime: CapsuleExecutionRuntime | None = None,
    ) -> None:
        self.expected_host = expected_host
        self.pairing_code = pairing_code or secrets.token_hex(12)
        self.runtime = runtime or CapsuleExecutionRuntime()
        self.active_tokens: dict[str, dict[str, Any]] = {}

    def handle_request(
        self,
        method: str,
        path: str,
        headers: dict[str, str],
        body: bytes = b"",
    ) -> tuple[int, dict[str, str], dict[str, Any]]:
        norm_headers = {k.lower(): v for k, v in headers.items()}

        # 1. Host header check (defends against DNS rebinding to 127.0.0.1)
        host = norm_headers.get("host", "")
        allowed_hosts = {self.expected_host, self.expected_host.replace("127.0.0.1", "localhost")}
        if host not in allowed_hosts:
            return (
                403,
                {"Content-Type": "application/json"},
                {"ok": False, "error_code": "INVALID_HOST_HEADER", "error": f'Untrusted Host header "{host}".'},
            )

        # 2. Origin header check (defends against drive-by cross-origin browser requests)
        origin = norm_headers.get("origin")
        if origin is not None and origin not in ALLOWED_LOOPBACK_ORIGINS:
            return (
                403,
                {"Content-Type": "application/json"},
                {"ok": False, "error_code": "UNTRUSTED_ORIGIN", "error": f'Origin "{origin}" is not in allowlist.'},
            )

        resp_headers = {"Content-Type": "application/json"}
        if origin in ALLOWED_LOOPBACK_ORIGINS:
            resp_headers["Access-Control-Allow-Origin"] = origin
            resp_headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-OSIRIS-Pairing-Code"
            resp_headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"

        if method.upper() == "OPTIONS":
            return (204, resp_headers, {})

        # 3. Payload size cap
        if len(body) > 262144:
            return (
                413,
                resp_headers,
                {"ok": False, "error_code": "PAYLOAD_TOO_LARGE", "error": "Request body exceeds 256 KiB limit."},
            )

        parsed_url = urllib.parse.urlparse(path)
        route = parsed_url.path
        query = urllib.parse.parse_qs(parsed_url.query)

        if method.upper() == "GET" and route == "/v1/health":
            return (
                200,
                resp_headers,
                {"ok": True, "service": "osiris-capsule-loopback-bridge", "version": "1.0.0"},
            )

        if method.upper() == "POST" and route == "/v1/pair":
            provided_code = norm_headers.get("x-osiris-pairing-code", "")
            if not provided_code and body:
                try:
                    data = parse_json_strict(body.decode("utf-8"))
                    if isinstance(data, dict) and isinstance(data.get("pairing_code"), str):
                        provided_code = data["pairing_code"]
                except Exception:
                    pass
            if not provided_code or not hmac.compare_digest(provided_code, self.pairing_code):
                return (
                    401,
                    resp_headers,
                    {
                        "ok": False,
                        "error_code": "PAIRING_CODE_INVALID",
                        "error": "Explicit local pairing code is required to obtain a bridge session token.",
                    },
                )
            token = secrets.token_urlsafe(24)
            expires_at = time.time() + 900  # 15 minutes
            self.active_tokens[token] = {"expires_at": expires_at, "scope": "local:sim-only"}
            return (
                200,
                resp_headers,
                {"ok": True, "token": token, "scope": "local:sim-only", "ttl_seconds": 900},
            )

        # All other routes require a valid pairing Bearer token
        auth_header = norm_headers.get("authorization", "")
        if not auth_header.startswith("Bearer "):
            return (
                401,
                resp_headers,
                {"ok": False, "error_code": "PAIRING_TOKEN_REQUIRED", "error": "Missing Bearer pairing token."},
            )
        token = auth_header[len("Bearer ") :].strip()
        tok_meta = self.active_tokens.get(token)
        if not tok_meta or time.time() >= tok_meta["expires_at"]:
            return (
                401,
                resp_headers,
                {"ok": False, "error_code": "PAIRING_TOKEN_EXPIRED_OR_INVALID", "error": "Invalid or expired pairing token."},
            )

        if method.upper() == "POST" and route == "/v1/capsules/run":
            try:
                raw_text = body.decode("utf-8")
            except UnicodeDecodeError:
                return (400, resp_headers, {"ok": False, "error_code": "INVALID_UTF8", "error": "Body is not UTF-8."})
            outcome = self.runtime.execute_capsule(raw_text)
            status_code = 200 if outcome["ok"] else 422
            return (status_code, resp_headers, outcome)

        m_events = re.match(r"^/v1/capsules/([0-9a-f]{64})/events$", route)
        if method.upper() == "GET" and m_events:
            c_sha = m_events.group(1)
            after_raw = query.get("after", ["-1"])[0]
            try:
                after_seq = int(after_raw)
            except ValueError:
                after_seq = -1
            events = self.runtime.get_events(c_sha, after_sequence=after_seq)
            return (
                200,
                resp_headers,
                {"ok": True, "capsule_sha256": c_sha, "after_sequence": after_seq, "events": events},
            )

        return (404, resp_headers, {"ok": False, "error_code": "NOT_FOUND", "error": f"Unknown route {route}"})


def run_loopback_http_server(host: str = "127.0.0.1", port: int = 8788, pairing_code: str | None = None) -> None:
    if host not in ("127.0.0.1", "localhost"):
        raise ValueError("Refusing to bind loopback capsule bridge to non-loopback interface.")
    service = LoopbackBridgeService(expected_host=f"{host}:{port}", pairing_code=pairing_code)

    class Handler(http.server.BaseHTTPRequestHandler):
        def _dispatch(self, method: str) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(min(length, 300000)) if length > 0 else b""
            hdrs = {k: v for k, v in self.headers.items()}
            status, resp_hdrs, payload = service.handle_request(method, self.path, hdrs, body)
            self.send_response(status)
            for hk, hv in resp_hdrs.items():
                self.send_header(hk, hv)
            self.end_headers()
            if method != "OPTIONS":
                self.wfile.write(json.dumps(payload).encode("utf-8"))

        def do_GET(self) -> None:  # noqa: N802
            self._dispatch("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._dispatch("POST")

        def do_OPTIONS(self) -> None:  # noqa: N802
            self._dispatch("OPTIONS")

        def log_message(self, fmt: str, *args: Any) -> None:
            return

    server = http.server.HTTPServer((host, port), Handler)
    print(f"OSIRIS Loopback Capsule Bridge listening on http://{host}:{port}", flush=True)
    if pairing_code:
        # Supervised mode: the code was provisioned out of band (0600 file); never echo it into logs.
        print("Local Pairing Code: provisioned out of band (not logged)", flush=True)
    else:
        print(f"Local Pairing Code: {service.pairing_code}", flush=True)
    server.serve_forever()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="OSIRIS CLI Reference Capsule Handler")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_run = sub.add_parser("run", help="Verify and execute an OSIRIS execution capsule JSON file")
    p_run.add_argument("--capsule", required=True, help="Path to capsule JSON file")
    p_run.add_argument("--out", help="Optional path to write the resulting receipt bundle JSON")
    p_run.add_argument("--sign-key", help="Optional Ed25519 PKCS#8 private key PEM path")
    p_run.add_argument("--pub-key", help="Optional Ed25519 SPKI public key PEM path")
    p_run.add_argument("--key-id", default="osiris-cli-node-beta", help="Signer key ID")
    p_run.add_argument(
        "--created-at",
        help="Optional UTC timestamp (YYYY-MM-DDTHH:MM:SS[.fff]Z) recorded as the receipt created_at; defaults to the current UTC time",
    )

    p_ver = sub.add_parser("verify", help="Verify an OSIRIS execution capsule JSON file without executing")
    p_ver.add_argument("--capsule", required=True, help="Path to capsule JSON file")

    p_srv = sub.add_parser("serve", help="Run the hardened local loopback bridge on 127.0.0.1:8788")
    p_srv.add_argument("--host", default="127.0.0.1")
    p_srv.add_argument("--port", type=int, default=8788)
    p_srv.add_argument("--pairing-code", default=os.environ.get("OSIRIS_LOOPBACK_PAIRING_CODE"))

    args = parser.parse_args(argv)

    if args.cmd == "verify":
        raw = Path(args.capsule).read_text(encoding="utf-8")
        report = verify_capsule(raw)
        print(json.dumps(report, indent=2))
        return 0 if report["ok"] else 1

    if args.cmd == "run":
        if args.created_at is not None and not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z", args.created_at
        ):
            parser.error("--created-at must be a UTC timestamp like 2026-11-30T00:00:00.000Z")
        raw = Path(args.capsule).read_text(encoding="utf-8")
        priv_pem = Path(args.sign_key).read_text(encoding="utf-8") if getattr(args, "sign_key", None) else None
        pub_pem = Path(args.pub_key).read_text(encoding="utf-8") if getattr(args, "pub_key", None) else None
        runtime = CapsuleExecutionRuntime()
        outcome = runtime.execute_capsule(
            raw,
            sign_private_key_pem=priv_pem,
            sign_public_key_pem=pub_pem,
            sign_key_id=getattr(args, "key_id", None),
            created_at=args.created_at,
        )
        if args.out and outcome["ok"] and outcome["receipt_bundle"]:
            Path(args.out).write_text(json.dumps(outcome["receipt_bundle"], indent=2), encoding="utf-8")
        print(json.dumps(outcome, indent=2))
        return 0 if outcome["ok"] else 1

    if args.cmd == "serve":
        run_loopback_http_server(host=args.host, port=args.port, pairing_code=args.pairing_code)
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())

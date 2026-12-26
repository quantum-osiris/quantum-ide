"""Offline structural and digest checks only. No SDK, credential or network access.

Usage: python3 worker/verify_bluequbit_receipt.py exported.json
Use "-" for stdin. For independent compilation and statevector checks, import
the same file in the IDE's verifier. Neither operation verifies cloud origin.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from datetime import datetime
from pathlib import Path

from osiris_receipt_verifier import jcs_sha256_hex, jcs_format_number, parse_json_strict, sha256_hex

MAX_BYTES = 1_048_576
UUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}", re.I)
GATES = {
    **dict.fromkeys("x y z h s sdg t tdg sx rx ry rz p".split(), 1),
    **dict.fromkeys("cx cz swap rzz".split(), 2),
    "ccx": 3,
}


def require(condition):
    if not condition:
        raise ValueError("Invalid BlueQubit evidence")


def shape(row, fields):
    require(type(row) is dict and set(row) == set(fields.split()))


def numeric(n):
    return type(n) in (int, float) and math.isfinite(n)


def circuit(snapshot):
    shape(snapshot, "source sourceSha256 qasm qasmSha256 ir irSha256")
    ir = snapshot["ir"]
    shape(ir, "qubits ops measurements")
    n = ir["qubits"]
    require(type(n) is int and 1 <= n <= 12)
    require(type(ir["ops"]) is list and 1 <= len(ir["ops"]) <= 2000)
    require(ir["measurements"] == list(range(n)) and all(type(i) is int for i in ir["measurements"]))
    require(0 < len(snapshot["source"].encode("utf-8")) <= 65536)
    require(sha256_hex(snapshot["source"]) == snapshot["sourceSha256"])
    require(jcs_sha256_hex(ir) == snapshot["irSha256"])
    lines = ["OPENQASM 3.0;", 'include "stdgates.inc";', f"qubit[{n}] q;", f"bit[{n}] c;"]
    for gate in ir["ops"]:
        shape(gate, "op qubits params")
        op, qs, params = gate["op"], gate["qubits"], gate["params"]
        require(op in GATES and type(qs) is list and len(qs) == len(set(qs)) == GATES[op])
        require(all(type(q) is int and 0 <= q < n for q in qs))
        require(type(params) is list and len(params) == int(op in {"rx", "ry", "rz", "p", "rzz"}))
        require(all(numeric(p) for p in params))
        angle = f"({jcs_format_number(params[0])})" if params else ""
        lines.append(f"{op}{angle} " + ", ".join(f"q[{q}]" for q in qs) + ";")
    lines.extend(f"c[{q}] = measure q[{q}];" for q in range(n))
    require(snapshot["qasm"] == "\n".join(lines))
    require(sha256_hex(snapshot["qasm"]) == snapshot["qasmSha256"])
    return n


def oq2_digest(ir):
    n = ir["qubits"]
    lines = ["// Quantum Agent Lab CPU v1", "OPENQASM 2.0;", 'include "qelib1.inc";',
             f"qreg q[{n}];", f"creg c[{n}];"]
    for gate in ir["ops"]:
        op, qs, params = gate["op"], gate["qubits"], gate["params"]
        targets = ",".join(f"q[{q}]" for q in qs)
        angle = f"({jcs_format_number(params[0])})" if params else ""
        if op == "rzz":
            lines.extend([f"cx {targets};", f"rz{angle} q[{qs[1]}];", f"cx {targets};"])
        elif op == "sx":
            lines.append(f"rx(pi/2) {targets};")
        else:
            name = "rz" if op == "p" else op
            lines.append(f"{name}{angle} {targets};")
    lines.extend(f"measure q[{q}] -> c[{q}];" for q in range(n))
    return sha256_hex("\n".join(lines))


def check(data):
    shape(data, """schema_version canonicalization evidence_class hardware provider providerVerified
        status exportedAt verification scientific_validity compiler workerProfile submittedFormat
        measurementMode bitOrder frozen job result observedShots rawCountsSha256 normalizedCountsSha256
        resultSha256 check agreement receipt_sha256""")
    require(data["schema_version"] == "osiris.evidence-receipt.bluequbit.v1")
    require(data["canonicalization"] == "RFC-8785-JCS")
    require(data["provider"] == "bluequbit" and data["providerVerified"] is False)
    require(data["status"] == "COMPLETED_REPORTED" and data["verification"] == "OFFLINE_INTEGRITY_ONLY")
    require(data["hardware"] is False and data["evidence_class"] == "SIMULATED")
    require(data["measurementMode"] == "BITSTRING_COUNTS" and data["bitOrder"] == "c[n-1]..c[0]")
    require(data["scientific_validity"] == "NOT_ESTABLISHED_BY_RECEIPT")
    require(data["agreement"] == data["check"]["agreement"] in {"PASS", "FAIL", "INCONCLUSIVE"})
    require(data["receipt_sha256"] == jcs_sha256_hex({k: v for k, v in data.items() if k != "receipt_sha256"}))
    require(data["compiler"] == "quantum-ide/engine.ts@9db25899e139e70faa9a77d548a070963b9fc3ea")
    for stamp in (data["job"]["createdAt"], data["exportedAt"]):
        require(re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})", stamp))
        require(datetime.fromisoformat(stamp).tzinfo is not None)
    n = circuit(data["frozen"])
    result, job = data["result"], data["job"]
    shape(result, "providerJobId device shots counts runtimeSeconds costUsd tag submittedSha256")
    shape(job, "jobId providerJobId workspaceId credentialVersion shots tag estimatedCostUsd createdAt")
    require(all(UUID.fullmatch(job[k]) for k in ("jobId", "workspaceId", "credentialVersion")))
    require(job["jobId"] == job["tag"] == result["tag"])
    require(re.fullmatch(r"[A-Za-z0-9._:-]{1,160}", job["providerJobId"]))
    require(job["providerJobId"] == result["providerJobId"])
    require(re.fullmatch(r"[a-f0-9]{64}", result["submittedSha256"]))
    common = dict(device="cpu", maxShots=4096, maxQubits=12, maxOps=2000)
    if oq2_digest(data["frozen"]["ir"]) == result["submittedSha256"]:
        require(data["submittedFormat"] == "cirq-oq2-utf8")
        require(data["workerProfile"] == dict(adapter="qal-neon-oq2-v1", **common))
    else:
        require(data["submittedFormat"] == "qiskit-qasm2-utf8")
        require(data["workerProfile"] == dict(bluequbit="0.20.0b1", qiskit="2.6.3", **common))
    require(result["device"] == "cpu" and numeric(result["costUsd"]) and result["costUsd"] == 0)
    require(numeric(job["estimatedCostUsd"]) and job["estimatedCostUsd"] == 0)
    duration = result["runtimeSeconds"]
    require(duration is None or (numeric(duration) and duration >= 0))
    counts = result["counts"]
    require(type(counts) is dict and all(len(k) == n and set(k) <= {"0", "1"} for k in counts))
    require(all(type(v) is int and 0 <= v <= 4096 for v in counts.values()))
    require(all(type(v) is int for v in (data["observedShots"], result["shots"], job["shots"])))
    require(1 <= sum(counts.values()) == data["observedShots"] == result["shots"] == job["shots"] <= 4096)
    require(data["rawCountsSha256"] == data["normalizedCountsSha256"] == jcs_sha256_hex(counts))
    require(data["resultSha256"] == jcs_sha256_hex(result))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file")
    args = parser.parse_args()
    try:
        if args.file == "-":
            raw = sys.stdin.buffer.read(MAX_BYTES + 1)
        else:
            with Path(args.file).open("rb") as f:
                raw = f.read(MAX_BYTES + 1)
        check(parse_json_strict(raw.decode("utf-8"), max_bytes=MAX_BYTES))
    except (ValueError, KeyError, TypeError, OSError, RecursionError, OverflowError):
        print(json.dumps({"integrity": "REJECTED", "providerVerified": False}))
        return 1
    print(json.dumps({"integrity": "CONSISTENT", "providerVerified": False,
                      "sourceRecompiled": False, "agreementRecomputed": False, "hardware": False}))
    return 0


if __name__ == "__main__":
    sys.exit(main())

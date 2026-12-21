"""Build server-only BlueQubit QPY inputs from the immutable published catalog, offline.
Requires bluequbit 0.20.0b1, qiskit 2.6.3, qiskit-qasm3-import 0.6.0.
No SDK client, network requests or account credentials.
"""
import base64
import hashlib
import json
import zlib
from importlib.metadata import version
from pathlib import Path

import qiskit.qasm3
from bluequbit.circuit_serialization import decode_circuit, encode_circuit_with_fallback

root = Path(__file__).resolve().parents[1]
folder = root / "lib/horus-qpu"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def ordered(circuit):
    return [[op.operation.name, [circuit.find_bit(q).index for q in op.qubits],
             [circuit.find_bit(b).index for b in op.clbits],
             [float(v) for v in op.operation.params]] for op in circuit.data]


def main():
    for package, pin in (("bluequbit", "0.20.0b1"), ("qiskit", "2.6.3"), ("qiskit-qasm3-import", "0.6.0")):
        if version(package) != pin:
            raise ValueError(package)
    catalog = json.loads((folder / "catalog.json").read_bytes())
    if catalog["planSha256"] != "56d966b9299c39d9f2b8cee790f592b783480432898c694bc1ea39b84d09e2a3":
        raise ValueError("Unrecognized campaign")
    result = []
    for item in catalog["cases"]:
        raw = (root / "public" / item["qasmUrl"].lstrip("/")).read_bytes()
        if digest(raw) != item["qasmSha256"]:
            raise ValueError("QASM mismatched")
        circuit = qiskit.qasm3.loads(raw.decode())
        circuit.name = item["id"]
        encoded = encode_circuit_with_fallback(circuit)
        if encoded["circuit_type"] != "Qiskit":
            raise ValueError("Expected Qiskit QPY")
        instructions = ordered(decode_circuit(encoded))
        if digest(json.dumps(instructions, separators=(",", ":")).encode()) != item["instructionSha256"]:
            raise ValueError("Instructions changed")
        data = base64.b64decode(encoded["circuit"], validate=True)
        result.append({"id":item["id"], "qasmSha256":item["qasmSha256"], "qpySha256":digest(data),
                       "qpyDeflate":base64.b64encode(zlib.compress(data, 9)).decode()})
    if len(result) != 22:
        raise ValueError("Wrong panel size")
    (folder / "qpy.json").write_text(json.dumps(result, indent=2)+"\n")
    print("Verified and serialized 22 inputs")


if __name__ == "__main__":
    main()

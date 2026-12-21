"""Package the audited controls. Supply the controls directory and an optional output path."""

import json
import sys
from hashlib import sha256
from pathlib import Path

import rfc8785

MANIFEST = "a5d3aec3a01af1155b539fa1f008aeb1cadd9e17652ba90b0530754c35ab8ea4"
IDS = ("probe_q0", "probe_q1", "probe_q2", "probe_q3", "echo_null", "echo_pi")


def main(root: Path, target: Path) -> None:
    raw = (root / "manifest.json").read_bytes()
    if sha256(raw).hexdigest() != MANIFEST:
        raise ValueError("Unexpected control manifest")
    meta = json.loads(raw)
    cases = []
    for name in IDS:
        c = meta["cases"][name]
        dna = (root / f"{name}.dna").read_bytes()
        qasm = (root / f"{name}.qasm").read_bytes()
        if (
            sha256(dna).hexdigest() != c["sourceSha256"]
            or sha256(qasm).hexdigest() != c["qasmSha256"]
        ):
            raise ValueError(f"Input mismatch for {name}")
        cases.append(
            {
                "id": name,
                "dna": dna.decode(),
                "qasm": qasm.decode(),
                "sourceSha256": c["sourceSha256"],
                "qasmSha256": c["qasmSha256"],
                "irSha256": c["irSha256"],
                "depth": c["raw"]["depth"],
                "twoQubit": c["raw"]["count"].get("cx", 0),
                "oracle": c["expected"],
            }
        )
    plan = {
        "schema": "horus.calibration.v1",
        "compiler": meta["compiler"],
        "shots": 1000,
        "bitOrder": "q3q2q1q0",
        "cases": cases,
    }
    plan["planSha256"] = sha256(rfc8785.dumps(plan)).hexdigest()
    target.write_bytes((json.dumps(plan, indent=2) + "\n").encode())
    print(plan["planSha256"])


if __name__ == "__main__":
    main(
        Path(sys.argv[1]),
        Path(sys.argv[2]) if len(sys.argv) > 2 else Path("programs.json"),
    )

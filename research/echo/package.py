"""Replay the single order draw and rebuild Experiment 03 from the Experiment 02 plan."""

import json
import sys
from hashlib import sha256
from pathlib import Path

import rfc8785

PARENT = "fd9f748c45992bd822cc61a593ab4a1ae6078694c73043623a157ecc3c60521d"
DRAW = "b0024d85785d2e24f1fb647b8f8a31261af5304eca2429982cbdfed4c329feb0"


def build(source: Path, destination: Path) -> None:
    prior = json.loads(source.read_bytes())
    if (
        prior.pop("planSha256") != PARENT
        or sha256(rfc8785.dumps(prior)).hexdigest() != PARENT
    ):
        raise ValueError("Calibration plan changed")
    originals = {c["id"]: c for c in prior["cases"]}
    bit = sha256(bytes.fromhex(DRAW)).digest()[0] & 1
    echoes = ["echo_null", "echo_pi"]
    if bit:
        echoes.reverse()
    ids = [f"pre_q{i}" for i in range(4)] + echoes + [f"post_q{i}" for i in range(4)]
    cases = []
    for name in ids:
        origin = name if name in echoes else "probe_" + name.split("_")[1]
        c = originals[origin]
        if (
            sha256(c["dna"].encode()).hexdigest() != c["sourceSha256"]
            or sha256(c["qasm"].encode()).hexdigest() != c["qasmSha256"]
        ):
            raise ValueError(f"Input mismatch for {origin}")
        cases.append({**c, "id": name, "originalId": origin})
    plan = {
        "schema": "horus.echo.v1",
        "compiler": prior["compiler"],
        "parentPlanSha256": PARENT,
        "bitOrder": prior["bitOrder"],
        "shots": 1000,
        "randomization": {
            "drawHex": DRAW,
            "rule": "sha256(raw bytes)[0] & 1; 0 = null first, 1 = pi first",
            "bit": bit,
        },
        "stages": [ids[:4], [ids[4]], [ids[5]], ids[6:]],
        "analysis": {
            "minimumHits": 900,
            "requireDistinct": True,
            "requireAgreement": True,
            "darkWords": ["0000", "0101", "1010"],
            "contrast": "pi - null",
            "blocks": 1,
        },
        "cases": cases,
    }
    plan["planSha256"] = sha256(rfc8785.dumps(plan)).hexdigest()
    destination.write_bytes((json.dumps(plan, indent=2) + "\n").encode())
    print(plan["planSha256"])


if __name__ == "__main__":
    build(Path(sys.argv[1]), Path(sys.argv[2]))

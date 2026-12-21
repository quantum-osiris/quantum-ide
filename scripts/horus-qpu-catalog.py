"""Build or verify the public HORUS catalog from the frozen v2 replication archives.

Offline only. Supply --campaign PATH for a byte comparison against the campaign.
Add --write to refresh the derived files. No provider access or code execution
from an archive. Run node --test tests/horus-catalog.test.mjs for local replay.
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile

REPO = Path(__file__).resolve().parents[1]
CATALOG = Path("lib/horus-qpu/catalog.json")
PUBLIC = Path("public/horus-qpu")
PLAN = "56d966b9299c39d9f2b8cee790f592b783480432898c694bc1ea39b84d09e2a3"
COMPARISON = "dd31edc2b8de5771f237c493e0064e9146212cb4ee826ce2ad7e357461b822ad"
STUDIES = {
    "spreading": (
        "Pauli-weight",
        "Kicked Ising chain",
        18,
        "25505106",
        "25501448",
        "1fbf7df3b2f08aabd56e6906d7df55f044c68ddc28ac3d79ba28af3d42a4e012",
    ),
    "torus": (
        "Logical-loops",
        "Logical-loop interference",
        19,
        "25505116",
        "25501458",
        "44e17fde679f1b7d7a0aa9274f2d2f01533811e37cc22ec79e9d4c0084ed26b9",
    ),
}
ARMS = {
    "cpu": ("baseline", "cpu", 32768, 0.0),
    "qpu": ("hardware", "quantum", 1000, 0.72),
}


def require(value, reason):
    if not value:
        raise ValueError(reason)


def digest(data):
    return sha256(data).hexdigest()


def pack(obj):
    return (
        json.dumps(obj, sort_keys=True, allow_nan=False, separators=(",", ":")) + "\n"
    ).encode()


def unique(items):
    obj = dict(items)
    require(len(obj) == len(items), "Duplicate JSON key")
    return obj


def read(data):
    return json.loads(data, object_pairs_hook=unique)


def title(name):
    controls = {
        "op_t0": "Central X control",
        "tor_fault_y": "Injected X₂ fault · Y",
        "tor_pi_even": "π endpoint · Even",
        "tor_pi_odd": "π endpoint · Odd",
    }
    if name in controls:
        return controls[name]
    if name.startswith("op_"):
        _, arm, t = name.split("_")
        arm = "Free" if arm == "free" else "Tilted"
        return f"{arm} · Echo" if t == "echo" else f"{arm} · t = {t[1:]}"
    _, shape, parity, axis = name.split("_")
    return f"{'Straight' if shape == 'line' else 'Bent'} · {parity.title()} · {axis.upper()}"


def generate(campaign):
    run = campaign / "hardware"
    plan_bytes = (run / "plan.json").read_bytes()
    comparison_bytes = (run / "comparison.json").read_bytes()
    require(
        digest(plan_bytes) == PLAN and digest(comparison_bytes) == COMPARISON,
        "Frozen plan or comparison differs",
    )
    plan = read(plan_bytes)
    report = read(comparison_bytes)
    require(
        digest((run / "compare.py").read_bytes()) == plan["analysis_sha256"],
        "Analysis digest",
    )
    records = {row["case"]: (i, row) for i, row in enumerate(plan["records"])}
    require(len(records) == len(plan["records"]) == 22, "Case schedule")
    files = {}
    job_ids = set()
    cases = []
    studies = []
    contrasts = []

    def asset(name, data):
        path = PUBLIC / name
        require(
            path not in files
            and ".." not in path.parts
            and path.is_relative_to(PUBLIC),
            "Duplicate or unsafe path",
        )
        files[path] = data
        return "/" + path.relative_to("public").as_posix()

    for study, (slug, label, width, v2, v1, pin) in STUDIES.items():
        archive = campaign / "publication" / study / f"{slug}-replication.zip"
        require(
            digest(archive.read_bytes()) == pin, f"Unrecognized publication {study}"
        )
        prefix = f"baseline/{study}"
        with ZipFile(archive) as z:
            require(
                len(z.namelist()) == len(set(z.namelist())) and z.testzip() is None,
                "ZIP integrity",
            )
            for line in z.read("SHA256SUMS").decode().splitlines():
                checksum, path = line.split("  ", 1)
                require(digest(z.read(path)) == checksum, path)
            require(z.read("hardware/plan.json") == plan_bytes, "Publication plan")
            require(
                z.read("compare.py") == (run / "compare.py").read_bytes(),
                "Publication analysis",
            )
            panel = report["studies"][study]
            require(
                read(z.read("comparison.json"))["studies"][study] == panel,
                "Publication comparison",
            )
            programs = z.read(f"{prefix}/build/manifest.json")
            frozen = read(programs)
            provider = read(z.read("provider-inputs.json"))
            require(
                digest(programs) == panel["manifest"]
                and set(frozen["cases"]) == set(panel["cases"]) == set(provider),
                "Manifest linkage",
            )
            studies.append(
                {
                    "id": study,
                    "title": label,
                    "width": width,
                    "doi": "10.5281/zenodo." + v2,
                    "baselineDoi": "10.5281/zenodo." + v1,
                    "manifestSha256": digest(programs),
                    "archiveSha256": pin,
                    "compilerRevision": frozen["compiler"],
                }
            )
            for name, meta in frozen["cases"].items():
                index, rec = records[name]
                require(
                    rec["study"] == study
                    and rec["manifest"] == panel["manifest"]
                    and rec["width"] == width == meta["wires"],
                    name,
                )
                pair = panel["cases"][name]
                dna = z.read(f"{prefix}/build/{name}.dna")
                qasm = z.read(f"{prefix}/build/{name}.qasm")
                require(
                    digest(dna) == rec["source"] == meta["source_sha256"],
                    name + " source",
                )
                require(
                    digest(qasm)
                    == rec["qasm"]
                    == meta["qasm_sha256"]
                    == pair["qasm_sha256"],
                    name + " QASM",
                )
                base = f"{study}/{name}"
                instructions = provider[name]["baseline"]["instruction_sha256"]
                entry = {
                    "id": name,
                    "study": study,
                    "title": title(name),
                    "width": width,
                    "gates": meta["gates"],
                    "depth": meta["depth"],
                    "twoQubit": meta["two_qubit"],
                    "order": index,
                    "sourceUrl": asset(base + ".dna", dna),
                    "qasmUrl": asset(base + ".qasm", qasm),
                    "sourceSha256": digest(dna),
                    "qasmSha256": digest(qasm),
                    "irSha256": meta["ir_sha256"],
                    "instructionSha256": instructions,
                    "delta": pair["hardware_minus_baseline"],
                }
                for arm, (key, device, n, cost) in ARMS.items():
                    before = arm == "cpu"
                    raw = z.read(
                        f"{prefix}/cloud/{name}.json"
                        if before
                        else f"hardware/{base}.json"
                    )
                    if before:
                        require(
                            digest(raw) == rec["baseline_sha256"], name + " CPU record"
                        )
                        job_id = rec["baseline_job"]
                    else:
                        require(
                            raw == (run / study / f"{name}.json").read_bytes(),
                            name + " hardware record",
                        )
                        for suffix in ("job", "intent"):
                            ledger = f"ledger/{name}.{suffix}"
                            require(
                                z.read("hardware/" + ledger)
                                == (run / ledger).read_bytes(),
                                name + " ledger",
                            )
                        ref = read(z.read(f"hardware/ledger/{name}.job"))
                        job_id = ref["job_id"]
                        require(ref["plan"] == PLAN, name + " acquisition")
                    job = read(raw)
                    stats = pair[key]
                    registered = provider[name][key]
                    require(
                        job_id
                        == job["job_id"]
                        == registered["job_id"]
                        == stats["job_id"]
                        and job_id not in job_ids,
                        name + " ID",
                    )
                    job_ids.add(job_id)
                    require(
                        job["case"] == name
                        and job["status"] == "COMPLETED"
                        and job["provider"] == "BlueQubit"
                        and job["device"] == device
                        and job["width"] == width,
                        name + " identity",
                    )
                    require(
                        job["shots"] == n
                        and job["cost_usd"] == cost
                        and job["tags"]["qasm"] == digest(qasm),
                        name + " metadata",
                    )
                    require(
                        before
                        or (job["order"] == index and job["tags"]["plan"] == PLAN),
                        name + " order",
                    )
                    require(
                        registered["instruction_sha256"] == instructions
                        and registered["program_sha256"] == digest(qasm)
                        and registered["measurements"]
                        == [[i, i] for i in range(width)],
                        name + " provider input",
                    )
                    require(
                        digest(raw) == stats["file_sha256"]
                        and datetime.fromisoformat(job["created"]).tzinfo is not None,
                        name + " provenance",
                    )
                    counts = job["counts"]
                    require(
                        all(
                            len(k) == width
                            and not set(k) - {"0", "1"}
                            and type(c) is int
                            and c > 0
                            for k, c in counts.items()
                        )
                        and sum(counts.values()) == n,
                        name + " counts",
                    )
                    # Allowlisted records retain every original bin without account or job identifiers.
                    clean = pack(
                        {
                            "case": name,
                            "device": device,
                            "width": width,
                            "shots": n,
                            "counts": counts,
                        }
                    )
                    entry[arm] = {
                        "shots": n,
                        "device": device,
                        "created": job["created"],
                        "historicalCostUsd": cost,
                        "countsUrl": asset(f"{base}.{arm}.json", clean),
                        "countsSha256": digest(clean),
                        "metrics": stats["metrics"],
                    }
                    pair[key] = {
                        k: stats[k]
                        for k in ("shots", "device", "file_sha256", "metrics")
                    }
                cases.append(entry)
            for row in panel["contrasts"]:
                contrasts.append(
                    {
                        "study": study,
                        "positive": row["positive"],
                        "negative": row["negative"],
                        "metric": row["metric"],
                        "cpu": row["baseline"],
                        "qpu": row["hardware"],
                        "delta": row["hardware_minus_baseline"],
                    }
                )
    require(
        len(job_ids) == 44 and len(cases) == 22 and len(contrasts) == 12,
        "Incomplete study",
    )
    report["schema"] = "horus.public_comparison.v1"
    catalog = {
        "schema": "horus.qpu.catalog.v1",
        "planSha256": PLAN,
        "comparisonUrl": asset("comparison.json", pack(report)),
        "manifestUrl": "/horus-qpu/manifest.json",
        "totals": {
            "cases": len(cases),
            "cpuShots": 720896,
            "qpuShots": 22000,
            "historicalCostUsd": 15.84,
        },
        "studies": studies,
        "cases": sorted(cases, key=lambda c: c["order"]),
        "contrasts": contrasts,
        "metricDefinitions": report["metric_definitions"],
    }
    files[CATALOG] = pack(catalog)
    manifest = {
        "schema": "horus.qpu.manifest.v1",
        "planSha256": PLAN,
        "analysisSha256": plan["analysis_sha256"],
        "originalComparisonSha256": COMPARISON,
        "catalogSha256": digest(files[CATALOG]),
        "attribution": "Agile Defense Systems LLC, HORUS v2.0. Research materials licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).",
        "derivation": "Source and OpenQASM files are unchanged. Count files retain all bins with operational metadata removed. The comparison omits job IDs and provider names. Its file_sha256 values identify the original published records.",
        "studies": studies,
        "files": {
            "/" + p.relative_to("public").as_posix(): digest(b)
            for p, b in files.items()
            if p != CATALOG
        },
    }
    asset("manifest.json", pack(manifest))
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--campaign",
        required=True,
        type=Path,
        help="Local directory containing publication/ and hardware/",
    )
    parser.add_argument(
        "--write",
        action="store_true",
        help="Write only the derived static catalog and data files",
    )
    args = parser.parse_args()
    files = generate(args.campaign)
    for rel, content in files.items():
        path = REPO / rel
        require(path.resolve() == path, f"Linked destination {rel}")
        if args.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        require(path.read_bytes() == content, f"Unexpected bytes in {rel}")
    require(
        {p.relative_to(REPO) for p in (REPO / PUBLIC).rglob("*") if p.is_file()}
        == files.keys() - {CATALOG},
        "Unexpected static files",
    )
    print(
        f"Verified {len(files)} files, 22 programs, 44 complete histograms and 12 contrasts"
    )


if __name__ == "__main__":
    main()

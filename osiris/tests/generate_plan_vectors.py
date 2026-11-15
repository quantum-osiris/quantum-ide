#!/usr/bin/env python3
"""Regenerate osiris/contracts/fixtures/plan_vectors_v1.json from osiris/planner.py.

The vectors pin what the TypeScript planner (lib/osiris/plan.ts) must reproduce exactly:
compute_artifact_hash() for intent text, crsm_projector() for plan steps, the result of
Executor.enforce_gates() for each projection, and Python's round() for the values the projector
rounds. Both test suites read the same file:

    python3 -B -m unittest discover -s osiris/tests
    node --test "tests/**/*.test.mjs"

Run from the repository root:  python3 -B osiris/tests/generate_plan_vectors.py
"""
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _planner_loader import FIXTURES, load_planner  # noqa: E402

VECTORS_FILE = FIXTURES / "plan_vectors_v1.json"

HASH_TEXTS = [
    "Create a landing page",
    'fix the bug in "auth.ts" at C:\\src\\auth.ts',
    "line one\nline two\ttabbed\r\n",
    "control \u0001 and DEL \u007f",
    "\u00dcn\u00efc\u00f6d\u00e9 \u2014 \u91cf\u5b50 \uacc4\uc0b0",
    "astral \U0001f9ec emoji",
    "separators \u2028 and \u2029",
    "  leading and trailing  ",
    "",
]

PLANNER_EXAMPLE_DIFF = "--- a\n+++ b\n@@ -1 +1 @@\n-OLD\n+NEW\n"

PROJECTION_CASES = [
    ("verify_only", [{"type": "verify"}], None),
    ("create_and_verify", [{"type": "create_file"}, {"type": "verify"}], None),
    ("edit_with_diff", [{"type": "edit_file", "diff": PLANNER_EXAMPLE_DIFF}], None),
    ("npm_command", [{"type": "run_command", "command": "npm test"}, {"type": "verify"}], None),
    ("other_command", [{"type": "run_command", "command": "pytest -q"}], None),
    ("delete_only", [{"type": "delete_file"}], None),
    ("null_diff", [{"type": "edit_file", "diff": None}], None),
    # 1/32 = 0.03125 exactly: round(x, 4) is a tie and Python rounds it to even (0.0312).
    ("tie_rounds_to_even", [{"type": "edit_file", "diff": "\n"}], {"avg_diff_lines": 32}),
    ("small_workspace", [{"type": "apply_patch", "diff": "a\nb\n"}, {"type": "delete_file"}], {"total_files": 37}),
    # Every axis at its maximum: the largest values the projector can produce.
    (
        "all_axes_at_maximum",
        [
            {"type": "edit_file", "diff": "\n" * 100},
            {"type": "create_file"},
            {"type": "delete_file"},
            {"type": "run_command", "command": "npm run build"},
        ],
        {"total_files": 2, "avg_diff_lines": 50},
    ),
]

# round(x, ndigits) as the projector uses it (4 digits for axes, 6 for invariants), on exact
# binary ties, on decimal literals that are stored just above or below a tie, and on a fixed
# pseudo-random sample.
ROUND_LITERALS = [
    0.03125, 0.09375, 0.15625, 0.21875, 0.5, 0.25, 0.75, 0.125, 0.375, 0.0625,
    0.00005, 0.00015, 0.00025, 0.12345, 0.12355, 0.99995, 0.99985,
    0.0000005, 0.0000015, 0.0000025, 0.9999995, 0.99999951, 0.1234565, 0.1234575,
    2.675, 1.005, 0.1 + 0.2, 1e-7, 4e-05, 8e-06, 0.004, 0.2162162162162162,
    -0.03125, -0.09375, -0.00102, -0.0003335, -1e-7, -0.015, 0.0, 1.0,
]


def round_cases():
    rng = random.Random(20261115)
    values = list(ROUND_LITERALS)
    values += [k / 2 ** 12 for k in range(1, 64, 2)]  # short binary fractions: many exact ties
    values += [rng.random() for _ in range(120)]
    values += [-rng.random() * 0.02 for _ in range(40)]
    return [{"x": x, "ndigits": n, "result": round(x, n)} for x in values for n in (4, 6)]


def build_vectors(planner) -> dict:
    executor = planner.Executor(dry_run=True)
    projections = []
    for name, steps, snapshot in PROJECTION_CASES:
        plan = {"meta": {"plan_id": f"vector-{name}"}, "steps": steps}
        projection = planner.crsm_projector(plan, snapshot)
        projections.append(
            {
                "name": name,
                "steps": steps,
                "workspace_snapshot": snapshot,
                "projection": projection,
                "gates_pass": executor.enforce_gates(plan, projection),
            }
        )
    return {
        "generated_by": "osiris/tests/generate_plan_vectors.py",
        "reference": "osiris/planner.py: compute_artifact_hash, crsm_projector, Executor.enforce_gates; Python round()",
        "hash_vectors": [{"text": t, "sha256": planner.compute_artifact_hash(t)} for t in HASH_TEXTS],
        "projection_vectors": projections,
        "round_vectors": round_cases(),
    }


def render(vectors: dict) -> str:
    return json.dumps(vectors, indent=2, ensure_ascii=True) + "\n"


def main() -> None:
    vectors = build_vectors(load_planner())
    FIXTURES.mkdir(parents=True, exist_ok=True)
    VECTORS_FILE.write_text(render(vectors), encoding="utf-8")
    print(
        f"wrote {VECTORS_FILE.name}: {len(vectors['hash_vectors'])} hash, "
        f"{len(vectors['projection_vectors'])} projection and {len(vectors['round_vectors'])} rounding vectors"
    )


if __name__ == "__main__":
    main()

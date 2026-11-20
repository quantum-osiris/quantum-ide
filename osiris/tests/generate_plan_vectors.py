#!/usr/bin/env python3
"""Regenerate osiris/contracts/fixtures/plan_vectors_v1.json from osiris/planner.py.

The vectors pin what the TypeScript planner (lib/osiris/plan.ts) must reproduce exactly:
compute_artifact_hash() for intent text, evaluate_plan_gates() for plan steps, and the result
of Executor.enforce_gates() for each step list. Both test suites read the same file:

    python3 -B -m unittest discover -s osiris/tests
    node --test "tests/**/*.test.mjs"

Run from the repository root:  python3 -B osiris/tests/generate_plan_vectors.py
"""
import json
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

GATE_CASES = [
    ("verify_only", [{"id": "S1", "type": "verify"}]),
    ("create_and_verify", [{"id": "S1", "type": "create_file"}, {"id": "S2", "type": "verify"}]),
    (
        "edit_with_diff",
        [{"id": "S1", "type": "edit_file", "path": "src/app.ts", "diff": PLANNER_EXAMPLE_DIFF}],
    ),
    (
        "pytest_verify_command",
        [{"id": "S1", "type": "run_command", "argv": ["pytest", "-q", "tests/test_app.py"], "cwd": "."}],
    ),
    (
        "mutate_command",
        [{"id": "S1", "type": "run_command", "argv": ["python3", "scripts/format.py"], "cwd": "."}],
    ),
    (
        "exactly_ten_files_passes",
        [{"id": f"S{i}", "type": "edit_file", "path": f"src/f{i}.ts", "lines_changed": 50} for i in range(1, 11)],
    ),
    (
        "eleven_files_fails",
        [{"id": f"S{i}", "type": "edit_file", "path": f"src/f{i}.ts", "lines_changed": 1} for i in range(1, 12)],
    ),
    (
        "five_hundred_one_lines_fails",
        [{"id": "S1", "type": "edit_file", "path": "src/large.ts", "lines_changed": 501}],
    ),
    (
        "protected_exec_policy_fails",
        [{"id": "S1", "type": "edit_file", "path": "osiris_cli/policy/exec_policy.json", "lines_changed": 2}],
    ),
    (
        "protected_allowed_signers_fails",
        [{"id": "S1", "type": "edit_file", "path": "governance/allowed_signers", "lines_changed": 1}],
    ),
    (
        "parent_traversal_protected_fails",
        [{"id": "S1", "type": "edit_file", "path": "../escape.txt", "lines_changed": 1}],
    ),
    (
        "network_curl_tier_fails",
        [{"id": "S1", "type": "run_command", "argv": ["curl", "https://example.com"], "cwd": "."}],
    ),
    (
        "privileged_sudo_tier_fails",
        [{"id": "S1", "type": "run_command", "argv": ["sudo", "id"], "cwd": "."}],
    ),
]


def build_vectors(planner) -> dict:
    executor = planner.Executor(dry_run=True)
    gate_vectors = []
    for name, steps in GATE_CASES:
        plan = {"meta": {"plan_id": f"vector-{name}"}, "steps": steps}
        gates = planner.evaluate_plan_gates(steps)
        gate_vectors.append(
            {
                "name": name,
                "steps": steps,
                "gates": gates,
                "gates_pass": executor.enforce_gates(plan),
            }
        )
    return {
        "generated_by": "osiris/tests/generate_plan_vectors.py",
        "reference": "osiris/planner.py: compute_artifact_hash, evaluate_plan_gates, Executor.enforce_gates",
        "hash_vectors": [{"text": t, "sha256": planner.compute_artifact_hash(t)} for t in HASH_TEXTS],
        "gate_vectors": gate_vectors,
    }


def render(vectors: dict) -> str:
    return json.dumps(vectors, indent=2, ensure_ascii=True) + "\n"


def main() -> None:
    vectors = build_vectors(load_planner())
    FIXTURES.mkdir(parents=True, exist_ok=True)
    VECTORS_FILE.write_text(render(vectors), encoding="utf-8")
    print(
        f"wrote {VECTORS_FILE.name}: {len(vectors['hash_vectors'])} hash "
        f"and {len(vectors['gate_vectors'])} gate vectors"
    )


if __name__ == "__main__":
    main()

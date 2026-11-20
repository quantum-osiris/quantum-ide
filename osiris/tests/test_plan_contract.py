"""Contract tests for the Plan Artifact v1 across the two planners.

The TypeScript planner (lib/osiris/plan.ts, served at POST /api/osiris/plan) writes the plans
in osiris/contracts/fixtures/plan_from_typescript_v1.json. These tests give those plans to the
Python reference in osiris/planner.py: its schema validation, its hashing, its four measurable
change-size gates, its domain lock and its dry-run Executor. The Node suite
(tests/plan-contract.test.mjs) checks the other direction against plan_vectors_v1.json.

Run from the repository root:

    python3 -B -m unittest discover -s osiris/tests -v
"""
import contextlib
import io
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _planner_loader import (  # noqa: E402
    fixture,
    jsonschema,
    ledger_events,
    load_planner,
    locations,
    validation_modes,
)

TS_CASES = fixture("plan_from_typescript_v1.json")["cases"]
LEGACY = fixture("plan_legacy_route_shape.json")
INVALID_CASES = fixture("plan_invalid_cases_v1.json")["cases"]


class PlanContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.planner = load_planner()

    # --- plans written by the TypeScript planner -------------------------------------------------

    def test_typescript_plans_are_valid(self):
        self.assertGreaterEqual(len(TS_CASES), 6)
        for case in TS_CASES:
            for label, validate in validation_modes(self.planner):
                with self.subTest(intent=case["input"]["intent"], mode=label):
                    self.assertEqual(validate(case["plan"]), [])

    def test_typescript_plans_are_unconfirmed_proposals(self):
        for case in TS_CASES:
            plan = case["plan"]
            with self.subTest(intent=case["input"]["intent"]):
                self.assertIs(plan["authority"]["confirmed"], False)
                self.assertIs(plan["constraints"]["write_allowed"], False)
                self.assertIs(plan["constraints"]["network_allowed"], False)
                self.assertEqual(plan["constraints"]["quantum_domain"], "read-only")

    def test_typescript_identifiers_are_the_reference_hash_of_the_intent(self):
        for case in TS_CASES:
            plan = case["plan"]
            digest = self.planner.compute_artifact_hash(case["input"]["intent"])
            with self.subTest(intent=case["input"]["intent"]):
                self.assertEqual(plan["meta"]["planner_hash"], digest)
                self.assertEqual(plan["meta"]["intent_id"], f"intent-{digest[:8]}")

    def test_typescript_gates_match_reference_gates(self):
        for case in TS_CASES:
            plan = case["plan"]
            with self.subTest(intent=case["input"]["intent"]):
                self.assertEqual(plan["gates"], self.planner.evaluate_plan_gates(plan["steps"]))

    def test_executor_accepts_a_plan_for_its_domain_and_rejects_another(self):
        default = self.planner.Executor(dry_run=True, active_domain="dnalang.io")
        for case in TS_CASES:
            plan = case["plan"]
            domain = plan["authority"]["domain"]
            with self.subTest(intent=case["input"]["intent"]):
                self.assertEqual(self.planner.Executor(dry_run=True, active_domain=domain).validate_plan(plan), [])
                expected = [] if domain == "dnalang.io" else [f"authority domain mismatch: plan {domain} != active dnalang.io"]
                self.assertEqual(default.validate_plan(plan), expected)
        self.assertIn("example.org", {c["plan"]["authority"]["domain"] for c in TS_CASES})

    def test_typescript_plan_goes_through_the_dry_run_executor(self):
        for case in TS_CASES:
            plan = case["plan"]
            if plan["authority"]["domain"] != "dnalang.io":
                continue
            planner = load_planner()  # its own empty state directory
            with self.subTest(intent=case["input"]["intent"]), contextlib.redirect_stdout(io.StringIO()) as out:
                with mock.patch.dict(os.environ):
                    os.environ.pop("OSIRIS_ACTIVE_DOMAIN", None)
                    planner.Executor(dry_run=True).execute_plan(plan)
                events = ledger_events(planner)
                self.assertEqual(
                    [e["event"] for e in events],
                    ["plan_emitted"] + ["step_dryrun"] * len(plan["steps"]),
                )
                self.assertEqual([e["step_id"] for e in events[1:]], [s["id"] for s in plan["steps"]])
                self.assertNotIn("[EXECUTE]", out.getvalue())
                saved = list(planner.get_plans_dir().glob("*.json"))
                self.assertEqual(len(saved), 1)
                self.assertEqual(json.loads(saved[0].read_text(encoding="utf-8"))["meta"], plan["meta"])

    # --- what must be rejected -------------------------------------------------------------------

    def test_legacy_route_shape_is_rejected(self):
        for label, validate in validation_modes(self.planner):
            with self.subTest(mode=label):
                errors = validate(LEGACY["plan"])
                self.assertEqual(
                    locations(errors),
                    ["", "authority", "meta", "meta", "meta.planner_hash", "steps.0", "steps.1"],
                )
                text = "\n".join(errors)
                for name in ("'plan_id'", "'intent_id'", "'confirmed'", "'id'"):
                    self.assertIn(f"{name} is a required property", text)

    def test_legacy_route_shape_does_not_reach_a_step(self):
        planner = load_planner()
        with contextlib.redirect_stdout(io.StringIO()):
            planner.Executor(dry_run=True, active_domain="v0.dev").execute_plan(LEGACY["plan"])
        self.assertEqual([e["event"] for e in ledger_events(planner)], ["plan_validation_failed"])
        self.assertFalse(planner.get_plans_dir().exists())

    def test_every_broken_plan_is_rejected(self):
        self.assertGreaterEqual(len(INVALID_CASES), 30)
        for case in INVALID_CASES:
            for label, validate in validation_modes(self.planner):
                with self.subTest(case=case["name"], mode=label):
                    self.assertGreaterEqual(len(validate(case["plan"])), 1)

    @unittest.skipIf(jsonschema is None, "jsonschema is not installed")
    def test_both_validators_report_the_same_places(self):
        (_, stdlib), (_, with_jsonschema) = validation_modes(self.planner)
        plans = [c["plan"] for c in TS_CASES] + [c["plan"] for c in INVALID_CASES] + [LEGACY["plan"]]
        for index, plan in enumerate(plans):
            with self.subTest(plan=index):
                self.assertEqual(locations(stdlib(plan)), locations(with_jsonschema(plan)))


if __name__ == "__main__":
    unittest.main()

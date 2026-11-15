"""Tests for the Python reference in osiris/planner.py: schema validation and the two gates.

Run from the repository root:

    python3 -B -m unittest discover -s osiris/tests -v

Every schema check runs through validate_plan_schema() twice: with jsonschema hidden (the
standard-library validator) and, when jsonschema is installed, with jsonschema.
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_plan_vectors  # noqa: E402
from _planner_loader import (  # noqa: E402
    SCHEMA_PATH,
    fixture,
    jsonschema,
    ledger_events,
    load_planner,
    locations,
    validation_modes,
)

SCHEMA = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
VECTORS = fixture("plan_vectors_v1.json")


class PlannerValidationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.planner = load_planner()

    def reference_plan(self):
        return self.planner.Planner("Create a landing page").generate_plan()

    @unittest.skipIf(jsonschema is None, "jsonschema is not installed")
    def test_schema_is_a_valid_draft7_schema(self):
        jsonschema.Draft7Validator.check_schema(SCHEMA)

    def test_reference_planner_emits_a_valid_unconfirmed_plan(self):
        plan = self.reference_plan()
        for label, validate in validation_modes(self.planner):
            with self.subTest(mode=label):
                self.assertEqual(validate(plan), [])
        self.assertIs(plan["authority"]["confirmed"], False)
        self.assertIs(plan["constraints"]["write_allowed"], False)
        self.assertEqual(plan["meta"]["planner_hash"], VECTORS["hash_vectors"][0]["sha256"])

    def test_vectors_file_is_current(self):
        current = generate_plan_vectors.render(generate_plan_vectors.build_vectors(self.planner))
        self.assertEqual(
            current,
            generate_plan_vectors.VECTORS_FILE.read_text(encoding="utf-8"),
            "run: python3 -B osiris/tests/generate_plan_vectors.py",
        )

    # --- a plan that breaks the schema is rejected whether or not jsonschema is installed -------

    def test_missing_required_fields_are_rejected(self):
        removals = [("meta", "intent_id"), ("meta", "plan_id"), ("authority", "confirmed"), ("authority", "domain")]
        for section, key in removals:
            plan = self.reference_plan()
            del plan[section][key]
            for label, validate in validation_modes(self.planner):
                with self.subTest(missing=f"{section}.{key}", mode=label):
                    self.assertEqual(validate(plan), [f"'{key}' is a required property ({section})"])
        plan = self.reference_plan()
        del plan["steps"][0]["id"]
        for label, validate in validation_modes(self.planner):
            with self.subTest(missing="steps.0.id", mode=label):
                self.assertEqual(validate(plan), ["'id' is a required property (steps.0)"])

    def test_wrong_values_are_rejected(self):
        changes = [
            ("plan_version", lambda p: p.update(plan_version="2.0"), "plan_version"),
            ("confirmed as text", lambda p: p["authority"].update(confirmed="false"), "authority.confirmed"),
            ("unknown level", lambda p: p["authority"].update(execution_level="admin"), "authority.execution_level"),
            ("unknown step type", lambda p: p["steps"][0].update(type="shell"), "steps.0.type"),
            ("confidence above one", lambda p: p["meta"].update(confidence=1.5), "meta.confidence"),
            ("no steps", lambda p: p.update(steps=[]), "steps"),
            ("steps not a list", lambda p: p.update(steps={}), "steps"),
        ]
        for name, change, where in changes:
            plan = self.reference_plan()
            change(plan)
            for label, validate in validation_modes(self.planner):
                with self.subTest(change=name, mode=label):
                    self.assertEqual(locations(validate(plan)), [where])

    def test_a_schema_that_cannot_be_read_is_an_error_not_a_pass(self):
        plan = self.reference_plan()
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.json"
            broken = Path(tmp) / "broken.json"
            broken.write_text("{ not json", encoding="utf-8")
            not_an_object = Path(tmp) / "list.json"
            not_an_object.write_text("[]", encoding="utf-8")
            for path in (missing, broken, not_an_object):
                with mock.patch.object(self.planner, "SCHEMA_PATH", path):
                    for label, validate in validation_modes(self.planner):
                        with self.subTest(schema=path.name, mode=label):
                            self.assertEqual(validate(plan), [f"plan schema unavailable: {path}"])
                    with self.subTest(schema=path.name, check="executor"):
                        self.assertEqual(len(self.planner.Executor(dry_run=True).validate_plan(plan)), 1)

    def test_stdlib_validator_reports_keywords_it_does_not_implement(self):
        check = self.planner._validate_subset
        self.assertEqual(check("abc", {"type": "string", "pattern": "^a"}), ["unsupported schema keyword 'pattern' ()"])
        self.assertEqual(check({}, {"additionalProperties": False}), ["unsupported schema keyword 'additionalProperties' ()"])
        self.assertEqual(check(1, {"type": ["string", "number"]}), ["unsupported schema keyword 'type' with a list of types ()"])

    def test_stdlib_validator_distinguishes_the_json_types(self):
        def ok(value, type_name):
            return self.planner._validate_subset(value, {"type": type_name}) == []

        self.assertTrue(ok("a", "string") and not ok(1, "string") and not ok(None, "string"))
        self.assertTrue(ok(1.5, "number") and ok(2, "number") and not ok("1.5", "number") and not ok(True, "number"))
        self.assertTrue(ok(True, "boolean") and not ok("true", "boolean") and not ok(0, "boolean") and not ok(1, "boolean"))
        self.assertTrue(ok({}, "object") and not ok([], "object") and not ok(None, "object"))
        self.assertTrue(ok([], "array") and not ok({}, "array") and not ok("ab", "array"))
        self.assertTrue(ok(2, "integer") and ok(2.0, "integer") and not ok(2.5, "integer") and not ok(True, "integer"))
        # const and enum compare JSON values: true is not 1.
        self.assertEqual(len(self.planner._validate_subset(True, {"const": 1})), 1)
        self.assertEqual(len(self.planner._validate_subset(1, {"enum": [True, "1"]})), 1)
        self.assertEqual(self.planner._validate_subset("1.0", {"const": "1.0"}), [])

    # --- the gates -------------------------------------------------------------------------------

    def test_gates_reject_at_the_limits(self):
        planner = load_planner()  # its own empty ledger
        executor = planner.Executor(dry_run=True)
        plan = {"meta": {"plan_id": "gate-test"}}

        def gate(gamma, lambda_delta):
            return executor.enforce_gates(plan, {"invariants": {"gamma_estimate": gamma, "lambda_delta": lambda_delta}})

        self.assertTrue(gate(0.29, 0.0))
        self.assertFalse(gate(0.3, 0.0))
        self.assertTrue(gate(0.0, -0.05))
        self.assertFalse(gate(0.0, -0.051))
        self.assertFalse(executor.enforce_gates(plan, {}))  # no projection: gamma defaults to 1.0
        self.assertEqual([e["reason"] for e in ledger_events(planner)], ["gamma_exceeds", "lambda_drop", "gamma_exceeds"])

    def test_largest_possible_projection_is_far_inside_the_gates(self):
        # With every axis at 1.0 the projector gives gamma 0.08 (limit 0.3) and lambda_delta
        # -0.015 (limit -0.05): as the formulas stand, no plan can be stopped by these gates.
        top = next(v for v in VECTORS["projection_vectors"] if v["name"] == "all_axes_at_maximum")
        self.assertEqual(top["projection"]["axes"], {"chi_3_structural": 1.0, "chi_7_entropic": 1.0, "chi_11_sovereignty": 1.0})
        self.assertEqual(top["projection"]["invariants"], {"lambda_delta": -0.015, "phi_delta": 0.002, "gamma_estimate": 0.08})
        self.assertTrue(top["gates_pass"])


if __name__ == "__main__":
    unittest.main()

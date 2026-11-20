"""Tests for the Python reference in osiris/planner.py: schema validation and measurable gates.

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
        self.assertIs(plan["gates"]["passed"], True)
        self.assertEqual(len(plan["gates"]["checks"]), 4)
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

    def test_stdlib_validator_enforces_supported_and_reports_unsupported_keywords(self):
        check = self.planner._validate_subset
        # Newly supported Draft-07 keywords from unified plan_v1.json
        self.assertEqual(check("abc", {"type": "string", "pattern": "^a"}), [])
        self.assertEqual(len(check("xyz", {"type": "string", "pattern": "^a"})), 1)
        self.assertEqual(check({"a": 1}, {"type": "object", "properties": {"a": {"type": "integer"}}, "additionalProperties": False}), [])
        self.assertEqual(len(check({"a": 1, "b": 2}, {"type": "object", "properties": {"a": {"type": "integer"}}, "additionalProperties": False})), 1)
        self.assertEqual(check(1, {"type": ["string", "integer"]}), [])
        self.assertEqual(check("MUTATE", {"type": ["string", "integer"]}), [])
        self.assertEqual(len(check(True, {"type": ["string", "integer"]})), 1)
        self.assertEqual(len(check({"command": "ls"}, {"not": {"required": ["command"]}})), 1)
        # Truly unsupported keywords fail closed
        self.assertEqual(check("abc", {"oneOf": [{"type": "string"}]}), ["unsupported schema keyword 'oneOf' ()"])
        self.assertEqual(check("abc", {"anyOf": [{"type": "string"}]}), ["unsupported schema keyword 'anyOf' ()"])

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

    # --- the four measurable gates ---------------------------------------------------------------

    def test_gates_reject_at_the_limits(self):
        planner = load_planner()  # its own empty ledger
        executor = planner.Executor(dry_run=True)

        # At cap (10 files, 500 lines) passes
        at_cap = [{"id": f"S{i}", "type": "edit_file", "path": f"src/f{i}.ts", "lines_changed": 50} for i in range(1, 11)]
        self.assertTrue(executor.enforce_gates({"meta": {"plan_id": "cap-ok"}, "steps": at_cap}))

        # Above cap (11 files) fails
        over_files = [{"id": f"S{i}", "type": "edit_file", "path": f"src/f{i}.ts", "lines_changed": 1} for i in range(1, 12)]
        self.assertFalse(executor.enforce_gates({"meta": {"plan_id": "cap-files"}, "steps": over_files}))

        # Above cap (501 lines) fails
        over_lines = [{"id": "S1", "type": "edit_file", "path": "src/big.ts", "lines_changed": 501}]
        self.assertFalse(executor.enforce_gates({"meta": {"plan_id": "cap-lines"}, "steps": over_lines}))

        # Protected governance path fails
        prot = [{"id": "S1", "type": "edit_file", "path": "osiris_cli/policy/exec_policy.json", "lines_changed": 1}]
        self.assertFalse(executor.enforce_gates({"meta": {"plan_id": "cap-prot"}, "steps": prot}))

        # Tier above MUTATE fails
        net = [{"id": "S1", "type": "run_command", "argv": ["curl", "https://example.com"], "cwd": "."}]
        self.assertFalse(executor.enforce_gates({"meta": {"plan_id": "cap-tier"}, "steps": net}))

        self.assertEqual(
            [e["reason"] for e in ledger_events(planner)],
            ["max_files_touched", "max_lines_changed", "protected_paths_matched", "highest_tier_allowed"],
        )


if __name__ == "__main__":
    unittest.main()

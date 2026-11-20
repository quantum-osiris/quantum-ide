"""Regression tests proving every measurable plan gate can fire and import is side-effect free.

Covers G-10, G-11, G-12, REQ-PLAN-1..3, and REQ-SEC-6.
"""
import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _planner_loader import PLANNER_PATH, ledger_events, load_planner, validation_modes  # noqa: E402


class PlanGatesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.planner = load_planner()

    def _gate_by_name(self, report, name):
        return next(c for c in report["checks"] if c["name"] == name)

    def test_every_plan_gate_can_fire(self):
        evaluate = self.planner.evaluate_plan_gates

        # 1. A plan touching 11 files fails max_files_touched (default cap 10).
        eleven_files = [
            {"id": f"S{i}", "type": "edit_file", "path": f"src/file_{i}.ts", "lines_changed": 1}
            for i in range(1, 12)
        ]
        rep_files = evaluate(eleven_files)
        self.assertFalse(rep_files["passed"])
        files_check = self._gate_by_name(rep_files, "max_files_touched")
        self.assertFalse(files_check["passed"])
        self.assertEqual(files_check["measured"], 11)
        self.assertEqual(files_check["threshold"], 10)

        # 2. A plan modifying 501 lines fails max_lines_changed (default cap 500).
        big_edit = [{"id": "S1", "type": "edit_file", "path": "src/app.ts", "lines_changed": 501}]
        rep_lines = evaluate(big_edit)
        self.assertFalse(rep_lines["passed"])
        lines_check = self._gate_by_name(rep_lines, "max_lines_changed")
        self.assertFalse(lines_check["passed"])
        self.assertEqual(lines_check["measured"], 501)
        self.assertEqual(lines_check["threshold"], 500)

        # 3. A plan targeting protected governance paths fails protected_paths_matched.
        for protected in (
            "osiris_cli/policy/exec_policy.json",
            "governance/allowed_signers",
            "./.osiris_compliance/policy.json",
            "contracts/plan_v1.json",
            "../outside.txt",
        ):
            rep_prot = evaluate([{"id": "S1", "type": "edit_file", "path": protected, "lines_changed": 1}])
            self.assertFalse(rep_prot["passed"], protected)
            prot_check = self._gate_by_name(rep_prot, "protected_paths_matched")
            self.assertFalse(prot_check["passed"], protected)
            self.assertEqual(prot_check["measured"], 1, protected)
            self.assertEqual(prot_check["threshold"], 0, protected)

        # 4. A plan invoking ["curl", "https://example.com"] under default MUTATE fails highest_tier_allowed.
        net_step = [{"id": "S1", "type": "run_command", "argv": ["curl", "https://example.com"], "cwd": "."}]
        rep_tier = evaluate(net_step)
        self.assertFalse(rep_tier["passed"])
        tier_check = self._gate_by_name(rep_tier, "highest_tier_allowed")
        self.assertFalse(tier_check["passed"])
        self.assertEqual(tier_check["measured"], "NETWORK")
        self.assertEqual(tier_check["threshold"], "MUTATE")

        # 5. Importing osiris/planner.py in a fresh temporary HOME creates zero directories on disk.
        with tempfile.TemporaryDirectory(prefix="osiris-import-clean-") as empty_home:
            prev_home = os.environ.get("HOME")
            prev_state = os.environ.get("OSIRIS_PLANNER_STATE_DIR")
            os.environ["HOME"] = empty_home
            os.environ.pop("OSIRIS_PLANNER_STATE_DIR", None)
            try:
                mod_name = "osiris_planner_clean_import"
                spec = importlib.util.spec_from_file_location(mod_name, PLANNER_PATH)
                mod = importlib.util.module_from_spec(spec)
                sys.modules[mod_name] = mod
                try:
                    spec.loader.exec_module(mod)
                finally:
                    sys.modules.pop(mod_name, None)
            finally:
                if prev_home is None:
                    os.environ.pop("HOME", None)
                else:
                    os.environ["HOME"] = prev_home
                if prev_state is not None:
                    os.environ["OSIRIS_PLANNER_STATE_DIR"] = prev_state
            self.assertEqual(list(Path(empty_home).iterdir()), [])

    def test_executor_enforce_gates_logs_each_failure(self):
        planner = load_planner()
        executor = planner.Executor(dry_run=True)
        bad_cases = [
            ("max_files_touched", [{"id": f"S{i}", "type": "edit_file", "path": f"a/f{i}.ts"} for i in range(11)]),
            ("max_lines_changed", [{"id": "S1", "type": "edit_file", "path": "a/f.ts", "lines_changed": 501}]),
            ("protected_paths_matched", [{"id": "S1", "type": "edit_file", "path": "governance/allowed_signers"}]),
            ("highest_tier_allowed", [{"id": "S1", "type": "run_command", "argv": ["curl", "https://example.com"], "cwd": "."}]),
            ("invalid_argv", [{"id": "S1", "type": "run_command", "argv": ["echo", "hi", ";", "rm", "-rf", "/"], "cwd": "."}]),
        ]
        for expected_reason, steps in bad_cases:
            ok = executor.enforce_gates({"meta": {"plan_id": f"gate-{expected_reason}"}, "steps": steps})
            self.assertFalse(ok, expected_reason)

        reasons = [e["reason"] for e in ledger_events(planner)]
        self.assertEqual(reasons, [r for r, _ in bad_cases])

    def test_raw_command_strings_and_shell_operators_are_refused(self):
        with self.assertRaises(ValueError):
            self.planner.normalize_argv("pytest -q")
        with self.assertRaises(ValueError):
            self.planner.normalize_argv([])
        for bad_argv in (["ls", ";", "id"], ["echo", "$(whoami)"], ["echo", "`id`"], ["cat", "a", "|", "wc"]):
            with self.assertRaises(ValueError):
                self.planner.normalize_argv(bad_argv)

        # Schema also refuses raw command property on steps.
        plan = self.planner.Planner("run tests").generate_plan()
        plan["steps"] = [{"id": "S1", "type": "run_command", "command": "pytest -q"}]
        for label, validate in validation_modes(self.planner):
            with self.subTest(mode=label):
                self.assertGreaterEqual(len(validate(plan)), 1)

    def test_substrate_horizon_probe_by_architecture(self):
        with mock.patch("platform.machine", return_value="x86_64"):
            self.assertEqual(self.planner.detect_substrate_horizon_seconds(), 1800.0)
        with mock.patch("platform.machine", return_value="aarch64"):
            self.assertEqual(self.planner.detect_substrate_horizon_seconds(), 300.0)


if __name__ == "__main__":
    unittest.main()

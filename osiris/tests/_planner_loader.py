"""Load osiris/planner.py for tests without touching the real home directory.

planner.py creates ~/.sovereign_vault when it is imported and writes plans and a ledger there
when the Executor runs, so it is imported with HOME pointed at a temporary directory.
"""
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PLANNER_PATH = REPO / "osiris" / "planner.py"
SCHEMA_PATH = REPO / "osiris" / "contracts" / "plan_schema_v1.json"
FIXTURES = REPO / "osiris" / "contracts" / "fixtures"


def load_planner():
    """Return a fresh copy of the planner module whose vault is in a new temporary directory."""
    home = tempfile.mkdtemp(prefix="osiris-planner-test-")
    previous_home = os.environ.get("HOME")
    previous_flag = sys.dont_write_bytecode
    os.environ["HOME"] = home
    sys.dont_write_bytecode = True
    try:
        spec = importlib.util.spec_from_file_location("osiris_planner_under_test", PLANNER_PATH)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        sys.dont_write_bytecode = previous_flag
        if previous_home is None:
            del os.environ["HOME"]
        else:
            os.environ["HOME"] = previous_home
    assert str(module.VAULT).startswith(home), "planner must not write under the real home directory"
    return module


# --- helpers shared by the test modules ----------------------------------------------------------

import json  # noqa: E402
from unittest import mock  # noqa: E402

try:
    import jsonschema  # noqa: E402
except ImportError:  # the standard-library half of every schema test still runs
    jsonschema = None


def fixture(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def validation_modes(planner):
    """(label, validate) for each way validate_plan_schema() can apply the schema."""

    def without_jsonschema(plan):
        with mock.patch.dict(sys.modules, {"jsonschema": None}):
            return planner.validate_plan_schema(plan)

    modes = [("stdlib", without_jsonschema)]
    if jsonschema is not None:
        modes.append(("jsonschema", planner.validate_plan_schema))
    return modes


def locations(errors):
    """The part in the trailing parentheses of each error: where the violation is."""
    return sorted(e[e.rindex("(") + 1 : -1] for e in errors)


def ledger_events(planner):
    if not planner.PCRB_LEDGER.exists():
        return []
    return [json.loads(line) for line in planner.PCRB_LEDGER.read_text(encoding="utf-8").splitlines()]

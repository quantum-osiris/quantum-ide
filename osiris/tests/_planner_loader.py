"""Load osiris/planner.py for tests without touching the real home directory.

Importing osiris/planner.py must create zero directories or files on disk (REQ-PLAN-3 / G-11).
When the Executor runs, its state directory is redirected into a fresh temporary directory.
"""
import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
PLANNER_PATH = REPO / "osiris" / "planner.py"
SCHEMA_PATH = REPO / "osiris" / "contracts" / "plan_schema_v1.json"
FIXTURES = REPO / "osiris" / "contracts" / "fixtures"


def load_planner():
    """Return a fresh copy of the planner module bound to an isolated temporary state dir."""
    home = tempfile.mkdtemp(prefix="osiris-planner-home-")
    state_dir = Path(home) / "planner_state"
    previous_home = os.environ.get("HOME")
    previous_state = os.environ.get("OSIRIS_PLANNER_STATE_DIR")
    previous_flag = sys.dont_write_bytecode
    os.environ["HOME"] = home
    os.environ.pop("OSIRIS_PLANNER_STATE_DIR", None)
    sys.dont_write_bytecode = True
    try:
        mod_name = "osiris_planner_under_test"
        spec = importlib.util.spec_from_file_location(mod_name, PLANNER_PATH)
        module = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = module
        try:
            spec.loader.exec_module(module)
        finally:
            sys.modules.pop(mod_name, None)
        assert list(Path(home).iterdir()) == [], "importing osiris/planner.py must not create files or dirs"
    finally:
        sys.dont_write_bytecode = previous_flag
        if previous_home is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = previous_home
        if previous_state is None:
            os.environ.pop("OSIRIS_PLANNER_STATE_DIR", None)
        else:
            os.environ["OSIRIS_PLANNER_STATE_DIR"] = previous_state

    module.get_planner_state_dir = lambda: state_dir
    assert str(module.get_planner_state_dir()).startswith(home), "planner must not write under the real home directory"
    return module


# --- helpers shared by the test modules ----------------------------------------------------------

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
    ledger = planner.get_pcrb_ledger()
    if not ledger.exists():
        return []
    return [json.loads(line) for line in ledger.read_text(encoding="utf-8").splitlines()]

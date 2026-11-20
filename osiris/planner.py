#!/usr/bin/env python3
"""Osiris Planner -> Executor module.

Provides:
- Plan schema validation against the unified canonical contract (plan_schema_v1.json == plan_v1.json)
- Four measurable, fireable change-size plan gates (G-10, G-11, G-12, REQ-PLAN-1..3, REQ-SEC-6)
- Tokenized argv enforcement on run_command steps (shell strings and operators refused)
- Hardware-aware substrate horizon detection with zero import-time filesystem side effects
- Executor gate enforcement and dry-run execution
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import sys
import time
from typing import Any, Dict, List, Mapping, Sequence

SCHEMA_PATH = Path(__file__).resolve().parent / "contracts" / "plan_schema_v1.json"

# Repo-relative protected governance paths (REQ-SEC-6 / G-16)
PROTECTED_GOVERNANCE_PATHS: tuple[str, ...] = (
    "osiris_cli/policy/exec_policy.json",
    "governance/allowed_signers",
    "cloudbuild.yaml",
    "GEMINI.md",
    "POLICY.md",
    ".osiris_compliance",
    "contracts",
    "osiris/contracts",
)

SHELL_META_TOKENS: frozenset[str] = frozenset({";", "|", "||", "&&", ">", ">>", "<", "`"})

TIER_ORDER: Mapping[str, int] = {
    "READ": 1,
    "VERIFY": 2,
    "MUTATE": 3,
    "NETWORK": 4,
    "PRIVILEGED_ADMIN": 5,
}


@dataclass(frozen=True)
class PlanGateThresholds:
    max_files_touched: int = 10
    max_lines_changed: int = 500
    protected_paths_matched: int = 0
    highest_tier_allowed: str = "MUTATE"


def get_planner_state_dir() -> Path:
    """Resolve the planner state directory lazily without touching disk on import."""
    override = os.environ.get("OSIRIS_PLANNER_STATE_DIR")
    if override:
        return Path(override)
    return Path.home() / ".osiris" / "planner_state"


def get_plans_dir() -> Path:
    return get_planner_state_dir() / "plans"


def get_pcrb_ledger() -> Path:
    return get_planner_state_dir() / "pcrb_ledger.jsonl"


def detect_substrate_horizon_seconds() -> float:
    """Hardware-aware timeout probe without import-time filesystem side effects."""
    arch = platform.machine().lower()
    if arch in {"aarch64", "arm64"}:
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
        return 300.0
    return 1800.0


def compute_artifact_hash(obj: Any) -> str:
    s = json.dumps(obj, sort_keys=True, default=str).encode()
    return hashlib.sha256(s).hexdigest()


def append_ledger(entry: Dict[str, Any]) -> None:
    ledger = get_pcrb_ledger()
    ledger.parent.mkdir(parents=True, exist_ok=True)
    record = dict(entry)
    record["timestamp"] = time.time()
    with open(ledger, "a", encoding="utf-8") as f:
        f.write(json.dumps(record) + "\n")


def load_plan_schema() -> Dict[str, Any] | None:
    try:
        with open(SCHEMA_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


_SCHEMA_ANNOTATIONS = ("$schema", "$id", "title", "description", "format")


def _json_type(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return type(value).__name__


def _matches_json_type(value: Any, expected: str) -> bool:
    actual = _json_type(value)
    if expected == actual:
        return True
    if expected == "integer" and actual == "number":
        return math.isfinite(float(value)) and float(value).is_integer()
    return False


def _validate_subset(value: Any, schema: Dict[str, Any], path: tuple = ()) -> List[str]:
    """Apply the JSON Schema Draft-07 keywords plan_schema_v1.json uses, stdlib only.

    Supported: type (string or list of strings), required, properties, additionalProperties
    (boolean), const, enum, items, minItems, minLength, maxLength, pattern, minimum, maximum,
    not. Any other keyword is reported as an error so schema changes are never silently ignored.
    """
    errors: List[str] = []
    where = ".".join(map(str, path))
    actual = _json_type(value)
    for keyword, rule in schema.items():
        if keyword in _SCHEMA_ANNOTATIONS:
            continue
        if keyword == "type":
            if isinstance(rule, str):
                if not _matches_json_type(value, rule):
                    errors.append(f"{value!r} is not of type {rule!r} ({where})")
            elif isinstance(rule, list) and rule and all(isinstance(t, str) for t in rule):
                if not any(_matches_json_type(value, t) for t in rule):
                    errors.append(f"{value!r} is not of type {rule!r} ({where})")
            else:
                errors.append(f"unsupported schema keyword 'type' ({where})")
        elif keyword == "const":
            if value != rule or _json_type(rule) != actual:
                errors.append(f"{rule!r} was expected ({where})")
        elif keyword == "enum":
            if not any(value == option and _json_type(option) == actual for option in rule):
                errors.append(f"{value!r} is not one of {rule!r} ({where})")
        elif keyword == "required":
            if actual == "object":
                for key in rule:
                    if key not in value:
                        errors.append(f"{key!r} is a required property ({where})")
        elif keyword == "properties":
            if actual == "object":
                for key, sub in rule.items():
                    if key in value:
                        errors.extend(_validate_subset(value[key], sub, path + (key,)))
        elif keyword == "additionalProperties":
            if isinstance(rule, bool):
                if rule is False and actual == "object":
                    props = schema.get("properties") or {}
                    extras = [k for k in value if k not in props]
                    if extras:
                        listed = ", ".join(repr(k) for k in extras)
                        errors.append(f"Additional properties are not allowed ({listed}) ({where})")
            else:
                errors.append(f"unsupported schema keyword 'additionalProperties' ({where})")
        elif keyword == "items":
            if actual == "array":
                for index, item in enumerate(value):
                    errors.extend(_validate_subset(item, rule, path + (index,)))
        elif keyword == "minItems":
            if actual == "array" and len(value) < rule:
                errors.append(f"{value!r} has fewer than {rule} item(s) ({where})")
        elif keyword == "minLength":
            if actual == "string" and len(value) < rule:
                errors.append(f"{value!r} is shorter than minLength {rule} ({where})")
        elif keyword == "maxLength":
            if actual == "string" and len(value) > rule:
                errors.append(f"{value!r} exceeds maxLength {rule} ({where})")
        elif keyword == "pattern":
            if actual == "string" and re.search(rule, value) is None:
                errors.append(f"{value!r} does not match {rule!r} ({where})")
        elif keyword == "minimum":
            if actual == "number" and value < rule:
                errors.append(f"{value!r} is less than the minimum of {rule} ({where})")
        elif keyword == "maximum":
            if actual == "number" and value > rule:
                errors.append(f"{value!r} is greater than the maximum of {rule} ({where})")
        elif keyword == "not":
            if isinstance(rule, dict):
                if len(_validate_subset(value, rule, path)) == 0:
                    errors.append(f"{value!r} is not valid under 'not' ({where})")
            else:
                errors.append(f"unsupported schema keyword 'not' ({where})")
        else:
            errors.append(f"unsupported schema keyword {keyword!r} ({where})")
    return errors


def validate_plan_schema(plan: Dict[str, Any]) -> List[str]:
    """Validate plan against plan_schema_v1.json. Returns list of errors (empty if ok).

    Uses jsonschema when installed; without it the same schema is applied by _validate_subset().
    A schema that cannot be loaded, or a validator that fails to run, is an error.
    """
    schema = load_plan_schema()
    if not isinstance(schema, dict):
        return [f"plan schema unavailable: {SCHEMA_PATH}"]
    try:
        import jsonschema  # type: ignore
    except ImportError:
        return _validate_subset(plan, schema)
    try:
        validator = jsonschema.Draft7Validator(schema)
        return [f"{e.message} ({'.'.join(map(str, e.path))})" for e in validator.iter_errors(plan)]
    except Exception as exc:
        return [f"plan schema validation could not run: {exc}"]


def normalize_argv(argv_or_cmd: Sequence[str] | str) -> list[str]:
    """Refuse raw shell strings in schema inputs; validate tokenized argv."""
    if isinstance(argv_or_cmd, str):
        raise ValueError("Raw command strings are refused (REQ-PLAN-1); pass argv: list[str].")
    if not isinstance(argv_or_cmd, Sequence):
        raise ValueError("run_command step requires argv: list[str].")
    argv = [str(tok).strip() for tok in argv_or_cmd if str(tok).strip()]
    if not argv:
        raise ValueError("run_command step requires non-empty argv.")
    for tok in argv:
        if tok in SHELL_META_TOKENS or "$(" in tok or "`" in tok:
            raise ValueError(f"Shell operator or command substitution refused in argv token: {tok!r}")
    return argv


def classify_step_tier(step: Mapping[str, Any]) -> str:
    if step.get("command") is not None:
        normalize_argv(step["command"])
    kind = str(step.get("type") or step.get("kind") or step.get("action") or "read").lower()
    if kind in {"read", "read_file", "inspect", "search"}:
        return "READ"
    if kind in {"verify", "run_tests"}:
        return "VERIFY"
    if kind == "run_command":
        if "argv" not in step:
            return "MUTATE"
        argv = normalize_argv(step["argv"])
        prog = Path(argv[0]).name
        if prog in {"sudo", "su", "chmod", "chown", "dd", "mkfs"}:
            return "PRIVILEGED_ADMIN"
        if prog in {"curl", "wget", "pip", "pnpm", "npm", "gh"} or (
            prog == "git" and len(argv) >= 2 and argv[1] in {"push", "fetch", "pull", "clone"}
        ):
            return "NETWORK"
        if prog in {"pytest", "node", "python", "python3"} and any("test" in a for a in argv[1:]):
            return "VERIFY"
        return "MUTATE"
    return "MUTATE"


def _normalize_rel_path(raw_path: str) -> str:
    cleaned = raw_path.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    cleaned = cleaned.lstrip("/")
    return os.path.normpath(cleaned).replace("\\", "/")


def is_protected_governance_path(raw_path: str) -> bool:
    rel = _normalize_rel_path(raw_path)
    if rel.startswith(".."):
        return True
    for protected in PROTECTED_GOVERNANCE_PATHS:
        if rel == protected or rel.startswith(f"{protected}/"):
            return True
    return False


def evaluate_plan_gates(
    steps: Sequence[Mapping[str, Any]],
    thresholds: PlanGateThresholds = PlanGateThresholds(),
) -> dict[str, Any]:
    touched_files: set[str] = set()
    protected_hits: list[str] = []
    total_lines_changed = 0
    highest_tier = "READ"

    for step in steps:
        for key in ("path", "target_path", "file"):
            val = step.get(key)
            if isinstance(val, str) and val.strip():
                norm = _normalize_rel_path(val)
                touched_files.add(norm)
                if is_protected_governance_path(norm):
                    protected_hits.append(norm)
        for p in step.get("paths", []) or []:
            if isinstance(p, str) and p.strip():
                norm = _normalize_rel_path(p)
                touched_files.add(norm)
                if is_protected_governance_path(norm):
                    protected_hits.append(norm)

        lines_val = step.get("lines_changed")
        if lines_val is not None:
            total_lines_changed += int(lines_val)
        elif isinstance(step.get("diff"), str) and step.get("diff"):
            total_lines_changed += step["diff"].count("\n")

        step_tier = classify_step_tier(step)
        if TIER_ORDER[step_tier] > TIER_ORDER[highest_tier]:
            highest_tier = step_tier

    max_allowed_rank = TIER_ORDER[thresholds.highest_tier_allowed]
    highest_rank = TIER_ORDER[highest_tier]

    checks = [
        {
            "name": "max_files_touched",
            "measured": len(touched_files),
            "threshold": thresholds.max_files_touched,
            "passed": len(touched_files) <= thresholds.max_files_touched,
            "reason": (
                f"{len(touched_files)} file(s) within cap {thresholds.max_files_touched}"
                if len(touched_files) <= thresholds.max_files_touched
                else f"Touched {len(touched_files)} files (cap {thresholds.max_files_touched})"
            ),
        },
        {
            "name": "max_lines_changed",
            "measured": total_lines_changed,
            "threshold": thresholds.max_lines_changed,
            "passed": total_lines_changed <= thresholds.max_lines_changed,
            "reason": (
                f"{total_lines_changed} line(s) within cap {thresholds.max_lines_changed}"
                if total_lines_changed <= thresholds.max_lines_changed
                else f"Changed {total_lines_changed} lines (cap {thresholds.max_lines_changed})"
            ),
        },
        {
            "name": "protected_paths_matched",
            "measured": len(protected_hits),
            "threshold": thresholds.protected_paths_matched,
            "passed": len(protected_hits) <= thresholds.protected_paths_matched,
            "reason": (
                "No protected governance paths targeted"
                if not protected_hits
                else f"Refused protected governance target(s): {', '.join(sorted(set(protected_hits)))}"
            ),
        },
        {
            "name": "highest_tier_allowed",
            "measured": highest_tier,
            "threshold": thresholds.highest_tier_allowed,
            "passed": highest_rank <= max_allowed_rank,
            "reason": (
                f"Highest tier {highest_tier} permitted under {thresholds.highest_tier_allowed}"
                if highest_rank <= max_allowed_rank
                else f"Highest tier {highest_tier} exceeds allowed {thresholds.highest_tier_allowed}"
            ),
        },
    ]

    return {
        "passed": all(c["passed"] for c in checks),
        "checks": checks,
    }


class Planner:
    def __init__(self, nlp_text: str, domain: str = "dnalang.io"):
        self.nlp = nlp_text
        self.domain = domain

    def generate_plan(self) -> Dict[str, Any]:
        steps = [
            {
                "id": "S1",
                "type": "edit_file",
                "path": "fermi/src/components/TelemetryDashboard.tsx",
                "diff": "--- a\n+++ b\n@@ -1 +1 @@\n-OLD\n+NEW\n",
                "lines_changed": 5,
            }
        ]
        gates = evaluate_plan_gates(steps)
        return {
            "plan_version": "1.0",
            "meta": {
                "plan_id": f"plan-{int(time.time())}",
                "intent_id": f"intent-{compute_artifact_hash(self.nlp)[:8]}",
                "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "planner_hash": compute_artifact_hash(self.nlp),
                "confidence": 0.9,
            },
            "authority": {
                "domain": self.domain,
                "execution_level": "modify",
                "confirmed": False,
            },
            "constraints": {
                "write_allowed": False,
                "network_allowed": False,
                "quantum_domain": "read-only",
            },
            "steps": steps,
            "validation": {
                "preconditions": ["file_exists:fermi/src/components/TelemetryDashboard.tsx"],
                "postconditions": ["typescript_compiles"],
            },
            "gates": gates,
        }


class Executor:
    def __init__(
        self,
        dry_run: bool = True,
        active_domain: str | None = None,
        thresholds: PlanGateThresholds | None = None,
    ):
        self.dry_run = dry_run
        self.active_domain = active_domain or os.environ.get("OSIRIS_ACTIVE_DOMAIN", "dnalang.io")
        self.thresholds = thresholds or PlanGateThresholds()

    def validate_plan(self, plan: Dict[str, Any]) -> List[str]:
        errs = validate_plan_schema(plan)
        auth = plan.get("authority", {})
        if isinstance(auth, dict) and auth.get("domain") != self.active_domain:
            errs.append(f"authority domain mismatch: plan {auth.get('domain')} != active {self.active_domain}")
        return errs

    def enforce_gates(
        self,
        plan: Dict[str, Any],
        thresholds: PlanGateThresholds | None = None,
    ) -> bool:
        plan_id = plan.get("meta", {}).get("plan_id") if isinstance(plan.get("meta"), dict) else None
        try:
            report = evaluate_plan_gates(plan.get("steps", []), thresholds or self.thresholds)
        except ValueError as exc:
            append_ledger({"event": "plan_gate_rejected", "reason": "invalid_argv", "detail": str(exc), "plan_id": plan_id})
            return False

        if not report["passed"]:
            failed = [c["name"] for c in report["checks"] if not c["passed"]]
            append_ledger(
                {
                    "event": "plan_gate_rejected",
                    "reason": failed[0],
                    "failed_gates": failed,
                    "checks": report["checks"],
                    "plan_id": plan_id,
                }
            )
            return False
        return True

    def execute_plan(self, plan: Dict[str, Any]) -> None:
        plan_id = plan.get("meta", {}).get("plan_id") if isinstance(plan.get("meta"), dict) else None
        errors = self.validate_plan(plan)
        if errors:
            print("[PLAN VALIDATION FAILED]")
            for e in errors:
                print(" -", e)
            append_ledger({"event": "plan_validation_failed", "errors": errors, "plan_id": plan_id})
            return

        try:
            gate_report = evaluate_plan_gates(plan.get("steps", []), self.thresholds)
        except ValueError as exc:
            print(f"[PLAN GATE ERROR] {exc}")
            append_ledger({"event": "plan_gate_rejected", "reason": "invalid_argv", "detail": str(exc), "plan_id": plan_id})
            return

        annotated = dict(plan)
        annotated["gates"] = gate_report

        plans_dir = get_plans_dir()
        plans_dir.mkdir(parents=True, exist_ok=True)
        plan_hash = compute_artifact_hash(annotated)
        out = plans_dir / f"{plan_id}_{plan_hash[:8]}.json"
        with open(out, "w", encoding="utf-8") as f:
            json.dump(annotated, f, indent=2)

        append_ledger({"event": "plan_emitted", "plan_id": plan_id, "plan_hash": plan_hash, "path": str(out)})

        if not self.enforce_gates(annotated):
            print("[PLAN GATES] Gate failure; aborting execution.")
            return

        for step in plan.get("steps", []):
            sid = step.get("id")
            stype = step.get("type")
            if self.dry_run or not step.get("params", {}).get("live", False):
                print(f"[DRY-RUN] step {sid}: {stype}")
                append_ledger({"event": "step_dryrun", "plan_id": plan_id, "step_id": sid, "step_type": stype})
                continue
            print(f"[EXECUTE] step {sid}: {stype} -- (not implemented)")
            append_ledger({"event": "step_executed", "plan_id": plan_id, "step_id": sid, "step_type": stype})


def repl() -> None:
    print("Osiris Planner -> Executor REPL (dry-run)")
    while True:
        try:
            line = input(">> ")
        except (EOFError, KeyboardInterrupt):
            print("\nExiting.")
            break
        if not line.strip():
            continue
        if line.strip().lower() in ("exit", "quit"):
            print("Goodbye.")
            break
        planner = Planner(line)
        plan = planner.generate_plan()
        executor = Executor(dry_run=True)
        executor.execute_plan(plan)
        print("[PLAN DRY-RUN COMPLETE]\n")


if __name__ == "__main__":
    repl()

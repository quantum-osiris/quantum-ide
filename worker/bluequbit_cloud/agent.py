"""One leased action per tick. Only a marked submission may call BlueQubit.run.

The web service owns queue state, user authorization, and approval expiry.
This worker never accepts an incoming connection or reads any provider key
from configuration. The worker credential authorizes only the worker API.
"""
from __future__ import annotations

from contextlib import contextmanager, redirect_stderr, redirect_stdout
from datetime import datetime, timezone
import hashlib
import http.client
from importlib.metadata import version
import json
import logging
import math
import multiprocessing
import os
import re
import signal
import sys
import time
from urllib.parse import urlsplit

SDK_VERSION = "0.20.0b1"
QISKIT_VERSION = "2.6.3"
UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
PROVIDER_ID = re.compile(r"[0-9A-Za-z._:-]{1,160}")
ROUTE = "/api/bluequbit/worker"
GATES = {
    "x": 1, "y": 1, "z": 1, "h": 1, "s": 1, "sdg": 1, "t": 1, "tdg": 1,
    "sx": 1, "rx": 1, "ry": 1, "rz": 1, "p": 1, "cx": 2, "cz": 2, "swap": 2,
    "rzz": 2, "ccx": 3,
}
ANGLED = {"rx", "ry", "rz", "p", "rzz"}
MAX_BODY = 512 * 1024


class Invalid(Exception):
    """Validation failure with a fixed local code, never external text."""


class TransportError(Exception):
    """Do not propagate response bodies, headers, or provider errors."""


def require(condition, code="INVALID_TASK"):
    if not condition:
        raise Invalid(code)


def _pairs(items):
    result = {}
    for k, v in items:
        if k in result:
            raise TransportError()
        result[k] = v
    return result


def _unexpected(_):
    raise TransportError()


class Transport:
    """Fixed HTTPS destination. No redirects, ambient proxies or retry adapter."""

    def __init__(self, origin: str, secret: str):
        parts = urlsplit(origin)
        if (not re.fullmatch(r"https://[A-Za-z0-9.-]+/?", origin)
                or not parts.hostname or "." not in parts.hostname
                or not re.fullmatch(r"[!-~]{32,512}", secret)):
            raise ValueError("Invalid worker configuration")
        self._host = parts.hostname
        self._key = secret

    def post(self, action: str, **params):
        body = json.dumps({"action": action, **params}, allow_nan=False).encode()
        conn = http.client.HTTPSConnection(self._host, timeout=8)
        try:
            conn.request("POST", ROUTE, body=body, headers={
                "Authorization": "Bearer " + self._key,
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
            })
            response = conn.getresponse()
            if response.status != 200:
                raise TransportError()
            raw = response.read(MAX_BODY + 1)
            if len(raw) > MAX_BODY:
                raise TransportError()
            result = json.loads(raw, object_pairs_hook=_pairs, parse_constant=_unexpected)
            if type(result) is not dict or result.get("ok") is False:
                raise TransportError()
            return result
        except Exception:
            raise TransportError() from None
        finally:
            conn.close()


def _finite(value):
    return type(value) in (float, int) and math.isfinite(value)


def make_circuit(ir, qiskit):
    """Accept only a completely measured, identity-mapped static circuit."""
    require(type(ir) is dict and set(ir) == {"qubits", "measurements", "ops"})
    n, measurements, ops = ir["qubits"], ir["measurements"], ir["ops"]
    require(type(n) is int and 1 <= n <= 12)
    require(type(measurements) is list and all(type(q) is int for q in measurements)
            and measurements == list(range(n)), "UNSUPPORTED_MEASUREMENTS")
    require(type(ops) is list and 1 <= len(ops) <= 2000)
    circuit = qiskit.QuantumCircuit(n, n)
    for gate in ops:
        require(type(gate) is dict and set(gate) == {"op", "qubits", "params"})
        name, wires, params = gate["op"], gate["qubits"], gate["params"]
        require(type(name) is str and name in GATES, "UNSUPPORTED_GATE")
        require(type(wires) is list and len(wires) == GATES[name]
                and all(type(q) is int and 0 <= q < n for q in wires)
                and len(set(wires)) == len(wires))
        require(type(params) is list and len(params) == int(name in ANGLED)
                and all(_finite(v) for v in params))
        # No arbitrary method names, expressions, dynamic control, or source strings.
        getattr(circuit, name)(*params, *wires)
    for q in range(n):
        circuit.measure(q, q)
    return circuit


def _digest(qiskit, circuit):
    return hashlib.sha256(qiskit.qasm2.dumps(circuit).encode("utf-8")).hexdigest()


def _validate(task, qiskit):
    kind = task.get("op")
    require(kind in ("test", "estimate", "submit", "poll", "cancel"))
    require(set(task) <= {"jobId", "leaseId", "op", "ir", "shots", "providerJobId",
                          "submittedSha256", "tag"})
    if kind == "test":
        require(all(task.get(k) is None for k in ("ir", "shots", "providerJobId", "submittedSha256")))
        return None, None
    require(task.get("tag") == task["jobId"])
    shots = task.get("shots")
    require(type(shots) is int and 1 <= shots <= 4096)
    circuit = make_circuit(task.get("ir"), qiskit)
    digest = _digest(qiskit, circuit)
    if kind in ("poll", "cancel"):
        require(isinstance(task.get("providerJobId"), str)
                and PROVIDER_ID.fullmatch(task["providerJobId"]))
        require(task.get("submittedSha256") == digest, "CIRCUIT_CHANGED")
    else:
        require(task.get("providerJobId") is None and task.get("submittedSha256") is None)
    return circuit, digest


def _check_estimate(est, width):
    price = getattr(est, "estimated_cost", None)
    require(_finite(price) and price == 0, "ESTIMATE_NOT_ZERO")
    require(not getattr(est, "error_message", None), "ESTIMATE_REJECTED")
    require(not getattr(est, "warning_message", None), "ESTIMATE_WARNING")
    require(type(getattr(est, "num_qubits", None)) is int and est.num_qubits == width,
            "ESTIMATE_WIDTH_MISMATCH")


def _counts(job, width, shots):
    raw = job.get_counts()
    require(type(raw) is dict and 0 < len(raw) <= min(2**width, shots), "INVALID_COUNTS")
    for bits, count in raw.items():
        require(type(bits) is str and len(bits) == width and not set(bits) - {"0", "1"}
                and type(count) is int and 0 <= count <= shots, "INVALID_COUNTS")
    require(sum(raw.values()) == shots, "INCOMPLETE_COUNTS")
    return dict(raw)


def _identity(job, task, qiskit):
    require(getattr(job, "job_id", None) == task["providerJobId"]
            and getattr(job, "device", None) == "cpu"
            and type(getattr(job, "shots", None)) is int and job.shots == task["shots"]
            and type(getattr(job, "num_qubits", None)) is int
            and job.num_qubits == task["ir"]["qubits"]
            and type(getattr(job, "tags", None)) is dict
            and job.tags.get("qal") == task["tag"], "PROVIDER_IDENTITY_MISMATCH")
    # Some responses include a materialized Qiskit circuit. A competition
    # circuit identifier can never correspond to this direct-input profile.
    returned = getattr(job, "circuit", None)
    require(not isinstance(returned, str), "UNEXPECTED_STORED_CIRCUIT")
    if isinstance(returned, qiskit.QuantumCircuit):
        require(_digest(qiskit, returned) == task["submittedSha256"], "CIRCUIT_CHANGED")
    status = getattr(job, "run_status", None) or getattr(job, "status", None)
    if status is None and getattr(job, "ok", None) is True:
        # JobResult.ok is the documented completion predicate.
        return "COMPLETED"
    return getattr(status, "value", status)


def _fetch(client, task, qiskit):
    job_id = task["providerJobId"]
    job = client.get(job_id)
    status = _identity(job, task, qiskit)
    active = ("PENDING", "QUEUED", "RUNNING")
    if task["op"] == "cancel" and status in active:
        client.cancel(job_id)
        # Acknowledgement of the request alone does not establish cancellation.
        job = client.get(job_id)
        status = _identity(job, task, qiskit)
    if status in active:
        return {"outcome": "running"}
    cost = getattr(job, "cost", None)
    require(_finite(cost) and cost == 0, "COST_NOT_ZERO")
    if status == "CANCELED":
        return {"outcome": "cancelled"}
    if status in ("FAILED_VALIDATION", "TERMINATED", "NOT_ENOUGH_FUNDS"):
        return {"outcome": "failed", "error": "PROVIDER_" + status}
    require(status == "COMPLETED" and getattr(job, "ok", None) is True, "UNKNOWN_PROVIDER_STATUS")
    ms = getattr(job, "run_time_ms", None)
    require(ms is None or (_finite(ms) and ms >= 0), "INVALID_RUNTIME")
    counts = _counts(job, job.num_qubits, job.shots)
    return {"outcome": "completed", "result": {
        "providerJobId": job_id, "tag": task["tag"], "submittedSha256": task["submittedSha256"],
        "device": "cpu", "shots": job.shots, "counts": counts,
        "runtimeSeconds": None if ms is None else ms / 1000, "costUsd": 0,
    }}


def _safe_code(exc):
    # SDK exceptions may contain sensitive headers. No exception string is used.
    name = type(exc).__name__
    status = getattr(exc, "status_code", None) or getattr(getattr(exc, "response", None),
                                                        "status_code", None)
    if status in (401, 403) or name == "BQUnauthorizedAccessError":
        return "INVALID_CREDENTIAL"
    if status == 429:
        return "RATE_LIMITED"
    if isinstance(exc, TimeoutError) or "Timeout" in name:
        return "PROVIDER_TIMEOUT"
    if isinstance(exc, ConnectionError) or name in ("ConnectionError", "ConnectError") or (
            type(status) is int and 500 <= status < 600):
        return "PROVIDER_UNAVAILABLE"
    return "PROVIDER_ERROR"


@contextmanager
def _quiet():
    previous = logging.root.manager.disable
    logging.disable(sys.maxsize)
    try:
        with open(os.devnull, "w", encoding="utf-8") as sink:
            with redirect_stdout(sink), redirect_stderr(sink):
                yield
    finally:
        logging.disable(previous)


def _perform(post, task, lease, sdk, qiskit):
    reading = task.get("op") in ("poll", "cancel")
    marked = False
    try:
        circuit, digest = _validate(task, qiskit)
        credential = post("credential", **lease)
        key = credential.pop("apiKey", None)
        require(isinstance(key, str) and 8 <= len(key) <= 4096
                and all(33 <= ord(c) <= 126 for c in key), "INVALID_CREDENTIAL")
        client = sdk.init(api_token=key, execution_mode="cloud")
        op = task["op"]
        if op == "test":
            rows = client.search(created_later_than=datetime.now(timezone.utc))
            require(type(rows) is list, "INVALID_SEARCH_RESPONSE")
            return {"outcome": "verified"}
        if reading:
            require(key not in task["providerJobId"], "INVALID_JOB_ID")
            return _fetch(client, task, qiskit)
        _check_estimate(client.estimate(circuit, device="cpu"), task["ir"]["qubits"])
        require(_digest(qiskit, circuit) == digest, "CIRCUIT_CHANGED")
        if op == "estimate":
            return {"outcome": "estimated", "estimatedCostUsd": 0}
        # Commit the irreversible boundary before contacting run(). Missing
        # confirmation never authorizes a submission. An expired mark is held.
        if post("mark", **lease, submittedSha256=digest).get("ok") is not True:
            raise TransportError()
        marked = True
        created = client.run(circuit, device="cpu", shots=task["shots"],
                             asynchronous=True, tags={"qal": task["tag"]})
        job_id = getattr(created, "job_id", None)
        require(type(job_id) is str and PROVIDER_ID.fullmatch(job_id)
                and key not in job_id, "INVALID_JOB_ID")
        return {"outcome": "submitted", "providerJobId": job_id}
    except TransportError:
        # Preserve the lease. Never try to finish or replay a lost mark.
        raise
    except Invalid as exc:
        return {"outcome": "review" if reading or marked else "failed", "error": exc.args[0]}
    except Exception as exc:
        code = _safe_code(exc)
        if marked:
            return {"outcome": "review", "error": "SUBMISSION_UNCERTAIN"}
        if reading and code in ("RATE_LIMITED", "PROVIDER_TIMEOUT", "PROVIDER_UNAVAILABLE"):
            return {"outcome": "retry", "error": code}
        return {"outcome": "review" if reading else "failed", "error": code}


def process_one(post, sdk, qiskit):
    """Synchronous entrypoint for isolated transport tests."""
    return _claimed(post("claim"), post, sdk, qiskit)


def _claimed(response, post, sdk, qiskit):
    require("task" in response)
    task = response["task"]
    if task is None:
        return False
    require(type(task) is dict)
    lease = {name: task.get(name) for name in ("jobId", "leaseId")}
    require(all(type(i) is str and UUID.fullmatch(i) for i in lease.values()))
    with _quiet():
        try:
            outcome = _perform(post, task, lease, sdk, qiskit)
        except TransportError:
            return False
    # One RPC persists the ID before any attempt to poll the provider.
    if post("finish", **lease, **outcome).get("ok") is not True:
        raise TransportError()
    return True


def packages():
    if version("bluequbit") != SDK_VERSION or version("qiskit") != QISKIT_VERSION:
        raise ValueError("Worker package version mismatch")
    from qiskit import QuantumCircuit, qasm2
    import bluequbit
    from types import SimpleNamespace
    return bluequbit, SimpleNamespace(QuantumCircuit=QuantumCircuit, qasm2=qasm2)


class Deadline(BaseException):
    """Process-level provider watchdog, including libraries with retry handlers."""


def _deadline(*_):
    raise Deadline()


def _transport():
    return Transport(os.environ["QAL_BLUEQUBIT_ORIGIN"], os.environ["QAL_BLUEQUBIT_WORKER_SECRET"])


def _isolated_action(response):
    # Spawn, never fork. Discard even native SDK writes. This address space
    # processes at most one leased action and exits before the next claim.
    with open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    try:
        transport = _transport()
        del os.environ["QAL_BLUEQUBIT_WORKER_SECRET"]
        sdk, qiskit = packages()
        if not _claimed(response, transport.post, sdk, qiskit):
            raise SystemExit(1)
    except Exception:
        raise SystemExit(1) from None


def dispatch_once(post):
    response = post("claim")
    if "task" not in response:
        raise TransportError()
    if response["task"] is None:
        return False
    child = multiprocessing.get_context("spawn").Process(
        target=_isolated_action, args=(response,), daemon=True,
    )
    child.start()
    child.join(timeout=50)
    if child.is_alive():
        child.kill()
        child.join(timeout=5)
        raise TransportError()
    if child.exitcode != 0:
        raise TransportError()
    return True


def main():
    try:
        # Dedicated worker only. Disable ambient provider sources before SDK import.
        os.environ["BLUEQUBIT_API_KEY"] = ""
        os.environ["BLUEQUBIT_API_TOKEN"] = ""
        transport = _transport()
        with _quiet():
            packages()
        signal.signal(signal.SIGALRM, _deadline)
    except Exception:
        print("Worker disabled. Check deployment pins and worker configuration.", file=sys.stderr)
        return 2
    while True:
        try:
            signal.alarm(70)
            busy = dispatch_once(transport.post)
        except Deadline:
            # A supervisor restarts the worker. SQL holds uncertain submissions.
            print("Worker deadline exceeded. Lease recovery required.", file=sys.stderr)
            return 3
        except Exception:
            print("Worker unavailable. No automatic submission replay.", file=sys.stderr)
            busy = False
        finally:
            signal.alarm(0)
        if not busy:
            time.sleep(5)


if __name__ == "__main__":
    sys.exit(main())

"""SIMULATED. Offline protocol, ownership boundaries, typed circuit and worker failures.

The real-package contract check lives in worker/bluequbit_cloud/sdk_probe.py.
"""
import hashlib
import io
import json
import secrets
import unittest
import uuid
from contextlib import redirect_stdout, redirect_stderr
from datetime import datetime
from types import SimpleNamespace as Record
from unittest.mock import patch

from worker.bluequbit_cloud import agent as a


def ident():
    return str(uuid.uuid4())


def op(name, *q, params=None):
    return dict(op=name, qubits=list(q), params=[] if params is None else params)


def ir(width=3, ops=None):
    if ops is None:
        ops = [op("x", 0), op("h", 1), op("cx", 1, 2)]
    return dict(qubits=width, measurements=list(range(width)), ops=ops)


class Circuit:
    """SIMULATED Qiskit instruction recorder. Never used by production."""

    def __init__(self, width, classical):
        self.width = width
        self.classical = classical
        self.gates = []

    def __getattr__(self, name):
        return lambda *args: self.gates.append([name, *args])


def dump(circuit):
    return json.dumps([circuit.width, circuit.classical, circuit.gates])


class Driver:
    def __init__(self):
        self.token = secrets.token_hex(32)
        self.calls = []
        self.outbound = []
        self.initialized = False
        self.finished = None
        self.error = None
        self.tag = ident()
        self.task = dict(jobId=self.tag, leaseId=ident(), ir=ir(), op="estimate",
                         tag=self.tag, shots=4096)
        self.estimate_result = Record(estimated_cost=0.0, num_qubits=3,
                                      warning_message=None, error_message=None)
        self.sdk = Record(init=self.init)
        self.qiskit = Record(QuantumCircuit=Circuit, qasm2=Record(dumps=dump))
        self.readout = {"001": 2048, "111": 2048}
        self.result = Record(job_id=ident(), shots=4096, num_qubits=3, device="cpu",
                             tags={"qal": self.tag}, run_time_ms=10, cost=0.0, ok=True,
                             run_status="COMPLETED", get_counts=lambda: self.readout)
        self.tableau = []
        self.accepted = False
        self.marked = None
        self.live = False

    def post(self, action, **body):
        self.outbound.append([action, body])
        if action == 'claim':
            return {"task": self.task}
        if body["jobId"] != self.tag or body["leaseId"] != self.task["leaseId"]:
            raise AssertionError("Wrong lease")
        if action == "credential":
            return {"apiKey": self.token}
        if action == "mark":
            self.marked = body["submittedSha256"]
            return {"ok": True}
        if action == "finish":
            self.finished = body
            return {"ok": True}
        raise AssertionError("Unknown action")

    def init(self, *, api_token, execution_mode):
        if api_token != self.token or execution_mode != "cloud":
            raise AssertionError("Unexpected credential or backend")
        self.initialized = True
        return self

    def search(self, *, created_later_than):
        if not isinstance(created_later_than, datetime) or not created_later_than.tzinfo:
            raise ValueError("Expected a UTC instant")
        self.calls.append("search")
        if self.error:
            print(self.token)
            raise self.error
        return self.tableau

    def estimate(self, circuit, device):
        if not isinstance(circuit, Circuit) or device != "cpu":
            raise AssertionError("Unexpected device or circuit")
        self.calls.append("estimate")
        self.circuit = circuit
        return self.estimate_result

    def run(self, circuit, *, device, shots, asynchronous, tags):
        if (not isinstance(circuit, Circuit) or device != "cpu" or shots != 4096 or
                asynchronous is not True or tags != {"qal": self.tag} or not self.marked):
            raise AssertionError("Invalid dispatch")
        self.calls.append("run")
        if self.error:
            raise self.error
        return Record(job_id=self.result.job_id)

    def get(self, job_id):
        if job_id != self.task.get('providerJobId'):
            raise AssertionError("Unbound provider job")
        self.calls.append("get")
        if self.error:
            raise self.error
        return self.result

    def cancel(self, job_id):
        if job_id != self.task.get('providerJobId'):
            raise AssertionError("Wrong provider job")
        self.calls.append("cancel")

    def tick(self, operation):
        self.finished = None
        self.task["op"] = operation
        if operation in {"cancel", "poll"}:
            self.task.setdefault("providerJobId", self.result.job_id)
            self.task.setdefault("submittedSha256", hashlib.sha256(
                dump(a.make_circuit(ir(), self.qiskit)).encode()).hexdigest())
        a.process_one(self.post, self.sdk, self.qiskit)
        return self.finished


class SimulatedCloudWorker(unittest.TestCase):
    def test_empty_authenticated_search_requires_sdk_call(self):
        d = Driver()
        d.task = {k: v for k, v in d.task.items() if k in {'jobId', 'leaseId'}}
        self.assertEqual(d.tick("test")["outcome"], "verified")
        self.assertEqual(d.calls, ["search"])
        d.tableau = None
        self.assertEqual(d.tick("test")["outcome"], "failed")
        d.tableau = [{"history": d.token}]
        self.assertEqual(d.tick("test")["outcome"], "verified")
        self.assertNotIn(d.token, json.dumps(d.outbound))

    def test_blank_token_no_fallback(self):
        for bad in (None, "", " ", "x\n"):
            d = Driver()
            d.task = {k: v for k, v in d.task.items() if k in {"jobId", "leaseId", "tag"}}
            d.token = bad
            self.assertEqual(d.tick("test")["outcome"], "failed")
            self.assertEqual(d.finished["error"], "INVALID_CREDENTIAL")
            self.assertFalse(d.initialized)

    def test_provider_failure_classes_and_redaction(self):
        d = Driver()
        d.task = {k: v for k, v in d.task.items() if k in {"jobId", "leaseId", "tag"}}
        codes = set()
        for error in [type("BQUnauthorizedAccessError", (Exception,), {})(d.token),
                      TimeoutError(d.token), ConnectionError(d.token), RuntimeError(d.token)]:
            if type(error) is RuntimeError:
                error.status_code = 429
            d.error = error
            log = io.StringIO()
            with redirect_stderr(log), redirect_stdout(log):
                result = d.tick("test")
            self.assertEqual(result["outcome"], "failed")
            self.assertNotIn(d.token, log.getvalue() + json.dumps(d.outbound))
            codes.add(result["error"])
        self.assertEqual(len(codes), 4)
        self.assertEqual(d.calls, ["search"] * 4)
        self.assertEqual(codes, {"INVALID_CREDENTIAL", "RATE_LIMITED", "PROVIDER_TIMEOUT", "PROVIDER_UNAVAILABLE"})

    def test_terminal_measurements_and_gate_order(self):
        for circuit in [ir(2, [op("x", 0)]), ir(2, [op("h", 0), op("cx", 0, 1)]),
                        ir(3, [op("h", 0), op("cx", 0, 1), op("cx", 1, 2)]),
                        ir(), ir(3, [op("rz", 0, params=[0.51]), op("ccx", 0, 2, 1)])]:
            qc = a.make_circuit(circuit, Driver().qiskit)
            self.assertEqual(qc.width, circuit["qubits"])
            self.assertEqual(qc.classical, qc.width)
            self.assertEqual(qc.gates, [[g["op"], *g["params"], *g["qubits"]] for g in circuit["ops"]]
                             + [["measure", q, q] for q in range(qc.width)])

    def test_reject_invalid_before_vault_and_sdk(self):
        for bad in [dict(ir(), measurements=[0, 2, 1]), dict(ir(), measurements=[0, 1, True]),
                    dict(ir(), measurements=[0, 1]), ir(13, []), ir(0, []),
                    ir(2, [op("x", True)]), ir(2, [op("cx", 0, 0)]),
                    ir(2, [op("x", 3)]), ir(2, [op("reset", 0)]),
                    ir(2, [op("delay", 0)]), ir(2, [op("measure", 0)]),
                    ir(2, [op("rx", 1, params=[float('inf')])]), ir(2, [op("x", 1)] * 2001),
                    ir(2, [dict(op("x", 0), condition=True)])]:
            d = Driver()
            d.task["ir"] = bad
            self.assertEqual(d.tick("submit")["outcome"], "failed")
            self.assertEqual([k for k, _ in d.outbound], ["claim", "finish"])
            self.assertEqual(d.calls, [])

    def test_reject_unsigned_options_and_shots(self):
        for extra in [dict(shots=0), dict(shots=False), dict(shots=4097),
                      dict(device="gpu"), dict(force_run=True), dict(providerJobId=ident())]:
            d = Driver()
            d.task.update(extra)
            self.assertEqual(d.tick("submit")["outcome"], "failed")
            self.assertFalse(d.initialized)

    def test_estimate_and_single_submission_separate_fetch(self):
        d = Driver()
        self.assertEqual(d.tick("estimate")["estimatedCostUsd"], 0)
        self.assertNotIn("run", d.calls)
        submit = d.tick("submit")
        self.assertEqual(submit["providerJobId"], d.result.job_id)
        self.assertEqual(submit["outcome"], "submitted")
        self.assertEqual(d.calls, ["estimate", "estimate", "run"])
        self.assertEqual([op for op, _ in d.outbound][-4:], ["claim", "credential", "mark", "finish"])
        self.assertEqual(d.marked, hashlib.sha256(dump(d.circuit).encode()).hexdigest())
        done = d.tick("poll")
        self.assertEqual(done["outcome"], "completed")
        self.assertEqual(done["result"], dict(providerJobId=d.result.job_id, device="cpu", shots=4096,
                         counts=d.readout, runtimeSeconds=0.01, costUsd=0, tag=d.tag, submittedSha256=d.marked))
        self.assertNotIn(d.token, json.dumps(d.outbound))
        self.assertEqual(d.calls[-1], "get")
        self.assertEqual(d.calls.count("run"), 1)

    def test_mark_refused_does_not_run(self):
        d = Driver()
        post = d.post
        d.post = lambda op, **props: {"ok": False} if op == "mark" else post(op, **props)
        d.tick('submit')
        self.assertNotIn('run', d.calls)

    def test_no_unknown_cost_or_warning(self):
        for field, value in [("estimated_cost", x) for x in [None, 0.001, -0.001, False, "0"]] + [
                ("num_qubits", 13), ("error_message", "unavailable"), ("warning_message", "limits")]:
            d = Driver()
            setattr(d.estimate_result, field, value)
            self.assertEqual(d.tick("submit")["outcome"], "failed")
            self.assertEqual(d.calls, ["estimate"])

    def test_uncertain_submit_goes_to_review(self):
        d = Driver()
        d.error = TimeoutError(d.token)
        self.assertEqual(d.tick("submit")["outcome"], "review")
        self.assertEqual(d.calls, ["estimate", "run"])
        self.assertNotIn(d.token, json.dumps(d.outbound))

    def test_bad_provider_identity_status_cost_or_count(self):
        for changes in [dict(job_id=ident()), dict(device="mps.cpu"), dict(num_qubits=4), dict(tags={}),
                        dict(shots=256), dict(run_status="UNKNOWN"), dict(ok=False),
                        dict(cost=None), dict(cost=1), dict(cost=False), dict(run_time_ms=-1)]:
            d = Driver()
            d.task["providerJobId"] = d.result.job_id
            vars(d.result).update(changes)
            self.assertEqual(d.tick("poll")["outcome"], "review")
        for bad in [None, {}, {"11": 4096}, {"000": True, "111": 4095},
                    {"001": 0.5, "111": 0.5}, {"001": -1, "111": 4097},
                    {"001": 4095}, {"012": 4096}, {"001": 4097}]:
            d = Driver()
            d.readout = bad
            self.assertEqual(d.tick("poll")["outcome"], "review")

    def test_conflicting_returned_circuit_is_held(self):
        d = Driver()
        d.result.circuit = a.make_circuit(ir(3, [op("x", 2)]), d.qiskit)
        self.assertEqual(d.tick("poll")["outcome"], "review")
        d.result.circuit = "stored-competition-id"
        self.assertEqual(d.tick("cancel")["outcome"], "review")
        d.result.circuit = a.make_circuit(ir(), d.qiskit)
        self.assertEqual(d.tick("poll")["outcome"], "completed")
        self.assertNotIn("cancel", d.calls)

    def test_cancel_bound_and_confirmed(self):
        d = Driver()
        d.result.run_status, d.result.ok = "RUNNING", False
        self.assertEqual(d.tick("cancel")["outcome"], "running")
        self.assertEqual(d.calls, ["get", "cancel", "get"])
        d.result.run_status = "CANCELED"
        self.assertEqual(d.tick("poll")["outcome"], "cancelled")
        self.assertEqual(d.calls.count("cancel"), 1)
        d = Driver()
        self.assertEqual(d.tick("cancel")["outcome"], "completed")
        self.assertNotIn("cancel", d.calls)
        d = Driver()
        d.result.tags = {"qal": ident()}
        self.assertEqual(d.tick("cancel")["outcome"], "review")
        self.assertNotIn('cancel', d.calls)

    def test_transient_poll_failure_never_resubmits(self):
        d = Driver()
        d.error = TimeoutError(d.token)
        self.assertEqual(d.tick("poll")["outcome"], "retry")
        self.assertEqual(d.calls, ['get'])

    def test_missing_finish_ack_never_replays(self):
        d = Driver()
        post = d.post

        def dropped(action, **params):
            if action == "finish":
                raise a.TransportError()
            return post(action, **params)

        d.post = dropped
        with self.assertRaises(a.TransportError):
            d.tick("submit")
        self.assertEqual(d.calls, ["estimate", "run"])
        self.assertTrue(d.marked)

    def test_acknowledgement_loss_and_submit_output_validation(self):
        d = Driver()
        post = d.post

        def lost_mark(action, **params):
            if action == "mark":
                raise a.TransportError()
            return post(action, **params)

        d.post = lost_mark
        d.tick("submit")
        self.assertNotIn("run", d.calls)
        d = Driver()
        d.result.job_id = d.token
        self.assertEqual(d.tick("submit")["outcome"], "review")
        self.assertNotIn(d.token, json.dumps(d.outbound))
        d = Driver()
        d.task["submittedSha256"] = "1" * 64
        self.assertEqual(d.tick("poll")["outcome"], "review")
        self.assertFalse(d.initialized)

    def test_separate_process_for_each_nonempty_claim(self):
        driver = Driver()
        with patch.object(a.multiprocessing, "get_context") as context:
            child = context.return_value.Process.return_value
            child.is_alive.return_value = False
            child.exitcode = 0
            self.assertTrue(a.dispatch_once(driver.post))
            self.assertTrue(a.dispatch_once(driver.post))
            self.assertEqual(context.return_value.Process.call_count, 2)
            self.assertEqual([action for action, _ in driver.outbound], ["claim", "claim"])
            self.assertFalse(a.dispatch_once(lambda _: {"task": None}))
            self.assertEqual(context.return_value.Process.call_count, 2)
            child.is_alive.return_value = True
            with self.assertRaises(a.TransportError):
                a.dispatch_once(driver.post)
            child.kill.assert_called_once()

    def test_transport_only_fixed_https_and_bounded_response(self):
        for host in ["http://example.invalid", "https://user@host.test", "https://x.test/?url=a",
                     "https://x.test/path", "https://x.test/#f", "https://localhost:80"]:
            with self.assertRaises(ValueError):
                a.Transport(host, secrets.token_hex(32))
        with patch.object(a.http.client, "HTTPSConnection") as constructor:
            conn = constructor.return_value
            response = conn.getresponse.return_value
            response.status = 302
            response.read.return_value = b'{}'
            channel = a.Transport('https://example.invalid', secrets.token_hex(32))
            with self.assertRaises(a.TransportError):
                channel.post("claim")
            self.assertEqual(conn.request.call_count, 1)
            self.assertEqual(conn.request.call_args.args[:2], ("POST", "/api/bluequbit/worker"))
            response.status = 200
            response.read.return_value = b'{"ok":true,"ok":false}'
            with self.assertRaises(a.TransportError):
                channel.post("claim")
            response.read.return_value = b'{"task":null}'
            self.assertEqual(channel.post("claim"), {"task": None})


if __name__ == "__main__":
    unittest.main()

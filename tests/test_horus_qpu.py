"""Offline tests of the paid research boundary. No provider account required."""

from __future__ import annotations

import base64
import json
import unittest
import zlib
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from importlib.metadata import PackageNotFoundError, version
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

from worker import horus_qpu as h


def installed():
    try:
        return (
            version("bluequbit") == h.SDK_VERSION
            and version("qiskit") == h.QISKIT_VERSION
            and version("qiskit-qasm3-import") == "0.6.0"
        )
    except PackageNotFoundError:
        return False


def request(**kwargs):
    ids = [str(uuid4()) for _ in range(6)]
    return replace(h.Request(
        org_id=ids[0], workspace_id=ids[1], user_id=ids[2],
        credential_version=ids[3], approval_id=ids[4], job_id=ids[5],
        plan_sha256="a"*64, case_id="op_t0", backend_id="laboratory-18",
        shots=4096, trials=5, trial=1, quoted_cents=204,
        quote_expires_at=(datetime.now(UTC) + timedelta(seconds=90)).isoformat(),
    ), **kwargs)


class Ledger:
    """Single-process stand-in for the authenticated durable bridge."""

    def __init__(self):
        self.marked = {}
        self.bound_ids = {}
        self.holds = []
        self.settled = []

    def verify_lease(self, req):
        return True

    def begin_submission(self, req, digest, fresh):
        if req.job_id in self.marked:
            return False
        self.marked[req.job_id] = (req, digest, fresh)
        return True

    def bind_provider_id(self, req, job_id):
        if req.job_id not in self.marked or job_id in self.bound_ids.values():
            return False
        self.bound_ids[req.job_id] = job_id
        return True

    def bound(self, req):
        original, wire, _ = self.marked[req.job_id]
        if req != original:
            return None
        return h.Binding(self.bound_ids[req.job_id], wire)

    def hold(self, req, code):
        self.holds.append((req.job_id, code))

    def settle(self, req, observation):
        self.settled.append((req.job_id, observation, h.jcs_sha256_hex(observation)))
        return True


def provider(req):
    p = Mock(spec=h.NamedProvider)
    p.target.return_value = h.Target(
        backend_id=req.backend_id, credential_version=req.credential_version,
        capacity=19, authenticated=True, selectable=True,
        routing_available=True, price_cap_enforced=True,
    )
    p.price_cents.return_value = 204
    p.submit_named.return_value = "provider_job_1"
    return p


def job(req, wire):
    row = h._catalog()[req.case_id]
    return SimpleNamespace(
        job_id="provider_job_1", device="quantum", backend_id=req.backend_id,
        tags={"qal": req.job_id}, num_qubits=row["width"], shots=req.shots,
        run_status="COMPLETED", ok=True, cost=2.04,
        circuit={"circuit_type": "Qiskit", "circuit": base64.b64encode(wire).decode()},
        routing_depth={"logical_depth": row["depth"], "physical_depth": 70,
                       "physical_2q_gates": 50, "swap_count": 3, "dd_sequence": "NONE"},
        get_counts=lambda: {"0"*row["width"]: req.shots},
    )


class BoundaryTests(unittest.TestCase):
    def setUp(self):
        self.req = request()
        self.ledger = Ledger()
        self.p = provider(self.req)
        # Exercise policies without requiring compiled dependencies in web CI.
        for name, value in [("_materialize", object()), ("_qpy", b"test circuit")]:
            task = patch.object(h, name, return_value=value)
            task.start()
            self.addCleanup(task.stop)

    def test_inventory_matches_published_fingerprints(self):
        catalog = h._catalog()
        self.assertEqual(len(catalog), 22)
        for row in catalog.values():
            folder = h.ROOT / "public/horus-qpu" / row["study"]
            for ext, key in [("dna", "sourceSha256"), ("qasm", "qasmSha256")]:
                self.assertEqual(h._sha((folder / f"{row['id']}.{ext}").read_bytes()), row[key])

    def test_unverified_lease_prevents_all_provider_calls(self):
        ledger = h.Ledger(Mock(), Mock(), lambda req: False)
        with self.assertRaisesRegex(h.Refused, "LEASE_REFUSED"):
            h.dispatch(self.req, self.p, ledger)
        with self.assertRaisesRegex(h.Refused, "UNBOUND_JOB"):
            h.reconcile(self.req, self.p, ledger)
        ledger.rpc.assert_not_called()
        self.assertFalse(self.p.mock_calls)

    def test_retired_targets_cannot_be_dispatched(self):
        for backend in ["H2-1", "h2_1e", "Helios-1SC", "quantinuum_nexus", "H1-2"]:
            with self.subTest(backend=backend), self.assertRaisesRegex(h.Refused, "ANOM-UNKNOWN-BACKEND"):
                h.dispatch(replace(self.req, backend_id=backend), self.p, self.ledger)
        self.assertFalse(self.p.mock_calls)
        self.assertFalse(self.ledger.marked)

    def test_rpc_binding_and_storage_precede_settlement(self):
        rpc = Mock(return_value={"ok": True})
        store = Mock(side_effect=lambda req, body: h._sha(body))
        ledger = h.Ledger(rpc, store, lambda req: True)
        binding = h.dispatch(self.req, self.p, ledger)
        self.assertEqual([c.args[0] for c in rpc.call_args_list], ["mark", "bind"])
        mark = rpc.call_args_list[0].args[1]
        self.assertEqual(mark["submittedSha256"], binding.submitted_sha256)
        self.assertEqual(mark["freshCents"], 204)
        self.assertEqual(mark["jobId"], self.req.job_id)
        self.assertEqual(mark["credentialVersion"], self.req.credential_version)
        rpc.return_value = {"providerJobId": binding.provider_job_id, "submittedSha256": binding.submitted_sha256}
        self.assertEqual(ledger.bound(self.req), binding)
        rpc.return_value = {"ok": True}
        data = {"providerJobId": binding.provider_job_id, "actualCents": 204, "counts": {"00": 1}}
        self.assertTrue(ledger.settle(self.req, data))
        self.assertEqual(store.call_args.args[1], h.jcs_canonicalize(data).encode())
        action, body = rpc.call_args.args
        self.assertEqual(action, "settle")
        self.assertNotIn("counts", body)
        self.assertEqual(body["observationSha256"], h.jcs_sha256_hex(data))
        bad_store = h.Ledger(rpc, lambda req, data: "0"*64, lambda req: True)
        rpc.reset_mock()
        with self.assertRaisesRegex(h.Refused, "STORAGE_MISMATCH"):
            bad_store.settle(self.req, data)
        rpc.assert_not_called()
        rpc.return_value = {"ok": False, "held": True}
        ledger.hold(self.req, "REVIEW_REQUIRED")
        self.assertEqual(rpc.call_args.args[0], "hold")

    def test_mutated_catalog_rejected_even_with_valid_plan_header(self):
        table = json.loads((h.ROOT / "lib/horus-qpu/catalog.json").read_bytes())
        table["cases"][0]["qasmSha256"] = "b" * 64
        with (
            patch.object(h, "parse_json_strict", return_value=table),
            self.assertRaisesRegex(h.Refused, "CATALOG_CHANGED"),
        ):
            h._catalog()

    def test_bad_account_opaque_backend_old_campaign_and_low_power_refused(self):
        for change in [
            {"backend_id": "quantum"}, {"backend_id": "MPS.Cpu"},
            {"backend_id": ""}, {"backend_id": "cpu"}, {"backend_id": "GPU"},
            {"trials": 4}, {"trial": 0}, {"trial": 6}, {"trial": True},
            {"shots": 1000}, {"shots": 4096.0}, {"shots": 131073},
            {"quoted_cents": -1}, {"quoted_cents": 0}, {"quoted_cents": True},
            {"workspace_id": "not-a-workspace"}, {"case_id": "../unknown"},
            {"plan_sha256": h.PLAN}, {"quote_expires_at": "1970-01-01T00:00:00Z"},
            {"quote_expires_at": "not-a-date"}, {"quote_expires_at": "2099-01-01T00:00:00"},
        ]:
            with self.subTest(change=change), self.assertRaises(h.Refused):
                h.dispatch(replace(self.req, **change), self.p, self.ledger)
        self.assertEqual(self.ledger.marked, {})
        self.assertEqual(self.p.mock_calls, [])

    def test_target_binding_and_credential_version_must_match(self):
        info = self.p.target.return_value
        for change in [
            {"backend_id": "another-real-name"}, {"authenticated": False},
            {"credential_version": str(uuid4())}, {"capacity": 17},
            {"selectable": False}, {"routing_available": False}, {"price_cap_enforced": False},
        ]:
            self.p.target.return_value = replace(info, **change)
            with self.subTest(change=change), self.assertRaisesRegex(h.Refused, "TARGET_UNAVAILABLE"):
                h.dispatch(self.req, self.p, self.ledger)
        self.p.price_cents.assert_not_called()
        self.p.submit_named.assert_not_called()
        self.assertEqual(self.ledger.marked, {})

    def test_price_changes_and_mark_refusal_prevent_dispatch(self):
        for price in [None, True, -1, 0, 2.04, 205]:
            self.p.price_cents.return_value = price
            with self.subTest(price=price), self.assertRaisesRegex(h.Refused, "PRICE_CHANGED"):
                h.dispatch(self.req, self.p, self.ledger)
        self.p.price_cents.return_value = 204
        with (
            patch.object(self.ledger, "begin_submission", side_effect=TimeoutError("sensitive")),
            self.assertRaisesRegex(h.Refused, "^MARK_UNCONFIRMED$"),
        ):
            h.dispatch(self.req, self.p, self.ledger)
        self.p.submit_named.assert_not_called()

    def test_handler_records_intent_before_submit_and_prevents_automatic_retry(self):
        def submit(req, qpy):
            self.assertEqual(self.ledger.marked[req.job_id], (req, h._sha(qpy), 204))
            raise TimeoutError("sensitive")

        self.p.submit_named.side_effect = submit
        with self.assertRaisesRegex(h.Refused, "^SUBMISSION_UNCERTAIN$"):
            h.dispatch(self.req, self.p, self.ledger)
        self.assertEqual(self.ledger.holds, [(self.req.job_id, "SUBMISSION_UNCERTAIN")])
        with self.assertRaisesRegex(h.Refused, "MARK_REFUSED"):
            h.dispatch(self.req, self.p, self.ledger)
        self.p.submit_named.assert_called_once()

    def test_duplicate_provider_id_held(self):
        binding = h.dispatch(self.req, self.p, self.ledger)
        self.assertEqual(binding, self.ledger.bound(self.req))
        second = replace(self.req, job_id=str(uuid4()), trial=2)
        with self.assertRaisesRegex(h.Refused, "SUBMISSION_UNCERTAIN"):
            h.dispatch(second, self.p, self.ledger)
        self.assertEqual(self.ledger.holds[0][0], second.job_id)

    def test_unbound_job_cannot_get_provider_data(self):
        with self.assertRaisesRegex(h.Refused, "UNBOUND_JOB"):
            h.reconcile(self.req, self.p, self.ledger)
        h.dispatch(self.req, self.p, self.ledger)
        with self.assertRaisesRegex(h.Refused, "UNBOUND_JOB"):
            h.reconcile(replace(self.req, workspace_id=str(uuid4())), self.p, self.ledger)
        self.p.fetch.assert_not_called()

    def test_only_bound_job_can_be_polled(self):
        binding = h.dispatch(self.req, self.p, self.ledger)
        record = job(self.req, b"test circuit")
        record.run_status = "PENDING"
        self.p.fetch.return_value = record
        self.assertIsNone(h.reconcile(self.req, self.p, self.ledger))
        self.p.fetch.assert_called_once_with(binding.provider_job_id)
        self.assertEqual(self.ledger.settled, [])

    def test_uncertain_results_are_held_without_settlement(self):
        h.dispatch(self.req, self.p, self.ledger)
        mutations = [
            {"job_id": "other"}, {"device": "cpu"}, {"backend_id": "another"},
            {"shots": 1}, {"tags": {}}, {"num_qubits": 19}, {"ok": False},
            {"run_status": "NOT_ENOUGH_FUNDS"}, {"run_status": "CANCELED"},
            {"cost": None}, {"cost": 2.05}, {"cost": 0.009}, {"cost": float("nan")},
            {"routing_depth": {}}, {"routing_depth": {"logical_depth": 3}},
            {"get_counts": lambda: {"0"*18: 4095}}, {"get_counts": lambda: {"0"*18: 4096.0}},
            {"get_counts": lambda: {"0"*17: 4096}}, {"get_counts": lambda: {"x"*18: 4096}},
            {"get_counts": lambda: {"0"*18: 4097, "1"*18: -1}},
        ]
        with patch.object(h, "_verify_returned"):
            for change in mutations:
                record = job(self.req, b"test circuit")
                vars(record).update(change)
                self.p.fetch.return_value = record
                with self.subTest(change=change), self.assertRaisesRegex(h.Refused, "READBACK_REVIEW"):
                    h.reconcile(self.req, self.p, self.ledger)
        self.assertEqual(len(self.ledger.holds), len(mutations))
        self.assertFalse(self.ledger.settled)
        self.p.submit_named.assert_called_once()

    def test_no_partial_or_duplicate_quote(self):
        for cases, shots in [([], 1000), (["unknown"], 1000), (["op_t0"] * 2, 1000),
                             (["op_t0"], False), (["op_t0"], 0)]:
            with self.assertRaises(h.Refused):
                h.estimate_only(None, cases, shots)


@unittest.skipUnless(installed(), "Requires the pinned BlueQubit and Qiskit research environment")
class SerializationTests(unittest.TestCase):
    def test_all_inputs_and_wire_roundtrip(self):
        web = json.loads((h.ROOT / "lib/horus-qpu/qpy.json").read_bytes())
        web_qpy = {item["id"]: item["qpySha256"] for item in web}
        for name, row in h._catalog().items():
            with self.subTest(case=name):
                qc = h.catalog_case(name)
                raw = h._qpy(qc)
                self.assertEqual(h._sha(raw), web_qpy[name])
                body = {"circuit_type": "Qiskit", "circuit": base64.b64encode(raw).decode()}
                h._verify_returned(body, h._sha(raw), row)
                h._verify_returned(qc, h._sha(raw), row)

    def test_published_files_and_gate_fingerprints_are_pinned(self):
        row = h._catalog()["op_t0"]
        for field in ["sourceSha256", "qasmSha256", "instructionSha256"]:
            with self.subTest(field=field), self.assertRaises(h.Refused):
                h._materialize({**row, field: "f"*64})

    def test_pinned_sdk_sends_only_an_estimate_for_selected_shots(self):
        connection = SimpleNamespace(
            _main_endpoint="https://app.bluequbit.io/api/v1", _verify=True, send_request=Mock()
        )
        client = SimpleNamespace(_backend_connection=connection)
        items = [
            {"device": "quantum", "num_qubits": n, "estimated_cost": 72} for n in (18, 19)
        ]
        connection.send_request.return_value.json.return_value = {"data": items}
        ids = ["op_t0", "tor_pi_even"]
        self.assertEqual(h.estimate_only(client, ids, 1000), dict.fromkeys(ids, 72))
        connection.send_request.assert_called_once()
        call = connection.send_request.call_args.kwargs
        self.assertEqual(call["path"], "/jobs")
        payload = json.loads(zlib.decompress(call["data"]))
        self.assertIs(payload["estimate_only"], True)
        self.assertIs(payload["force_run"], False)
        self.assertEqual(payload["shots"], 1000)
        self.assertEqual(payload["device"], "quantum")
        self.assertEqual([v["circuit_type"] for v in payload["circuit"]], ["Qiskit"] * 2)

    def test_advisory_preview_permits_only_the_exact_runtime_notice(self):
        connection = SimpleNamespace(
            _main_endpoint="https://app.bluequbit.io/api/v1", _verify=True, send_request=Mock()
        )
        client = SimpleNamespace(_backend_connection=connection)
        notice = "This is just an estimate; the actual runtime may be less or more."
        price = {"device": "quantum", "num_qubits": 18, "estimated_cost": 204}
        with patch.object(h, "_materialize", return_value={"circuit_type": "Qiskit", "circuit": "AAAA"}):
            connection.send_request.return_value.json.return_value = {"data": [{**price, "warning_message": notice}]}
            self.assertEqual(h.estimate_only(client, ["op_t0"], 4096), {"op_t0": 204})
            for warning in [notice + " Extra", "Unavailable", [notice], False]:
                connection.send_request.return_value.json.return_value = {"data": [{**price, "warning_message": warning}]}
                with self.subTest(warning=warning), self.assertRaisesRegex(h.Refused, "INVALID_QUOTE"):
                    h.estimate_only(client, ["op_t0"], 4096)

    def test_malformed_prices_rejected_and_errors_redacted(self):
        connection = SimpleNamespace(
            _main_endpoint="https://app.bluequbit.io/api/v1", _verify=True, send_request=Mock()
        )
        client = SimpleNamespace(_backend_connection=connection)
        price = {"device": "quantum", "num_qubits": 18, "estimated_cost": 204}
        for bad in [[], [{**price, "estimated_cost": 1.1}], [{**price, "error_message": "x"}],
                    [{**price, "estimated_cost": None}], [{**price, "num_qubits": 19}],
                    [{**price, "device": "cpu"}], [{**price, "shots": 1000}]]:
            connection.send_request.return_value.json.return_value = {"data": bad}
            with self.subTest(response=bad), self.assertRaises(h.Refused):
                h.estimate_only(client, ["op_t0"], 4096)
        connection.send_request.side_effect = RuntimeError("sensitive")
        with self.assertRaisesRegex(h.Refused, "^ESTIMATE_UNAVAILABLE$"):
            h.estimate_only(client, ["op_t0"], 4096)
        connection._verify = False
        with self.assertRaisesRegex(h.Refused, "INVALID_ENDPOINT"):
            h.estimate_only(client, ["op_t0"], 4096)

    def test_bound_qpy_can_be_settled_with_no_attestation(self):
        req = request()
        adapter = provider(req)
        ledger = Ledger()
        binding = h.dispatch(req, adapter, ledger)
        wire = adapter.submit_named.call_args.args[1]
        self.assertEqual(h._sha(wire), binding.submitted_sha256)
        adapter.fetch.return_value = job(req, wire)
        with patch.object(h.Request, "check_expiry", side_effect=AssertionError):
            observation = h.reconcile(req, adapter, ledger)
        self.assertEqual(observation["counts"], {"0"*18: 4096})
        self.assertEqual(observation["actualCents"], 204)
        self.assertEqual(observation["submittedSha256"], h._sha(wire))
        self.assertNotIn("hardware", observation)
        self.assertNotIn("evidence_class", observation)
        self.assertEqual(ledger.settled, [(req.job_id, observation, h.jcs_sha256_hex(observation))])

    def test_unknown_serializations_drift_and_misbound_bytes_never_settle(self):
        req = request()
        adapter = provider(req)
        ledger = Ledger()
        h.dispatch(req, adapter, ledger)
        wire = adapter.submit_named.call_args.args[1]
        record = job(req, wire)
        mismatches = [
            "stored", None, {"circuit_type": "Pennylane", "circuit": "AAAA"},
            {"circuit_type": "Qiskit", "circuit": "not-base64"},
            {"circuit_type": "Qiskit", "circuit": base64.b64encode(wire + b"X").decode()},
            h.catalog_case("tor_fault_y"),
        ]
        for invalid in mismatches:
            record.circuit = invalid
            adapter.fetch.return_value = record
            with self.subTest(kind=type(invalid)), self.assertRaisesRegex(h.Refused, "READBACK_REVIEW"):
                h.reconcile(req, adapter, ledger)
        self.assertFalse(ledger.settled)


if __name__ == "__main__":
    unittest.main()

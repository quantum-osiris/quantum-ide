"""HORUS research worker. No listener, account lookup or automatic paid adapter.

Runs inside one supervised, authenticated job lease. Only estimate_only uses
BlueQubit's broker alias. A provider capable of authenticated target selection
and a durable reservation service are required for paid work. Neither can be
supplied in a browser request. Individual observations never confer attestation.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from importlib.metadata import version
from pathlib import Path
from typing import Any, Protocol

from .bluequbit_cloud.agent import (
    PROVIDER_ID,
    QISKIT_VERSION,
    SDK_VERSION,
    UUID,
    _quiet,
)
from .osiris_receipt_verifier import (
    MIN_HARDWARE_SHOTS,
    MIN_HARDWARE_TRIALS,
    is_physical_backend_id,
    is_retired_target,
    jcs_canonicalize,
    jcs_sha256_hex,
    parse_json_strict,
    validate_routing_depth,
)

Record = dict[str, Any]

ROOT = Path(__file__).resolve().parents[1]
# RFC 8785 digest of these fields in case-id order, independently calculated
# from the two published replication archives. Preserve the original raw bytes.
FIELDS = (
    "id", "study", "width", "gates", "depth", "sourceSha256", "qasmSha256",
    "irSha256", "instructionSha256",
)
INVENTORY = "2be99cd724140839729fa5c0beb97879dc92fccf036dfe94d35189dd97d075a8"
PLAN = "56d966b9299c39d9f2b8cee790f592b783480432898c694bc1ea39b84d09e2a3"
DIGEST = re.compile("[0-9a-f]{64}")
# The SDK's counts API is limited to 2^17 outcomes. Bound storage and guarantee
# that even an all-distinct result can be fetched without truncation.
MAX_SHOTS = 131_072
# Only valid on a non-binding preview. This is never dispatch authorization.
RUNTIME_NOTICE = "This is just an estimate; the actual runtime may be less or more."


class Refused(ValueError):
    """Only fixed local codes may be reported outside the supervised process."""


def _require(condition: bool, code: str) -> None:
    if not condition:
        raise Refused(code)


@contextmanager
def _boundary(code: str, on_failure: Callable[[], None] | None = None) -> Iterator[None]:
    """Redact arbitrary transport/SDK exceptions at the process boundary."""
    try:
        yield
    except Exception:  # noqa: BLE001 - adapter errors may carry credentials
        if on_failure is not None:
            with _boundary("HOLD_UNCONFIRMED"):
                on_failure()
        raise Refused(code) from None


def _sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _catalog() -> dict[str, Record]:
    payload = parse_json_strict((ROOT / "lib/horus-qpu/catalog.json").read_text("utf-8"))
    rows = sorted(payload["cases"], key=lambda row: row["id"])
    _require(
        payload["schema"] == "horus.qpu.catalog.v1"
        and payload["planSha256"] == PLAN
        and jcs_sha256_hex([[row[k] for k in FIELDS] for row in rows]) == INVENTORY,
        "CATALOG_CHANGED",
    )
    return {row["id"]: row for row in rows}


def _check_input(circuit: Any, row: Record) -> None:
    width = row["width"]
    ops = [
        [
            g.operation.name,
            [circuit.find_bit(q).index for q in g.qubits],
            [circuit.find_bit(c).index for c in g.clbits],
            [float(p) for p in g.operation.params],
        ]
        for g in circuit.data
    ]
    # Match the pre-existing provider-inputs.json format, distinct from JCS.
    fingerprint = _sha(json.dumps(ops, separators=(",", ":"), allow_nan=False).encode())
    _require(
        circuit.num_qubits == circuit.num_clbits == width
        and len(ops) == row["gates"] + width
        and ops[-width:] == [["measure", [i], [i], []] for i in range(width)]
        and fingerprint == row["instructionSha256"],
        "INPUT_MISMATCH",
    )


def _materialize(row: Record) -> Any:
    _require(
        version("qiskit") == QISKIT_VERSION and version("qiskit-qasm3-import") == "0.6.0",
        "COMPILER_VERSION",
    )
    from qiskit import qasm3

    folder = ROOT / "public/horus-qpu" / row["study"]
    dna = (folder / (row["id"] + ".dna")).read_bytes()
    qasm = (folder / (row["id"] + ".qasm")).read_bytes()
    _require(_sha(dna) == row["sourceSha256"] and _sha(qasm) == row["qasmSha256"], "SOURCE_CHANGED")
    circuit = qasm3.loads(qasm.decode("utf-8"))
    _check_input(circuit, row)
    circuit.name = row["id"]  # Pin QPY to the same name as the web quote serializer.
    return circuit


def catalog_case(case_id: str) -> Any:
    """Load the byte-pinned QASM3 for one published case into Qiskit."""
    catalog = _catalog()
    _require(case_id in catalog, "UNKNOWN_CASE")
    return _materialize(catalog[case_id])


def _cents(price: Any, *, dollars: bool) -> int:
    _require(type(price) in (float, int, Decimal), "INVALID_PRICE")
    amount = Decimal(str(price))
    _require(amount.is_finite() and 0 <= amount < 10**8, "INVALID_PRICE")
    cents = amount * 100 if dollars else amount
    _require(cents == cents.to_integral_value(), "FRACTIONAL_CENT")
    return int(cents)


def estimate_only(client: Any, case_ids: list[str], shots: int) -> dict[str, int]:
    """One shot-specific estimate, raw API cents. No authority to run or retry."""
    _require(type(shots) is int and 1 <= shots <= MAX_SHOTS, "INVALID_SHOTS")
    catalog = _catalog()
    _require(
        type(case_ids) is list and 0 < len(case_ids) <= len(catalog)
        and all(type(k) is str and k in catalog for k in case_ids)
        and len(case_ids) == len(set(case_ids)),
        "INVALID_SELECTION",
    )
    _require(version("bluequbit") == SDK_VERSION, "SDK_VERSION")
    from bluequbit.api import jobs

    connection = client._backend_connection
    _require(
        connection._main_endpoint == "https://app.bluequbit.io/api/v1"
        and connection._verify is True,
        "INVALID_ENDPOINT",
    )
    inputs = [_materialize(catalog[k]) for k in case_ids]
    with _quiet(), _boundary("ESTIMATE_UNAVAILABLE"):
        quotes = jobs.submit_jobs(
            connection, inputs, device="quantum", shots=shots, estimate_only=True
        )
    _require(type(quotes) is list and len(quotes) == len(inputs), "INCOMPLETE_QUOTE")
    cents = {}
    for key, item in zip(case_ids, quotes, strict=True):
        _require(
            type(item) is dict and item.get("device") == "quantum"
            and type(item.get("num_qubits")) is int and item["num_qubits"] == catalog[key]["width"]
            and type(item.get("shots", shots)) is int and item.get("shots", shots) == shots
            and not item.get("job_id") and not item.get("error_message")
            and item.get("warning_message") in (None, "", RUNTIME_NOTICE),
            "INVALID_QUOTE",
        )
        cents[key] = _cents(item.get("estimated_cost"), dollars=False)
        _require(0 < cents[key] <= 1_000_000, "INVALID_PRICE")
    return cents


@dataclass(frozen=True)
class Request:
    """One trial from a fresh approved campaign. No API token or user circuit."""

    org_id: str
    workspace_id: str
    user_id: str
    credential_version: str
    approval_id: str
    plan_sha256: str
    job_id: str
    case_id: str
    backend_id: str
    shots: int
    trials: int
    trial: int
    quoted_cents: int
    quote_expires_at: str

    def case(self) -> Record:
        _require(
            all(type(v) is str and UUID.fullmatch(v) is not None for v in (
                self.org_id, self.workspace_id, self.user_id,
                self.credential_version, self.approval_id, self.job_id,
            ))
            and type(self.plan_sha256) is str and DIGEST.fullmatch(self.plan_sha256) is not None
            and self.plan_sha256 != PLAN,
            "INVALID_BINDING",
        )
        _require(is_physical_backend_id(self.backend_id), "ANOM-UNKNOWN-BACKEND")
        _require(
            type(self.shots) is int and MIN_HARDWARE_SHOTS <= self.shots <= MAX_SHOTS
            and type(self.trials) is int and MIN_HARDWARE_TRIALS <= self.trials
            and type(self.trial) is int and 1 <= self.trial <= self.trials,
            "INSUFFICIENT_POWER",
        )
        _require(type(self.quoted_cents) is int and 0 < self.quoted_cents < 10**8, "INVALID_PRICE")
        rows = _catalog()
        _require(self.case_id in rows, "UNKNOWN_CASE")
        return rows[self.case_id]

    def check_expiry(self) -> None:
        try:
            expiry = datetime.fromisoformat(self.quote_expires_at)
        except (TypeError, ValueError):
            raise Refused("INVALID_EXPIRY") from None
        _require(
            expiry.utcoffset() == timedelta(0) and expiry > datetime.now(UTC),
            "QUOTE_EXPIRED",
        )


@dataclass(frozen=True)
class Binding:
    provider_job_id: str
    submitted_sha256: str


@dataclass(frozen=True)
class Target:
    """Returned by the trusted account adapter for the current personal lease."""

    backend_id: str
    credential_version: str
    capacity: int
    authenticated: bool
    selectable: bool
    routing_available: bool
    price_cap_enforced: bool


class NamedProvider(Protocol):
    """Isolated adapter. No generic BlueQubit run(device='quantum') fallback.

    The adapter authenticates the account and checks hosted-use entitlement.
    Submission binds the explicit target, exact QPY bytes, price cap, shot
    count and the job UUID tag. Fetch reads authenticated provider data by ID,
    including backend_id and routing_depth, never user-provided metadata.
    """

    def target(self, request: Request) -> Target: ...
    def price_cents(self, request: Request, qpy: bytes) -> int: ...
    def submit_named(self, request: Request, qpy: bytes) -> str: ...
    def fetch(self, provider_job_id: str) -> Any: ...


@dataclass(frozen=True)
class Ledger:
    """Bridge for one leased action via a trusted server, never a DB secret.

    The server checks SSO, the signed campaign and worker capsule, and binds
    each RPC to the current authenticated lease. Its qal_horus_qpu reservation
    must precede this worker. The object store returns the digest of the exact
    persisted bytes. Never put plaintext credentials in these messages.
    """

    rpc: Callable[[str, Record], Record]
    store: Callable[[Request, bytes], str]
    verify_lease: Callable[[Request], bool]

    def _call(self, action: str, r: Request, **extra: Any) -> Record:
        return self.rpc(action, {
            "orgId": r.org_id, "workspaceId": r.workspace_id, "userId": r.user_id,
            "credentialVersion": r.credential_version, "approvalId": r.approval_id,
            "planSha256": r.plan_sha256, "backendId": r.backend_id, "shots": r.shots,
            "trials": r.trials, "quoteExpiresAt": r.quote_expires_at, "jobId": r.job_id,
            "caseId": r.case_id, "trial": r.trial, "quotedCents": r.quoted_cents,
            **extra,
        })

    def begin_submission(self, request: Request, submitted_sha256: str, fresh_cents: int) -> bool:
        ack = self._call("mark", request, submittedSha256=submitted_sha256, freshCents=fresh_cents)
        return ack.get("ok") is True

    def bind_provider_id(self, request: Request, provider_job_id: str) -> bool:
        return self._call("bind", request, providerJobId=provider_job_id).get("ok") is True

    def bound(self, request: Request) -> Binding:
        reply = self._call("bound", request)
        return Binding(reply["providerJobId"], reply["submittedSha256"])

    def settle(self, request: Request, observation: Record) -> bool:
        body = jcs_canonicalize(observation).encode("utf-8")
        digest = _sha(body)
        _require(self.store(request, body) == digest, "STORAGE_MISMATCH")
        return self._call(
            "settle", request, providerJobId=observation["providerJobId"],
            actualCents=observation["actualCents"], observationSha256=digest,
        ).get("ok") is True

    def hold(self, request: Request, code: str) -> None:
        _require(self._call("hold", request, code=code).get("held") is True, "HOLD_UNCONFIRMED")


def _qpy(circuit: Any) -> bytes:
    from qiskit import qpy

    output = io.BytesIO()
    qpy.dump(circuit, output, version=13)
    return output.getvalue()


def _target(request: Request, row: Record, provider: NamedProvider) -> None:
    info = provider.target(request)
    _require(
        info.authenticated is True and info.selectable is True
        and info.routing_available is True and info.price_cap_enforced is True
        and info.backend_id == request.backend_id
        and info.credential_version == request.credential_version
        and type(info.capacity) is int and info.capacity >= row["width"],
        "TARGET_UNAVAILABLE",
    )


def dispatch(request: Request, provider: NamedProvider, ledger: Ledger) -> Binding:
    """One guarded attempt. Missing acknowledgments may only be reconciled."""
    # Historical, already bound observations remain readable through reconcile().
    _require(not is_retired_target(request.backend_id), "ANOM-UNKNOWN-BACKEND")
    row = request.case()
    request.check_expiry()
    submitted = _qpy(_materialize(row))
    digest = _sha(submitted)
    with _quiet():
        with _boundary("LEASE_REFUSED"):
            _require(ledger.verify_lease(request) is True, "LEASE_REFUSED")
        with _boundary("TARGET_UNAVAILABLE"):
            _target(request, row, provider)
            fresh = provider.price_cents(request, submitted)
        _require(type(fresh) is int and 0 < fresh <= request.quoted_cents, "PRICE_CHANGED")
        request.check_expiry()
        with _boundary("MARK_UNCONFIRMED"):
            marked = ledger.begin_submission(request, digest, fresh)
        _require(marked is True, "MARK_REFUSED")
        with _boundary("SUBMISSION_UNCERTAIN", lambda: ledger.hold(request, "SUBMISSION_UNCERTAIN")):
            request.check_expiry()
            job_id = provider.submit_named(request, submitted)
            _require(type(job_id) is str and PROVIDER_ID.fullmatch(job_id) is not None, "INVALID_JOB_ID")
            _require(ledger.bind_provider_id(request, job_id) is True, "BIND_REFUSED")
            return Binding(job_id, digest)


def _verify_returned(value: Any, digest: str, row: Record) -> None:
    from qiskit import QuantumCircuit, qpy

    # Never invoke a generic SDK decoder on provider-controlled circuit types.
    # Compare the exact QPY wire digest before deserializing any bytes.
    if type(value) is dict:
        _require(
            value.get("circuit_type") == "Qiskit" and type(value.get("circuit")) is str
            and 0 < len(value["circuit"]) <= 1_048_576,
            "INVALID_SERIALIZATION",
        )
        raw = base64.b64decode(value["circuit"], validate=True)
        _require(_sha(raw) == digest, "WIRE_MISMATCH")
        circuit, = qpy.load(io.BytesIO(raw))
    else:
        _require(isinstance(value, QuantumCircuit) and _sha(_qpy(value)) == digest, "WIRE_MISMATCH")
        circuit = value
    _check_input(circuit, row)


def _observation(request: Request, binding: Binding, row: Record, job: Any) -> Record | None:
    _require(
        job.job_id == binding.provider_job_id and job.device == "quantum"
        and job.backend_id == request.backend_id and job.tags.get("qal") == request.job_id
        and type(job.num_qubits) is int and job.num_qubits == row["width"]
        and type(job.shots) is int and job.shots == request.shots,
        "PROVIDER_IDENTITY_MISMATCH",
    )
    if job.run_status in ("PENDING", "QUEUED", "RUNNING"):
        return None
    _require(job.run_status == "COMPLETED" and job.ok is True, "PROVIDER_NOT_COMPLETE")
    _verify_returned(job.circuit, binding.submitted_sha256, row)
    actual = _cents(job.cost, dollars=True)
    _require(actual <= request.quoted_cents, "OVER_BUDGET")
    routing = job.routing_depth
    _require(
        type(routing) is dict and not validate_routing_depth(routing)
        and routing["logical_depth"] == row["depth"],
        "INVALID_TELEMETRY",
    )
    counts = job.get_counts()
    _require(
        type(counts) is dict and 0 < len(counts) <= request.shots
        and all(type(bits) is str and len(bits) == row["width"] and not set(bits) - {"0", "1"}
                and type(n) is int and 0 <= n <= request.shots for bits, n in counts.items())
        and sum(counts.values()) == request.shots,
        "INVALID_COUNTS",
    )
    return {
        "schema": "horus.qpu.observation.v1", "provider": "bluequbit",
        "planSha256": request.plan_sha256, "caseId": request.case_id,
        "jobId": request.job_id, "providerJobId": binding.provider_job_id,
        "backendId": request.backend_id, "trial": request.trial, "trials": request.trials,
        "shots": request.shots, "actualCents": actual,
        "sourceSha256": row["sourceSha256"], "irSha256": row["irSha256"],
        "qasmSha256": row["qasmSha256"], "instructionSha256": row["instructionSha256"],
        "submittedSha256": binding.submitted_sha256,
        "routingDepth": {k: routing[k] for k in (
            "logical_depth", "physical_depth", "physical_2q_gates", "swap_count", "dd_sequence",
        )},
        "counts": dict(counts), "countsSha256": jcs_sha256_hex(counts),
        "bitOrder": "c[n-1]..c[0]",
    }


def reconcile(request: Request, provider: NamedProvider, ledger: Ledger) -> Record | None:
    """Read only the durable provider ID. Expired quotes still allow readback.

    A completed observation is raw evidence only. G4 trial statistics and
    G2–G5 release checks belong to the separate aggregate verification stage.
    """
    row = request.case()
    with _quiet():
        with _boundary("UNBOUND_JOB"):
            _require(ledger.verify_lease(request) is True, "LEASE_REFUSED")
            binding = ledger.bound(request)
            _require(
                isinstance(binding, Binding) and PROVIDER_ID.fullmatch(binding.provider_job_id) is not None
                and DIGEST.fullmatch(binding.submitted_sha256) is not None, "UNBOUND_JOB",
            )
        with _boundary("READBACK_REVIEW", lambda: ledger.hold(request, "READBACK_REVIEW")):
            job = provider.fetch(binding.provider_job_id)
            observation = _observation(request, binding, row, job)
            if observation is not None:
                _require(ledger.settle(request, observation) is True, "SETTLEMENT_REFUSED")
            return observation

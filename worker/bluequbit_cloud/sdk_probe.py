"""Offline dependency qualification. Invoke in the container with network disabled."""
from __future__ import annotations

from contextlib import ExitStack
from datetime import datetime, timezone
import inspect
import math
import secrets
import socket
from unittest.mock import create_autospec, patch

if __package__:
    from . import agent
else:
    import agent


def blocked(*args, **kwargs):
    raise AssertionError("SDK probe attempted network access")


def probe():
    with ExitStack() as stack:
        for kind, attr in [(socket.socket, "connect"), (socket.socket, "connect_ex"),
                           (socket, "getaddrinfo"), (socket, "create_connection")]:
            stack.enter_context(patch.object(kind, attr, blocked))
        sdk, qi = agent.packages()
        from qiskit.quantum_info import Statevector

        qc = agent.make_circuit({
            "qubits": 3, "measurements": [0, 1, 2],
            "ops": [{"op": gate, "qubits": wires, "params": []}
                    for gate, wires in (("x", [0]), ("h", [1]), ("cx", [1, 2]))],
        }, qi)
        if not isinstance(qc, qi.QuantumCircuit):
            raise ValueError("Expected a QuantumCircuit")
        measured = Statevector.from_instruction(qc.remove_final_measurements(inplace=False))
        probabilities = measured.probabilities_dict()
        if set(probabilities) != {"001", "111"} or any(
                not math.isclose(float(p), 0.5, abs_tol=1e-12) for p in probabilities.values()):
            raise ValueError("Unexpected bit order")
        digest = agent._digest(qi, qc)
        # Bind calls to installed signatures, then replace provider I/O. This
        # verifies real Python and Qiskit types, never a remote response.
        api_token = secrets.token_hex(32)
        inspect.signature(sdk.init).bind(api_token=api_token, execution_mode="cloud")
        client = create_autospec(sdk.BQClient, instance=True, spec_set=True)
        client.search(created_later_than=datetime.now(timezone.utc))
        client.estimate(qc, device="cpu")
        client.run(qc, device="cpu", shots=4096, asynchronous=True, tags={"qal": "offline"})
        client.get("offline")
        client.cancel("offline")
        create_autospec(sdk.JobResult, instance=True, spec_set=True).get_counts()
        return digest


if __name__ == "__main__":
    try:
        with agent._quiet():
            sha = probe()
    except Exception as exc:
        print("SDK probe blocked", type(exc).__name__)
        raise SystemExit(1) from None
    print("SIMULATED | SDK signatures and asymmetric Qiskit readout verified", sha)

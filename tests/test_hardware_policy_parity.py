"""Synthetic validation of the Python side of the hardware receipt contract."""

import math
import unittest

from worker.osiris_receipt_verifier import (
    is_physical_backend_id,
    validate_hardware_release_requirements,
)


def violations(parameters=None, routing=None):
    receipt = {
        "executor": {"hardware": True},
        "evidence_class": "HARDWARE_VERIFIED",
        "execution_parameters": {
            "shots": 4096, "trials": 5, "bootstrap_ci95": [-0.2, 0.1],
            "permutation_p_value": 0, "provider_job_id": "fixture-01", "backend_id": "H2-1",
            **(parameters or {}),
        },
    }
    extension = {
        "routing_depth": {
            "logical_depth": 1, "physical_depth": 1, "physical_2q_gates": 0,
            "swap_count": 0, "dd_sequence": "NONE", **(routing or {}),
        },
    }
    return " ".join(validate_hardware_release_requirements(receipt, extension))


class HardwarePolicyParity(unittest.TestCase):
    def test_backend_identifier(self):
        for backend in (
            "quantum", "QUANTUM", "cpu", "gpu", "mps", "mps.cpu", "mps.gpu",
            "pps", "PPS.CPU", "pps.gpu", "pauli-path", "pauli-path.gpu", "mock",
            "test", "sim", "simulator", "H2-1\n", " H2-1", None,
        ):
            with self.subTest(backend=backend):
                self.assertFalse(is_physical_backend_id(backend))
                self.assertIn("backend_id", violations({"backend_id": backend}))
        self.assertTrue(is_physical_backend_id("H2-1"))
        self.assertEqual(violations(), "")

    def test_minimum_power_and_nonblank_lineage(self):
        errors = violations({"shots": 1000, "trials": 1})
        self.assertIn("shots >= 4096", errors)
        self.assertIn("trials >= 5", errors)
        self.assertIn("provider_job_id", violations({"provider_job_id": "  "}))
        self.assertIn("dd_sequence", violations(routing={"dd_sequence": "  "}))

    def test_power_and_routing_counts(self):
        for value in (True, None, -1, 4096.5, 2**53, 10**400, math.nan, math.inf):
            with self.subTest(value=value):
                for key in ("shots", "trials"):
                    self.assertIn(key, violations({key: value}))
                for key in ("logical_depth", "physical_depth", "physical_2q_gates", "swap_count"):
                    self.assertIn(key, violations(routing={key: value}))

    def test_intervals_and_p_values(self):
        for ci in ([0, 0], [1, 0], [-math.inf, 1], [0, math.inf], [0, math.nan], [0, True]):
            self.assertIn("bootstrap_ci95", violations({"bootstrap_ci95": ci}))
        for p in (math.nan, math.inf, -0.1, 1.1, True):
            self.assertIn("permutation_p_value", violations({"permutation_p_value": p}))
        self.assertEqual(violations({"permutation_p_value": 1}), "")

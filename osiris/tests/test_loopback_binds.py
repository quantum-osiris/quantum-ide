"""WP-01 negative tests: OSIRIS Python services in quantum-ide must not bind wildcard/non-loopback hosts.

Uses AST inspection so the tests run offline without Flask/Qiskit, and exercises the scimitar
bridge's bind-host resolver in isolation.
"""

from __future__ import annotations

import ast
import ipaddress
import os
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
WILDCARDS = {"0.0.0.0", "::", "[::]", ""}

# Every tracked Python entrypoint that starts an HTTP listener.
LISTENER_FILES = [
    "scripts/scimitar_ion_bridge.py",
    "osiris/backend/devos_backend.py",
    "worker/osiris_capsule_handler.py",
    "worker/osiris_cli_worker.py",
]


def _literal_hosts(source: str) -> list[str]:
    """Collect string literals passed as host= or as the first tuple element of a server address."""
    hosts: list[str] = []
    try:
        tree = ast.parse(source)
    except SyntaxError:
        # devos_backend.py is not valid Python (pre-existing defect); fall back to a token scan.
        import re
        return re.findall(r"host\s*=\s*['\"]([^'\"]*)['\"]", source)
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            for kw in node.keywords:
                if kw.arg == "host" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                    hosts.append(kw.value.value)
            for arg in node.args[:1]:
                if isinstance(arg, ast.Tuple) and arg.elts and isinstance(arg.elts[0], ast.Constant):
                    if isinstance(arg.elts[0].value, str):
                        hosts.append(arg.elts[0].value)
    return hosts


def _load_resolver():
    src = (REPO / "scripts/scimitar_ion_bridge.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_resolve_loopback_bind_host")
    ns: dict = {"ipaddress": ipaddress, "os": os}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), "scimitar_resolver", "exec"), ns)
    return ns["_resolve_loopback_bind_host"]


class NoWildcardListenerTest(unittest.TestCase):
    def test_no_wildcard_host_literals(self) -> None:
        for rel in LISTENER_FILES:
            hosts = _literal_hosts((REPO / rel).read_text(encoding="utf-8"))
            bad = [h for h in hosts if h in WILDCARDS]
            self.assertEqual(bad, [], f"{rel} binds wildcard host(s) {bad}")

    def test_scimitar_resolver_defaults_to_loopback(self) -> None:
        resolve = _load_resolver()
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(resolve(), "127.0.0.1")

    def test_scimitar_resolver_refuses_non_loopback(self) -> None:
        resolve = _load_resolver()
        for host in ["0.0.0.0", "::", "[::]", "192.168.1.141", "10.1.2.3", "attacker.example"]:
            with self.subTest(host=host), mock.patch.dict(os.environ, {"OSIRIS_BIND_HOST": host}):
                with self.assertRaises(ValueError):
                    resolve()

    def test_scimitar_resolver_accepts_ipv4_and_ipv6_loopback(self) -> None:
        resolve = _load_resolver()
        for host in ["127.0.0.1", "::1", "[::1]", "localhost"]:
            with self.subTest(host=host), mock.patch.dict(os.environ, {"OSIRIS_BIND_HOST": host}):
                self.assertEqual(resolve(), host)


if __name__ == "__main__":
    unittest.main()

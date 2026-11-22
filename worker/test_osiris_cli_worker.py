"""Tests for worker/osiris_cli_worker.py against a live server and the real dnalang CLI (no mocks).

Run with an interpreter that has dnalang-core and qiskit-aer installed:
    python -m unittest discover -s worker -p 'test_*.py'
The sim test fails, rather than skips, when dnalang is missing: the production path needs it.
"""
import json
import shutil
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import osiris_cli_worker as w

ORG_A = "11111111-1111-4111-8111-111111111111"
ORG_B = "44444444-4444-4444-8444-444444444444"
WS = "22222222-2222-4222-8222-222222222222"
TOKEN = "test-token-0123456789abcdef"
BELL = """organism Bell {
  gene bell_pair() on a, b {
    helix a;
    bond a, b;
    cleave a -> ca;
    cleave b -> cb;
  }
  genome { bell_pair() @ [0, 1]; }
}
"""


class WorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp())
        for org in (ORG_A, ORG_B):
            (cls.root / org / WS).mkdir(parents=True)
        (cls.root / ORG_A / WS / "bell.dna").write_text(BELL)
        (cls.root / ORG_B / WS / "secret_b.dna").write_text(BELL)
        cls.srv = w.make_server(cls.root, TOKEN, port=0)
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        shutil.rmtree(cls.root)

    def call(self, method, path, body=None, token=TOKEN):
        req = urllib.request.Request(self.url + path, method=method,
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {token}"} if token else {})})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()

    def run_cli(self, argv, org=ORG_A, workspace_dir=None):
        body = {"runId": "r", "orgId": org, "workspaceId": WS, "argv": argv, "timeoutMs": 60_000,
                "workspaceDir": workspace_dir if workspace_dir is not None else str(self.root / org / WS)}
        status, text = self.call("POST", "/v1/cli/run", body)
        self.assertEqual(status, 200, text)
        frames = [json.loads(line) for line in text.splitlines() if line.strip()]
        done = [f for f in frames if f.get("type") == "done"]
        self.assertEqual(len(done), 1)
        out = "".join(f["text"] for f in frames if f.get("stream") == "stdout")
        err = "".join(f["text"] for f in frames if f.get("stream") == "stderr")
        return done[0]["exitCode"], out, err

    def test_refuses_to_start_without_a_token(self):
        with self.assertRaises(SystemExit):
            w.make_server(self.root, "", port=0)

    def test_health_requires_the_token(self):
        self.assertEqual(self.call("GET", "/v1/health", token=None)[0], 401)
        self.assertEqual(self.call("GET", "/v1/health", token="wrong-token-xxxxxxxx")[0], 401)
        status, text = self.call("GET", "/v1/health")
        self.assertEqual(status, 200)
        body = json.loads(text)
        self.assertEqual(body["commands"], ["sim"])
        self.assertIsNotNone(body["provenance"]["dnalang"].get("version"))  # simulator really importable

    def test_run_requires_the_token(self):
        status, _ = self.call("POST", "/v1/cli/run", {"argv": ["sim", "bell.dna"]}, token="wrong-token-xxxxxxxx")
        self.assertEqual(status, 401)

    def test_real_dnalang_sim(self):
        code, out, err = self.run_cli(["sim", "bell.dna", "--shots", "256", "--noise", "ideal", "--seed", "11"])
        self.assertEqual(code, 0, err)
        self.assertIn("[executor] osiris-cli-worker", out)
        counts = json.loads(out[out.index("{"):out.index("}") + 1])
        self.assertEqual(sum(counts.values()), 256)
        self.assertLessEqual(set(counts), {"00", "11"})  # ideal Bell pair: only correlated outcomes

    def test_same_seed_same_counts(self):
        a = self.run_cli(["sim", "bell.dna", "--shots", "128", "--noise", "ideal", "--seed", "5"])[1]
        b = self.run_cli(["sim", "bell.dna", "--shots", "128", "--noise", "ideal", "--seed", "5"])[1]
        strip = lambda s: s[s.index("{"):s.index("}") + 1]
        self.assertEqual(strip(a), strip(b))

    def test_unsupported_commands_and_noise_are_refused_not_simulated(self):
        for argv in (["compile", "bell.dna", "--target", "openqasm3"], ["qec-decode", "s.json", "--decoder", "mwpm"],
                     ["sim", "bell.dna", "--shots", "8", "--noise", "heron_r2"], ["submit", "bell.dna"]):
            code, out, err = self.run_cli(argv)
            self.assertEqual(code, 2, argv)
            self.assertIn("refused", err)
            self.assertNotIn("{", out)

    def test_missing_file_is_reported_not_substituted(self):
        code, _, err = self.run_cli(["sim", "ghz_4q.dna", "--shots", "8", "--noise", "ideal"])
        self.assertEqual(code, 2)
        self.assertIn("not in this workspace", err)

    def test_cross_tenant_file_traversal_is_refused(self):
        code, _, err = self.run_cli(["sim", f"../../{ORG_B}/{WS}/secret_b.dna", "--shots", "8", "--noise", "ideal"])
        self.assertEqual(code, 2)
        self.assertIn("escapes the tenant workspace", err)

    def test_cross_tenant_workspace_dir_mismatch_is_refused(self):
        code, _, err = self.run_cli(["sim", "secret_b.dna", "--shots", "8", "--noise", "ideal"],
                                    org=ORG_A, workspace_dir=str(self.root / ORG_B / WS))
        self.assertEqual(code, 2)
        self.assertIn("does not match", err)

    def test_non_uuid_tenant_is_refused(self):
        code, _, err = self.run_cli(["sim", "bell.dna"], org="../etc", workspace_dir="")
        self.assertEqual(code, 2)
        self.assertIn("UUIDs", err)


if __name__ == "__main__":
    unittest.main()

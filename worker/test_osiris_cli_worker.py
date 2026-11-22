"""Tests for worker/osiris_cli_worker.py against a live server and the real dnalang CLI (no mocks).

Run with an interpreter that has dnalang-core and qiskit-aer installed:
    python -m unittest discover -s worker -p 'test_*.py'
The sim test fails, rather than skips, when dnalang is missing: the production path needs it.
"""
import hashlib
import json
import shutil
import uuid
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


GHZ3 = """organism Ghz3 {
  gene ghz() on a, b, c {
    helix a;
    bond a, b;
    bond b, c;
    cleave a -> ca;
    cleave b -> cb;
    cleave c -> cc;
  }
  genome { ghz() @ [0, 1, 2]; }
}
"""


def inp(path, content, sha=None):
    return {"path": path, "content": content, "sha256": sha or hashlib.sha256(content.encode()).hexdigest()}


class WorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp())
        for org in (ORG_A, ORG_B):
            (cls.root / org / WS).mkdir(parents=True)
        # A stale copy on the worker that must never be used: a run must deliver its own bytes.
        (cls.root / ORG_A / WS / "bell.dna").write_text(GHZ3)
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

    def run_cli(self, argv, org=ORG_A, workspace_dir=None, inputs="default", run_id=None):
        if inputs == "default":
            inputs = [inp("bell.dna", BELL)]
        body = {"runId": run_id or str(uuid.uuid4()), "orgId": org, "workspaceId": WS, "argv": argv, "timeoutMs": 60_000,
                "workspaceDir": workspace_dir if workspace_dir is not None else str(self.root / org / WS)}
        if inputs is not None:
            body["inputs"] = inputs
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

    def test_delivered_bytes_run_not_the_stale_worker_copy(self):
        # the tenant dir holds a 3-qubit GHZ under the same name; the run must use the delivered Bell pair
        code, out, err = self.run_cli(["sim", "bell.dna", "--shots", "64", "--noise", "ideal", "--seed", "3"])
        self.assertEqual(code, 0, err)
        counts = json.loads(out[out.index("{"):out.index("}") + 1])
        self.assertTrue(all(len(k) == 2 for k in counts), counts)
        self.assertIn(f"[input] bell.dna sha256={hashlib.sha256(BELL.encode()).hexdigest()}", out)

    def test_two_revisions_give_two_input_hashes(self):
        a = self.run_cli(["sim", "c.dna", "--shots", "16", "--noise", "ideal"], inputs=[inp("c.dna", BELL)])
        b = self.run_cli(["sim", "c.dna", "--shots", "16", "--noise", "ideal"], inputs=[inp("c.dna", GHZ3)])
        self.assertEqual((a[0], b[0]), (0, 0), (a[2], b[2]))
        self.assertIn(hashlib.sha256(BELL.encode()).hexdigest(), a[1])
        self.assertIn(hashlib.sha256(GHZ3.encode()).hexdigest(), b[1])
        ka = json.loads(a[1][a[1].index("{"):a[1].index("}") + 1]); kb = json.loads(b[1][b[1].index("{"):b[1].index("}") + 1])
        self.assertEqual({len(k) for k in ka}, {2}); self.assertEqual({len(k) for k in kb}, {3})

    def test_no_delivered_input_is_refused_even_if_worker_has_the_file(self):
        code, out, err = self.run_cli(["sim", "bell.dna", "--shots", "8", "--noise", "ideal"], inputs=None)
        self.assertEqual(code, 2)
        self.assertIn("no input file was delivered", err)
        self.assertNotIn("{", out)

    def test_corrupted_bytes_fail_the_hash_check_before_simulation(self):
        bad = inp("bell.dna", BELL, sha=hashlib.sha256(b"something else").hexdigest())
        code, out, err = self.run_cli(["sim", "bell.dna", "--shots", "8", "--noise", "ideal"], inputs=[bad])
        self.assertEqual(code, 2)
        self.assertIn("failed its hash check", err)
        self.assertNotIn("[command]", out)

    def test_unsafe_input_paths_are_refused(self):
        for path in ("../x.dna", "/abs.dna", "a/../../b.dna", "./x.dna"):
            code, _, err = self.run_cli(["sim", "x.dna"], inputs=[inp(path, BELL)])
            self.assertEqual(code, 2, path)
            self.assertIn("unsafe input path", err)

    def test_run_id_reuse_is_refused(self):
        rid = str(uuid.uuid4())
        self.assertEqual(self.run_cli(["sim", "bell.dna", "--shots", "8", "--noise", "ideal"], run_id=rid)[0], 0)
        code, _, err = self.run_cli(["sim", "bell.dna", "--shots", "8", "--noise", "ideal"], run_id=rid)
        self.assertEqual(code, 2)
        self.assertIn("already used", err)

    def test_cross_tenant_file_traversal_is_refused(self):
        code, _, err = self.run_cli(["sim", f"../../../../{ORG_B}/{WS}/secret_b.dna", "--shots", "8", "--noise", "ideal"])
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

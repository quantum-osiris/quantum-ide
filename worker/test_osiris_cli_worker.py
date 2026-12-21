"""Tests for worker/osiris_cli_worker.py against a live server and the real dnalang CLI (no mocks).

Run with an interpreter that has dnalang-core and qiskit-aer installed:
    python -m unittest discover -s worker -p 'test_*.py'
The sim test fails, rather than skips, when dnalang is missing: the production path needs it.
"""
import hashlib
import json
import os
import shutil
import sys
import uuid
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import osiris_cli_worker as w
import osiris_isolation_boundary as boundary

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


class IsolationProbeTest(unittest.TestCase):
    def test_probe_verifies_limits_without_allowing_multiline_arguments(self):
        with self.assertRaises(boundary.BoundaryRefusal) as refusal:
            boundary.validate_allowlisted_command(
                [sys.executable, "-c", "import sys\nprint(sys.version)"], {Path(sys.executable).resolve()}
            )
        self.assertEqual(refusal.exception.error_code, "UNSAFE_ARGV")
        probe = boundary.probe_isolation_boundary()
        self.assertTrue(probe["probe_verified"])
        self.assertEqual(probe["rlimits_applied"]["RLIMIT_CORE"], {"soft": 0, "hard": 0})


class MetricsDigestTest(unittest.TestCase):
    def test_digest_binds_program_output_and_verified_inputs(self):
        argv = ["sim", "bell.dna"]
        inputs = w.validate_inputs([inp("bell.dna", BELL), inp("other.dna", GHZ3)])
        digest = w.metrics_digest(argv, inputs, 0, "output", "")
        self.assertEqual(digest, w.metrics_digest(argv, inputs[::-1], 0, "output", ""))
        self.assertNotEqual(digest, w.metrics_digest(argv, inputs[:1], 0, "output", ""))
        self.assertNotEqual(digest, w.metrics_digest(argv, inputs, 0, "different", ""))
        self.assertNotEqual(digest, w.metrics_digest(argv, inputs, 1, "output", ""))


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
        self.last_raw = text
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
        self.assertIn("was not among the delivered inputs", err)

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

    def test_same_run_id_and_payload_replays_without_running_again(self):
        rid = str(uuid.uuid4())
        argv = ["sim", "bell.dna", "--shots", "32", "--noise", "ideal", "--seed", "9"]
        first = self.run_cli(argv, run_id=rid)
        again = self.run_cli(argv, run_id=rid)
        self.assertEqual((first[0], again[0]), (0, 0), (first[2], again[2]))
        self.assertIn("returning its recorded result, not running again", again[2])
        self.assertEqual(first[1], again[1])  # the recorded output, byte for byte

    def test_same_run_id_with_a_different_payload_is_refused(self):
        rid = str(uuid.uuid4())
        self.assertEqual(self.run_cli(["sim", "bell.dna", "--shots", "8", "--noise", "ideal"], run_id=rid)[0], 0)
        code, _, err = self.run_cli(["sim", "bell.dna", "--shots", "8", "--noise", "ideal"], run_id=rid, inputs=[inp("bell.dna", GHZ3)])
        self.assertEqual(code, 2)
        self.assertIn("different request", err)

    def test_concurrent_duplicates_execute_once(self):
        rid = str(uuid.uuid4())
        argv = ["sim", "bell.dna", "--shots", "64", "--noise", "ideal"]
        results = []
        ts = [threading.Thread(target=lambda: results.append(self.run_cli(argv, run_id=rid))) for _ in range(4)]
        for t in ts: t.start()
        for t in ts: t.join()
        executed = [r for r in results if r[0] == 0 and "not running again" not in r[2]]
        self.assertEqual(len(executed), 1, [(r[0], r[2][:80]) for r in results])
        for r in results:
            self.assertTrue(r in executed or r[0] == w.EXIT_IN_PROGRESS or "not running again" in r[2], r[2])

    def test_symlinked_job_paths_are_refused(self):
        rid = str(uuid.uuid4())
        target = Path(tempfile.mkdtemp())
        jobs = self.root / ORG_A / WS / "jobs"
        jobs.mkdir(parents=True, exist_ok=True)
        os.symlink(target, jobs / rid)
        code, _, err = self.run_cli(["sim", "bell.dna", "--shots", "8", "--noise", "ideal"], run_id=rid)
        self.assertEqual(code, 2)
        self.assertIn("symlink", err)
        ws2 = str(uuid.uuid4()); (self.root / ORG_A / ws2).mkdir()
        os.symlink(target, self.root / ORG_A / ws2 / "jobs")
        body = {"runId": str(uuid.uuid4()), "orgId": ORG_A, "workspaceId": ws2, "argv": ["sim", "bell.dna"], "inputs": [inp("bell.dna", BELL)]}
        _, text = self.call("POST", "/v1/cli/run", body)
        self.assertIn("symlink", text)
        self.assertEqual(list(target.iterdir()), [])  # nothing was written through either link

    def restart_worker(self):
        """Stop this worker and start a new process-equivalent (new boot id) on the same root."""
        cls = type(self)
        cls.srv.shutdown(); cls.srv.server_close()
        cls.srv = w.make_server(cls.root, TOKEN, port=0)
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    def test_replay_survives_a_worker_restart(self):
        rid = str(uuid.uuid4())
        argv = ["sim", "bell.dna", "--shots", "16", "--noise", "ideal", "--seed", "3"]
        first = self.run_cli(argv, run_id=rid)
        self.restart_worker()
        again = self.run_cli(argv, run_id=rid)
        self.assertEqual(first[1], again[1])
        self.assertIn("not running again", again[2])
        self.assertIn('"replayed": true', self.last_raw)

    def test_attempt_cut_off_by_a_restart_is_interrupted_not_rerun(self):
        rid = str(uuid.uuid4())
        argv = ["sim", "bell.dna", "--shots", "8", "--noise", "ideal"]
        digest = w.request_digest(ORG_A, WS, argv, w.validate_inputs([inp("bell.dna", BELL)]))
        workdir = self.root / ORG_A / WS
        w.claim_job(workdir, rid, digest, boot_id="previous-boot")   # claimed, then the process died
        code, out, err = self.run_cli(argv, run_id=rid)
        self.assertEqual(code, w.EXIT_INTERRUPTED)
        self.assertIn("interrupted by a worker restart", err)
        self.assertIn('"status": "interrupted"', self.last_raw)
        self.assertEqual(out, "")
        self.assertFalse((workdir / "jobs" / rid / "inputs").exists())   # nothing was staged or run

    def test_conflict_and_in_progress_are_tagged(self):
        rid = str(uuid.uuid4())
        argv = ["sim", "bell.dna", "--shots", "8", "--noise", "ideal"]
        self.run_cli(argv, run_id=rid)
        self.run_cli(argv, run_id=rid, inputs=[inp("bell.dna", GHZ3)])
        self.assertIn('"status": "conflict"', self.last_raw)
        digest = w.request_digest(ORG_A, WS, argv, w.validate_inputs([inp("bell.dna", BELL)]))
        rid2 = str(uuid.uuid4())
        w.claim_job(self.root / ORG_A / WS, rid2, digest, boot_id=self.srv.boot_id)   # running in this process
        code, _, _ = self.run_cli(argv, run_id=rid2)
        self.assertEqual(code, w.EXIT_IN_PROGRESS)
        self.assertIn('"status": "in_progress"', self.last_raw)

    def test_duplicate_input_paths_are_refused(self):
        code, _, err = self.run_cli(["sim", "bell.dna"], inputs=[inp("bell.dna", BELL), inp("bell.dna", GHZ3)])
        self.assertEqual(code, 2)
        self.assertIn("delivered twice", err)

    def test_input_limit_counts_utf8_bytes_not_characters(self):
        big = "// " + "\u00e9" * 33_000 + "\n" + BELL   # ~66 KB in UTF-8, ~33 K characters
        code, _, err = self.run_cli(["sim", "bell.dna"], inputs=[inp("bell.dna", big)])
        self.assertEqual(code, 2)
        self.assertIn("UTF-8 bytes", err)

    def test_a_64kib_input_fits_in_the_request_body(self):
        # quotes and backslashes double in JSON: the body limit must not reject a legal input
        src = BELL + "// " + ('"\\' * 20_000) + "\n"
        self.assertLessEqual(len(src.encode()), w.MAX_INPUT_BYTES)
        status, text = self.call("POST", "/v1/cli/run", {"runId": str(uuid.uuid4()), "orgId": ORG_A, "workspaceId": WS,
                                                          "argv": ["sim", "bell.dna", "--shots", "8"], "inputs": [inp("bell.dna", src)]})
        self.assertEqual(status, 200, text[:200])
        self.assertIn('"type": "done"', text)

    def test_child_environment_carries_no_credentials(self):
        saved = dict(os.environ)
        try:
            os.environ.update({"OSIRIS_CLI_WORKER_TOKEN": "t" * 20, "ANTHROPIC_API_KEY": "k", "SUPABASE_SECRET_KEY": "s", "AWS_SECRET_ACCESS_KEY": "a"})
            env = w.child_env(Path("/job"))
        finally:
            os.environ.clear(); os.environ.update(saved)
        self.assertLessEqual(set(env), {"PATH", "PYTHONNOUSERSITE", "HOME", "LANG", "PYTHONPATH"})
        self.assertEqual(env["HOME"], "/job")

    def test_output_is_capped(self):
        text, truncated = w.cap("x" * (w.MAX_OUTPUT_BYTES + 10))
        self.assertTrue(truncated)
        self.assertLessEqual(len(text.encode()), w.MAX_OUTPUT_BYTES + 64)

    def test_validators_match_whole_strings(self):
        self.assertTrue(w.is_uuid(ORG_A))
        for bad in (ORG_A + "\n", " " + ORG_A, ORG_A + "0", None, 7):
            self.assertFalse(w.is_uuid(bad), repr(bad))
        code, _, err = self.run_cli(["sim", "bell.dna"], inputs=[inp("bell.dna\n", BELL)])
        self.assertEqual(code, 2)
        self.assertIn("unsafe input path", err)
        code, _, err = self.run_cli(["sim", "bell.dna", "--shots", "\u0661\u0662"])  # Arabic-Indic digits
        self.assertEqual(code, 2)
        self.assertIn("--shots", err)

    def test_cross_tenant_file_traversal_is_refused(self):
        code, _, err = self.run_cli(["sim", f"../../../../{ORG_B}/{WS}/secret_b.dna", "--shots", "8", "--noise", "ideal"])
        self.assertEqual(code, 2)
        self.assertIn("escapes the job's input directory", err)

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

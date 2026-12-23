import copy
import json
import subprocess
import unittest
from pathlib import Path

from osiris_capsule_handler import (
    CapsuleExecutionRuntime,
    LoopbackBridgeService,
    ed25519_public_key_from_seed,
    ed25519_sign_raw,
    ed25519_verify_raw,
    encode_ed25519_pkcs8_pem,
    encode_ed25519_spki_pem,
    extract_capsule_preimage,
    sign_ed25519_pem_message,
    verify_capsule,
    verify_ed25519_pem_signature,
)
from osiris_receipt_verifier import (
    jcs_canonicalize,
    jcs_sha256_hex,
    parse_json_strict,
    sha256_hex,
    verify_evidence_receipt_bundle,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


class Phase2Rfc8785AndReceiptConformanceTests(unittest.TestCase):
    def test_shared_rfc8785_byte_and_digest_controls(self) -> None:
        data = json.loads((REPO_ROOT / "tests/fixtures/jcs-vectors.json").read_text("utf-8"))
        self.assertEqual((len(data["valid"]), len(data["invalid"])), (100, 12))
        for case in data["valid"]:
            with self.subTest(name=case["name"]):
                value = parse_json_strict(case["raw"])
                self.assertEqual(jcs_canonicalize(value).encode("utf-8").hex(), case["utf8"])
                self.assertEqual(jcs_sha256_hex(value), case["sha256"])
        for raw in data["invalid"] + ['{"nested":[-1e999]}', "9" * 400]:
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                parse_json_strict(raw)

    def test_rfc8785_utf16_key_ordering_and_number_vectors(self) -> None:
        # U+1F600 (😀) in UTF-16 is surrogate pair (0xD83D, 0xDE00).
        # U+E000 (Private Use) in UTF-16 is 0xE000.
        # In UTF-8 / Unicode code-point order: U+E000 (57344) < U+1F600 (128512).
        # In RFC 8785 UTF-16 code unit order: 0xD83D (55357) < 0xE000 (57344), so 😀 MUST sort BEFORE \uE000!
        obj = {
            "\ue000": "bmp-after-surrogate",
            "\U0001f600": "astral-surrogate-first",
            "11": 530,
            "00": 494,
            "2": "two",
            "10": "ten",
            "numbers": [-0.0, 0.0, 1e-6, 1e-7, 1e20, 1e21, 4.50, 100.0],
            "controls": "\b\t\n\f\r\x00\x1f\"\\/",
        }
        py_canon = jcs_canonicalize(obj)

        # Verify key order in canonical JSON: "00", "10", "11", "2", "controls", "numbers", "😀", "\ue000"
        self.assertTrue(
            py_canon.index('"\U0001f600"') < py_canon.index('"\ue000"'),
            "RFC 8785 §3.2.3 requires UTF-16 code unit ordering (U+1F600 before U+E000)",
        )
        self.assertTrue(
            py_canon.index('"00":494') < py_canon.index('"11":530'),
            'RFC 8785 requires "00" before "11" (unlike V8 OwnPropertyKeys)',
        )
        self.assertIn('"numbers":[0,0,0.000001,1e-7,100000000000000000000,1e+21,4.5,100]', py_canon)
        self.assertIn('"controls":"\\b\\t\\n\\f\\r\\u0000\\u001f\\"\\\\/"', py_canon)

        # Compare byte-for-byte with TypeScript jcsCanonicalize
        node_script = """
        import("./lib/osiris/jcs.ts").then(({ jcsCanonicalize, jcsSha256Hex }) => {
          const obj = {
            "\\ue000": "bmp-after-surrogate",
            "\\ud83d\\ude00": "astral-surrogate-first",
            "11": 530,
            "00": 494,
            "2": "two",
            "10": "ten",
            "numbers": [-0.0, 0.0, 1e-6, 1e-7, 1e20, 1e21, 4.50, 100.0],
            "controls": "\\b\\t\\n\\f\\r\\x00\\x1f\\"\\\\/",
          };
          process.stdout.write(JSON.stringify({
            canon: jcsCanonicalize(obj),
            sha: jcsSha256Hex(obj),
          }));
        });
        """
        proc = subprocess.run(
            ["node", "-e", node_script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=True,
        )
        ts_out = json.loads(proc.stdout)
        self.assertEqual(py_canon, ts_out["canon"])
        self.assertEqual(jcs_sha256_hex(obj), ts_out["sha"])

    def test_strict_json_parser_rejects_duplicate_keys_and_non_standard_tokens(self) -> None:
        with self.assertRaises(ValueError):
            parse_json_strict('{"a": 1, "a": 2}')
        with self.assertRaises(ValueError):
            parse_json_strict('{"nested": {"k": true, "k": false}}')
        with self.assertRaises(ValueError):
            parse_json_strict('{"nan": NaN}')
        with self.assertRaises(ValueError):
            parse_json_strict('{"inf": Infinity}')
        with self.assertRaises(ValueError):
            parse_json_strict('{"surrogate": "\\uD800"}')

    def test_bell_fixture_v1_and_v2_verification_and_tamper_detection(self) -> None:
        node_script = """
        import("./lib/quantum/engine.ts").then(async ({ simulateSource, QUANTUM_TEMPLATES }) => {
          const { buildEvidenceReceiptV2 } = await import("./lib/quantum/evidence-receipt.ts");
          const bell = QUANTUM_TEMPLATES.find(t => t.id === "bell-2q");
          const sim = simulateSource(bell.source, {
            shots: 1024,
            seed: 42,
            noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
            timestamp: "2026-11-30T00:00:00.000Z",
          });
          const bundle = buildEvidenceReceiptV2(sim, {
            source: bell.source,
            templateId: "bell-2q",
            createdAt: "2026-11-30T00:00:00.000Z",
          });
          process.stdout.write(JSON.stringify(bundle));
        });
        """
        proc = subprocess.run(
            ["node", "-e", node_script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=True,
        )
        bundle = parse_json_strict(proc.stdout)

        # Verify expected baseline Bell digests
        rcpt = bundle["receipt"]
        self.assertEqual(
            rcpt["source_sha256"],
            "9f9c2d93bdcdab0e8532a1021992d0d98d13ea950f2b909a4951e3670c646151",
        )
        self.assertEqual(
            rcpt["qasm_sha256"],
            "d968a17773b836bfcab2ce5eebf273c94697438547217c362f734c9c94bb0ffa",
        )
        self.assertEqual(
            rcpt["legacy_v1_output_sha256"],
            "bb6158efeec83f680a220036ff9fb59b889e6172094854f5951c65ea4474f5e1",
        )
        self.assertEqual(
            rcpt["legacy_v1_receipt_sha256"],
            "174437a509c496cc80541f1e99b5413cf19e4717abc8bd0dbe907ab0ec57ec9f",
        )
        self.assertEqual(rcpt["output_digest"]["counts"], {"00": 494, "11": 530})

        report = verify_evidence_receipt_bundle(bundle)
        self.assertTrue(report["ok"])
        self.assertEqual(report["dimensions"]["payload_integrity"], "INTEGRITY_VERIFIED")
        self.assertEqual(report["dimensions"]["signature_validity"], "UNSIGNED")
        self.assertEqual(report["dimensions"]["execution_provenance"], "SIMULATED")

        # Mandatory acceptance negative control: 1-shot mutation (00=495, 11=529) keeping sum=1024
        tampered_1shot = copy.deepcopy(bundle)
        tampered_1shot["receipt"]["output_digest"]["counts"] = {"00": 495, "11": 529}
        rep_1shot = verify_evidence_receipt_bundle(tampered_1shot)
        self.assertFalse(rep_1shot["ok"])
        self.assertEqual(rep_1shot["dimensions"]["payload_integrity"], "DIGEST_MISMATCH")

        # Shot sum mismatch (00=495, 11=530 -> sum 1025 != 1024)
        tampered_sum = copy.deepcopy(bundle)
        tampered_sum["receipt"]["output_digest"]["counts"] = {"00": 495, "11": 530}
        rep_sum = verify_evidence_receipt_bundle(tampered_sum)
        self.assertFalse(rep_sum["ok"])
        self.assertTrue(any("Shot count sum mismatch" in e for e in rep_sum["errors"]))

        # Source tampering
        tampered_src = copy.deepcopy(bundle)
        tampered_src["source"] += "\n// tampered comment\n"
        rep_src = verify_evidence_receipt_bundle(tampered_src)
        self.assertFalse(rep_src["ok"])
        self.assertEqual(rep_src["dimensions"]["payload_integrity"], "DIGEST_MISMATCH")

    def test_native_ed25519_matches_rfc8032_section_7_1(self) -> None:
        # Published test vector 1, empty message. This seed is public test data.
        seed = bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
        public = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        signature = bytes.fromhex(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
            "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
        )
        self.assertEqual(ed25519_public_key_from_seed(seed), public)
        self.assertEqual(ed25519_sign_raw(seed, b""), signature)
        self.assertTrue(ed25519_verify_raw(public, b"", signature))
        self.assertFalse(ed25519_verify_raw(public, b"changed", signature))
        self.assertFalse(ed25519_verify_raw(public, b"", signature[:-1]))
        with self.assertRaises(ValueError):
            ed25519_sign_raw(seed[:-1], b"")

    def test_capsule_policy_ed25519_auth_and_idempotent_replay(self) -> None:
        seed32 = bytes(range(1, 33))
        pub32 = ed25519_public_key_from_seed(seed32)
        pub_pem = encode_ed25519_spki_pem(pub32)
        priv_pem = encode_ed25519_pkcs8_pem(seed32)

        qasm = "OPENQASM 3.0;\ninclude \"stdgates.inc\";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;\n"
        source = "// bell\n" + qasm
        source_sha = sha256_hex(source)
        qasm_sha = sha256_hex(qasm)

        base_capsule = {
            "schema_version": "osiris.execution-capsule.v1",
            "canonicalization": "RFC-8785-JCS",
            "issuer": "quantumagentlab.browser-workbench",
            "issued_at": "2026-11-30T00:00:00.000Z",
            "expires_at": "2026-11-30T01:00:00.000Z",
            "nonce": "nonce-bell-00000001",
            "scope": "local:sim-only",
            "handoff_reason": "USER_REQUESTED_CLI_HANDOFF",
            "request": {
                "schema_version": "osiris.execution-request.v1",
                "request_id": "req-bell-0001",
                "template_id": "bell-2q",
                "source": source,
                "source_sha256": source_sha,
                "qasm": qasm,
                "qasm_sha256": qasm_sha,
                "shots": 1024,
                "seed": 42,
                "noise": {"depolarizing": 0, "dephasing": 0, "readout": 0},
                "target": "osiris-cli-local",
                "hardware": False,
                "compiler_passes": [
                    {
                        "name": "lower-to-openqasm3",
                        "order": 0,
                        "input_sha256": source_sha,
                        "output_sha256": qasm_sha,
                        "equivalence_status": "IDENTITY",
                    }
                ],
                "requested_capabilities": ["sim:statevector", "cli:local-sim"],
                "resource_limits": {
                    "max_qubits": 32,
                    "max_shots": 100000,
                    "timeout_ms": 60000,
                    "max_memory_mb": 2048,
                },
            },
        }
        c_sha = jcs_sha256_hex(base_capsule)
        unsigned_capsule = {
            **base_capsule,
            "capsule_id": c_sha,
            "capsule_sha256": c_sha,
            "signature": {
                "status": "UNSIGNED",
                "algorithm": None,
                "key_id": None,
                "public_key_pem": None,
                "signature_hex": None,
            },
        }

        # 1. Unsigned local:sim-only capsule succeeds and replays idempotently
        rt = CapsuleExecutionRuntime(trusted_signers={"trusted-key-1": pub_pem})
        out1 = rt.execute_capsule(unsigned_capsule, now_iso="2026-11-30T00:05:00.000Z")
        self.assertTrue(out1["ok"])
        self.assertFalse(out1["replayed"])
        self.assertEqual(out1["result"]["counts"], {"00": 494, "11": 530})

        out2 = rt.execute_capsule(unsigned_capsule, now_iso="2026-11-30T00:05:01.000Z")
        self.assertTrue(out2["ok"])
        self.assertTrue(out2["replayed"])

        # 2. Different capsule reusing the same nonce is rejected as replay
        replay_pre = copy.deepcopy(base_capsule)
        replay_pre["request"]["seed"] = 99
        replay_sha = jcs_sha256_hex(replay_pre)
        replay_capsule = {**unsigned_capsule, **replay_pre, "capsule_id": replay_sha, "capsule_sha256": replay_sha}
        out_replay = rt.execute_capsule(replay_capsule, now_iso="2026-11-30T00:05:02.000Z")
        self.assertFalse(out_replay["ok"])
        self.assertEqual(out_replay["verification"]["error_code"], "CAPSULE_REPLAY_DETECTED")

        # 3. Expired capsule is rejected
        ver_expired = verify_capsule(unsigned_capsule, now_iso="2026-11-30T02:00:00.000Z")
        self.assertFalse(ver_expired["ok"])
        self.assertEqual(ver_expired["error_code"], "CAPSULE_EXPIRED")

        # 4. Unsigned hardware=True capsule is rejected fail-closed
        hw_pre = copy.deepcopy(base_capsule)
        hw_pre["nonce"] = "nonce-hw-00000002"
        hw_pre["scope"] = "privileged:hardware-submit"
        hw_pre["request"]["hardware"] = True
        hw_sha = jcs_sha256_hex(hw_pre)
        hw_unsigned = {**unsigned_capsule, **hw_pre, "capsule_id": hw_sha, "capsule_sha256": hw_sha}
        ver_hw_unsigned = verify_capsule(hw_unsigned, now_iso="2026-11-30T00:05:00.000Z")
        self.assertFalse(ver_hw_unsigned["ok"])
        self.assertEqual(
            ver_hw_unsigned["error_code"],
            "PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE",
        )

        # 5. Signed hardware=True capsule with trusted Ed25519 key is accepted
        hw_preimage_json = jcs_canonicalize(hw_pre)
        sig_hex = sign_ed25519_pem_message(hw_preimage_json, priv_pem)
        self.assertTrue(verify_ed25519_pem_signature(hw_preimage_json, sig_hex, pub_pem))
        hw_signed = {
            **hw_unsigned,
            "signature": {
                "status": "SIGNED",
                "algorithm": "Ed25519",
                "key_id": "trusted-key-1",
                "public_key_pem": pub_pem,
                "signature_hex": sig_hex,
            },
        }
        ver_hw_untrusted = verify_capsule(
            hw_signed,
            now_iso="2026-11-30T00:05:00.000Z",
            trusted_signers={},
        )
        self.assertFalse(ver_hw_untrusted["ok"])
        self.assertEqual(
            ver_hw_untrusted["error_code"],
            "PRIVILEGED_CAPSULE_REQUIRES_TRUSTED_SIGNATURE",
        )

        ver_hw_trusted = verify_capsule(
            hw_signed,
            now_iso="2026-11-30T00:05:00.000Z",
            trusted_signers={"trusted-key-1": pub_pem},
        )
        self.assertTrue(ver_hw_trusted["ok"])
        self.assertEqual(ver_hw_trusted["signature_validity"], "SIGNATURE_VALID")
        self.assertEqual(ver_hw_trusted["signer_trust"], "SIGNER_TRUSTED")

    def test_hardened_loopback_bridge_security_and_event_resume(self) -> None:
        svc = LoopbackBridgeService(expected_host="127.0.0.1:8788", pairing_code="pair-secret-1234")

        # 1. DNS rebinding check: reject untrusted Host header
        st, _, body = svc.handle_request("GET", "/v1/health", {"Host": "evil.rebind.attacker.com"})
        self.assertEqual(st, 403)
        self.assertEqual(body["error_code"], "INVALID_HOST_HEADER")

        # 2. Cross-origin drive-by check: reject untrusted Origin header
        st, _, body = svc.handle_request(
            "GET",
            "/v1/health",
            {"Host": "127.0.0.1:8788", "Origin": "https://evil.example.org"},
        )
        self.assertEqual(st, 403)
        self.assertEqual(body["error_code"], "UNTRUSTED_ORIGIN")

        # 3. Unpaired request to /v1/capsules/run is rejected
        st, _, body = svc.handle_request(
            "POST",
            "/v1/capsules/run",
            {"Host": "127.0.0.1:8788", "Origin": "http://localhost:3000"},
            b"{}",
        )
        self.assertEqual(st, 401)
        self.assertEqual(body["error_code"], "PAIRING_TOKEN_REQUIRED")

        # 4. Pairing with wrong code fails; pairing with right code issues token
        st, _, body = svc.handle_request(
            "POST",
            "/v1/pair",
            {"Host": "127.0.0.1:8788", "X-OSIRIS-Pairing-Code": "wrong-code"},
        )
        self.assertEqual(st, 401)
        self.assertEqual(body["error_code"], "PAIRING_CODE_INVALID")

        st, _, pair_body = svc.handle_request(
            "POST",
            "/v1/pair",
            {"Host": "127.0.0.1:8788", "X-OSIRIS-Pairing-Code": "pair-secret-1234"},
        )
        self.assertEqual(st, 200)
        token = pair_body["token"]

        # 5. Execute capsule via paired token & resume event stream after cursor
        qasm = "OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];\n"
        pre = {
            "schema_version": "osiris.execution-capsule.v1",
            "canonicalization": "RFC-8785-JCS",
            "issuer": "quantumagentlab.browser-workbench",
            "issued_at": "2026-11-30T00:00:00.000Z",
            "expires_at": "2030-11-30T01:00:00.000Z",
            "nonce": "nonce-bridge-0001",
            "scope": "local:sim-only",
            "handoff_reason": "USER_REQUESTED_CLI_HANDOFF",
            "request": {
                "schema_version": "osiris.execution-request.v1",
                "request_id": "req-bridge-1",
                "template_id": "bell-2q",
                "source": qasm,
                "source_sha256": sha256_hex(qasm),
                "qasm": qasm,
                "qasm_sha256": sha256_hex(qasm),
                "shots": 1024,
                "seed": 42,
                "noise": {"depolarizing": 0, "dephasing": 0, "readout": 0},
                "target": "osiris-cli-local",
                "hardware": False,
                "compiler_passes": [],
                "requested_capabilities": ["sim:statevector"],
                "resource_limits": {
                    "max_qubits": 32,
                    "max_shots": 100000,
                    "timeout_ms": 60000,
                    "max_memory_mb": 2048,
                },
            },
        }
        c_sha = jcs_sha256_hex(pre)
        capsule = {
            **pre,
            "capsule_id": c_sha,
            "capsule_sha256": c_sha,
            "signature": {
                "status": "UNSIGNED",
                "algorithm": None,
                "key_id": None,
                "public_key_pem": None,
                "signature_hex": None,
            },
        }

        st, _, run_body = svc.handle_request(
            "POST",
            "/v1/capsules/run",
            {
                "Host": "127.0.0.1:8788",
                "Origin": "http://localhost:3000",
                "Authorization": f"Bearer {token}",
            },
            json.dumps(capsule).encode("utf-8"),
        )
        self.assertEqual(st, 200)
        self.assertTrue(run_body["ok"])
        self.assertEqual(len(run_body["events"]), 5)

        st, _, resume_body = svc.handle_request(
            "GET",
            f"/v1/capsules/{c_sha}/events?after=2",
            {
                "Host": "127.0.0.1:8788",
                "Authorization": f"Bearer {token}",
            },
        )
        self.assertEqual(st, 200)
        resumed = resume_body["events"]
        self.assertEqual([e["sequence"] for e in resumed], [3, 4])

    def test_adaptive_qec_ccx_conformance_and_fail_closed_unknown_gate(self) -> None:
        node_script = r"""
        import("./lib/quantum/engine.ts").then(async ({ simulateSource, QUANTUM_TEMPLATES }) => {
          const { buildEvidenceReceiptV2 } = await import("./lib/quantum/evidence-receipt.ts");
          const source = [
            "organism AdaptiveQEC {",
            "  gene prepare(theta) on d { fold(theta) d; }",
            "  gene encode() on d0, d1, d2 { bond d0, d1; bond d0, d2; }",
            "  gene inject_error() on d { flip d; }",
            "  gene zcheck() on d, a { helix a; cz d, a; helix a; }",
            "  gene correct_middle() on a0, a1, t { toffoli a0, a1, t; }",
            "  gene correct_edge() on s, n, t { flip n; toffoli s, n, t; flip n; }",
            "  gene decode(theta) on d0, d1, d2 { bond d0, d2; bond d0, d1; fold(-theta) d0; }",
            "  gene readout() on d0, d1, d2, a0, a1 { cleave d0 -> m0; cleave d1 -> m1; cleave d2 -> m2; cleave a0 -> s0; cleave a1 -> s1; }",
            "  genome {",
            "    prepare(pi/3) @ [0]; encode() @ [0, 1, 2]; inject_error() @ [1];",
            "    zcheck() @ [0, 3]; zcheck() @ [1, 3]; zcheck() @ [1, 4]; zcheck() @ [2, 4];",
            "    correct_middle() @ [3, 4, 1]; correct_edge() @ [3, 4, 0]; correct_edge() @ [4, 3, 2];",
            "    decode(pi/3) @ [0, 1, 2]; readout() @ [0, 1, 2, 3, 4];",
            "  }",
            "}",
          ].join("\n");
          const sim = simulateSource(source, {
            shots: 1024,
            seed: 42,
            noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
            timestamp: "2026-11-30T00:00:00.000Z",
          });
          const bundle = buildEvidenceReceiptV2(sim, {
            source,
            templateId: "dnalang-adaptive-qec-5q",
            createdAt: "2026-11-30T00:00:00.000Z",
          });
          process.stdout.write(JSON.stringify(bundle));
        });
        """
        proc = subprocess.run(
            ["node", "-e", node_script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=True,
        )
        ts_bundle = parse_json_strict(proc.stdout)
        ts_rcpt = ts_bundle["receipt"]

        pre = {
            "schema_version": "osiris.execution-capsule.v1",
            "canonicalization": "RFC-8785-JCS",
            "issuer": "quantumagentlab.browser-workbench",
            "issued_at": "2026-11-30T00:00:00.000Z",
            "expires_at": "2031-11-29T00:00:00.000Z",
            "nonce": "nonce-adaptive-qec-0001",
            "scope": "local:sim-only",
            "handoff_reason": "USER_REQUESTED_CLI_HANDOFF",
            "request": {
                "schema_version": "osiris.execution-request.v1",
                "request_id": "req-qec-1",
                "template_id": "dnalang-adaptive-qec-5q",
                "source": ts_bundle["source"],
                "source_sha256": ts_rcpt["source_sha256"],
                "qasm": ts_bundle["openqasm3"],
                "qasm_sha256": ts_rcpt["qasm_sha256"],
                "shots": 1024,
                "seed": 42,
                "noise": {"depolarizing": 0, "dephasing": 0, "readout": 0},
                "target": "osiris-cli-local",
                "hardware": False,
                "compiler_passes": [],
                "requested_capabilities": ["sim:statevector"],
                "resource_limits": {
                    "max_qubits": 32,
                    "max_shots": 100000,
                    "timeout_ms": 60000,
                    "max_memory_mb": 2048,
                },
            },
        }
        c_sha = jcs_sha256_hex(pre)
        capsule = {
            **pre,
            "capsule_id": c_sha,
            "capsule_sha256": c_sha,
            "signature": {
                "status": "UNSIGNED",
                "algorithm": None,
                "key_id": None,
                "public_key_pem": None,
                "signature_hex": None,
            },
        }

        rt = CapsuleExecutionRuntime()
        out = rt.execute_capsule(capsule, now_iso="2026-12-05T00:00:00.000Z", created_at="2026-11-30T00:00:00.000Z")
        self.assertTrue(out["ok"])
        self.assertEqual(out["result"]["counts"], {"11000": 1024})
        self.assertEqual(out["result"]["output_sha256"], ts_rcpt["output_sha256"])

        # Unknown QASM instruction must fail closed rather than silently dropping gates
        bad_qasm = "OPENQASM 3.0;\nqubit[2] q;\nmagic_unknown_gate q[0], q[1];\n"
        bad_pre = copy.deepcopy(pre)
        bad_pre["nonce"] = "nonce-bad-gate-0002"
        bad_pre["request"]["source"] = bad_qasm
        bad_pre["request"]["source_sha256"] = sha256_hex(bad_qasm)
        bad_pre["request"]["qasm"] = bad_qasm
        bad_pre["request"]["qasm_sha256"] = sha256_hex(bad_qasm)
        bad_sha = jcs_sha256_hex(bad_pre)
        bad_cap = {**bad_pre, "capsule_id": bad_sha, "capsule_sha256": bad_sha, "signature": capsule["signature"]}

        bad_out = rt.execute_capsule(bad_cap, now_iso="2026-12-05T00:00:00.000Z")
        self.assertFalse(bad_out["ok"])
        self.assertEqual(bad_out["verification"]["error_code"], "UNSUPPORTED_QASM_OPERATION")


if __name__ == "__main__":
    unittest.main()

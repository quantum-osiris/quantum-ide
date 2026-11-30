# OSIRIS RC1 — Dependency Reproducibility & RFC 8785 Conformance Report

**Platform:** Quantum Agent Lab — DNA::}{::LANG // OSIRIS  
**Authoritative Quantum IDE Checkpoint:** `0a1cb8064745b7a503cab94f3f2ad656c28b05e2` (`feat/workbench-pipeline`)  
**Canonical OSIRIS CLI Branch:** `feat/capsule-cli-and-py39-guard` (`08b462601ad0db31565e5399cf3db48aaf177c76`, atop `feat/rc1-capsule-and-security` `0a62636ae47b5ef460fab8431a38646daaea9db6` and `main` `81715970dbff014187b828a50408221a2e1e7461`)

---

## 1. RFC 8785 Dependency Audit & Shadowing Resolution

| Capability / Component | Status Label | Evidence |
|---|---|---|
| **Upstream `rfc8785>=0.1.4` declaration in `pyproject.toml`** | `INTEGRATION_TESTED` | Declared in `osiris-cli/pyproject.toml` (`6665436ef271a9809f789e333271068ec8c14b8c`); installed as Trail of Bits `rfc8785==0.1.4` (Apache-2.0). |
| **Removal of manual `site-packages/rfc8785.py` shadowing** | `INTEGRATION_TESTED` | Removed top-level `rfc8785.py` shadowing module; `importlib.util.find_spec("rfc8785")` resolves to `<venv>/lib/python3.14/site-packages/rfc8785/__init__.py`. |
| **Pure-Python RFC 8785 offline fallback (`osiris_cli.execution_capsule.jcs_canonicalize`)** | `UNIT_TESTED` | Preserved in `osiris_cli/execution_capsule.py` and wired as the `ImportError` fallback in `osiris_cli/orchestration_departments.py:jcs_bytes` so `test_bt2t002_offline_regeneration_without_optional_sdks_or_rfc8785` (which blocks `rfc8785` via `sys.meta_path`) passes identically. |
| **Historical paper receipt & capsule SHA-256 preservation** | `INTEGRATION_TESTED` | All 10 standalone paper bundles in `test_standalone_paper_pdfs.py` and `test_wp2_and_2bga_papers.py` pass `test_rfc8785_capsules_and_sha256sums_integrity` and `test_byte_for_byte_determinism_and_sha256sum_cli` with zero digest drift. |

### Provenance & License of `rfc8785`
- **Upstream Package:** `rfc8785==0.1.4` (PyPI: `https://pypi.org/project/rfc8785`)
- **Author:** Trail of Bits (`opensource@trailofbits.com`)
- **License:** Apache-2.0 (`rfc8785-0.1.4.dist-info/LICENSE`)
- **Supported Inputs:** Any JSON-serializable Python mapping, sequence, `str`, `bool`, `None`, `int` (within IEEE-754 double / I-JSON range), and finite `float`.
- **Limitations & Boundary Enforcement:** Rejects `NaN`, `Infinity`, `-Infinity` (`FloatDomainError`), integers outside IEEE-754 exact representation (`IntegerDomainError`), and unpaired UTF-16 surrogates (`UnicodeEncodeError` / `CanonicalizationError`). Strict JSON parsing at OSIRIS boundaries (`parse_json_strict`) additionally rejects duplicate object keys before canonicalization.

---

## 2. Independent RFC 8785 Conformance Vector Validation

Tested in `tests/test_rc1_rfc8785_and_capsule.py` (6/6 `PASSED`) and `worker/test_phase2_conformance.py`, verifying byte-for-byte agreement across:
1. Trail of Bits `rfc8785.dumps` (`0.1.4`)
2. `osiris_cli.execution_capsule.jcs_canonicalize`
3. `osiris_cli.orchestration_departments.jcs_bytes`
4. TypeScript `lib/osiris/jcs.ts` (`jcsCanonicalize`)

| Conformance Category | Test Input | Expected / Verified Canonical Output | Status Label |
|---|---|---|---|
| **UTF-16 Key Ordering (RFC 8785 §3.2.3)** | Keys: `["\u20ac", "\r", "\ufb33", "1", "\ud83d\ude00" (U+1F600), "\u0080", "\u00f6"]` | Key order: `["\r", "1", "\u0080", "\u00f6", "\u20ac", "😀", "\ufb33"]` (`U+1F600` sorts before `U+FB33` because UTF-16 `0xD83D < 0xFB33`) | `UNIT_TESTED` |
| **IEEE-754 Numeric Formatting** | `3600.0`, `4.50`, `2e-3`, `333333333.33333329` | `3600`, `4.5`, `0.002`, `333333333.3333333` | `UNIT_TESTED` |
| **Negative Zero** | `-0.0`, `0.0` | `0`, `0` | `UNIT_TESTED` |
| **Exponent Formatting** | `1e20`, `1e21`, `1e-6`, `1e-7`, `5e-324`, `1.7976931348623157e+308` | `100000000000000000000`, `1e+21`, `0.000001`, `1e-7`, `5e-324`, `1.7976931348623157e+308` | `UNIT_TESTED` |
| **Unicode & Control Escapes** | `"\x00\x08\x09\x0a\x0c\x0d\x1f\"\\/"`, `"ΔNA::}{::LANG 🧬⚛️"` | `"\u0000\b\t\n\f\r\u001f\"\\/"`, `"ΔNA::}{::LANG 🧬⚛️"` | `UNIT_TESTED` |
| **Duplicate-Key Rejection** | `'{"a":1,"a":2}'` | Rejected by `parse_json_strict` with `ValueError: Duplicate object key "a"` | `UNIT_TESTED` |
| **Invalid Numeric & Surrogate Rejection** | `NaN`, `Infinity`, `-Infinity`, `"\ud800"` | Rejected with `FloatDomainError` / `TypeError` / `UnicodeEncodeError` | `UNIT_TESTED` |

---

## 3. Clean Wheel Build & Out-of-Tree Virtual Environment Verification

Built PEP 517 wheels into `/tmp/osiris-rc1-wheelhouse` and installed them into an isolated clean virtual environment `/tmp/osiris-rc1-clean-venv`:

| Artifact | Path | SHA-256 Digest | Status Label |
|---|---|---|---|
| **`osiris-cli` Wheel** | `/tmp/osiris-rc1-wheelhouse/osiris_cli-6.2.5-py3-none-any.whl` | `0cbd39271b86e8ef2fa411c58eb92fb402262655bff38816dd2abbdc5d088d69` | `INTEGRATION_TESTED` |
| **`rfc8785` Wheel** | `/tmp/osiris-rc1-wheelhouse/rfc8785-0.1.4-py3-none-any.whl` | `e77d50c4c3887cbb66006851616bc4e9fc0e7b370d08260569b7c0ccae19cb09` | `INTEGRATION_TESTED` |
| **`pnpm-lock.yaml` (Quantum IDE)** | `pnpm-lock.yaml` (pnpm `10.34.9`, `--frozen-lockfile --offline`) | `47f6cd09d31238298824821cf2c0fb4c5b4897e679298542b0ca5641082cdda6` | `INTEGRATION_TESTED` |

### Out-of-Tree Verification (`cwd=/tmp`)
Executed from `/tmp` (outside all git checkouts):
- `rfc8785.__file__` $\rightarrow$ `/tmp/osiris-rc1-clean-venv/lib/python3.14/site-packages/rfc8785/__init__.py`
- `osiris_cli.__file__` $\rightarrow$ `/tmp/osiris-rc1-clean-venv/lib/python3.14/site-packages/osiris_cli/__init__.py`
- `osiris_cli.execution_capsule.__file__` $\rightarrow$ `/tmp/osiris-rc1-clean-venv/lib/python3.14/site-packages/osiris_cli/execution_capsule.py`
- Entry points verified from `/tmp`: `/tmp/osiris-rc1-clean-venv/bin/osiris --help`, `osiris verify-capsule`, `osiris run --capsule`, `osiris verify-receipt`.
- Canonical JCS SHA-256 digest of `{"b": 3600.0, "a": -0.0}` $\rightarrow$ `d817268bce9ebbbcefc307b554d3c29169ae419e09e95e623419c9915bfa902a` across both `orchestration_departments.jcs_sha256` and `execution_capsule.jcs_sha256_hex`.

---

## Windows Host Orchestration & Physical Fold 8 Operational Recovery Addendum (2026-11-30T20:30:00Z)

> **See Full Authoritative Report:** [`WINDOWS_HOST_RECOVERY_REPORT.md`](./WINDOWS_HOST_RECOVERY_REPORT.md)

1. **Authoritative Windows + WSL2 Hardware & Memory Gate (`INTEGRATION_TESTED`):**
   - Windows 11 Build `26200`, Intel Core Ultra 9 290HX Plus (`24` cores), `15.43 GiB` physical RAM, NVIDIA GeForce RTX 5070 Ti Laptop GPU (`12,227 MiB` VRAM, driver `592.15`), `800.36 GB` free on `C:`.
   - `C:\Users\osiri\.wslconfig` (`memory=14GB`, `swap=16GB`, `autoMemoryReclaim=gradual`) is active in WSL2 (`MemTotal: 14,310,352 kB` = **`13.65 GiB >= 12.0 GiB`**, `MemAvailable: 13,227,836 kB` = `12.61 GiB`, `SwapTotal: 16.00 GiB`), clearing the Step 1 `OSIRIS-VOICE-1` memory gate without disrupting active WSL2 sessions.
2. **Isolated PostgreSQL 16 Container Validation via Docker Desktop (`INTEGRATION_TESTED`):**
   - Started Windows Docker Desktop `4.100.1` (`Engine 29.9.3`), ran disposable container `osiris-rc1-pg` (`public.ecr.aws/docker/library/postgres:16-alpine`), applied all 12 migrations through `20261130000001_revoke_anon_rpc_execute.sql` and `20261130000002_dual_substrate_nodes_and_capsules.sql`, and verified all **14/14** role-switching (`anon`, `authenticated`, `service_role`), RLS, negative quota, `SELECT ... FOR UPDATE` concurrency (`TX1|t|6500|10000`, `TX2|f|6500|10000`), device revocation, and receipt immutability checks.
3. **Physical Samsung Galaxy Z Fold 8 (`RFGLA2L296N` / `SM-F971U1`) Verification (`HARDWARE_VERIFIED`):**
   - Verified Windows Android Studio JBR (`OpenJDK 21.0.8`), `kotlinc.bat`, and Android SDK 37 (`platforms/android-37.0/android.jar`).
   - `osiris-edge-bridge` (`0b45b101`): `71/71` JVM checks passed; `compiled OK (29 classes)` against SDK 37.
   - `osiris-android` (`c6ffe6a5`): `12/12` JVM keyboard & privacy hardening checks passed (`AT-IME-01..07`, `AT-PERF-03`, `in_process_window_flag_secure`, `no_personalized_learning`, `sensitive_autofill_hint`, explicit `submitSelectedTextForProcessing` & `insertExplicitlySelectedResult`).
   - On physical Fold 8 (`RFGLA2L296N`), `org.osiris.android/.keyboard.ime.OsirisSmartKeyboardService` is registered and enabled, `MainScreenTest` instrumentation passed (`OK (1 test)` in `1.127s`), cold (`32,744.9 ms`) vs warm (`13,654.4 ms`) `qwen2.5-coder:7b` (`dae161e27b0e90dd...`) latency was measured, and a live signed warm `/v1/chat/completions` round trip (`12,879.4 ms`) returned genuine `"READY"` model output attested at device ledger row `11` (`head_hash: 64eb8cefeb3fd469f92195dd69dc41f280c2b0ba423eae396b77ab4e4cb2b4c6`).
   - Original APK signing keystores (`com.osiris.edge.bridge` cert SHA-256 `94b33f7cb98c709205b4ae5a86a7bf8d10e09f57377f528e40efadf1a8152f5a`, `org.osiris.android` cert `f78a180e`) were confirmed absent on disk (`SIGNING_KEY_UNAVAILABLE`); installed apps and ledger data were preserved intact.
4. **Python & TypeScript 6-Dimension Evidence Verifier Parity (`INTEGRATION_TESTED`):**
   - Both Python (`osiris verify-receipt` and `worker/osiris_receipt_verifier.py`) and TypeScript (`verifyEvidenceReceiptBundle`) consume the same trust policy (`trusted_signers.json`) and append-only ledger (`capsule_ledger.jsonl` + checkpoint) and match across all 6 dimensions (`INTEGRITY_VERIFIED`, `SIGNATURE_VALID`, `SIGNER_TRUSTED`, `INCLUDED_VERIFIED`, `SIMULATED`, `SIMULATION_ONLY`) and all 6 regression scenarios (`trusted`, `untrusted`, `revoked`, `missing-ledger`, `tampered`, `truncated-ledger`).


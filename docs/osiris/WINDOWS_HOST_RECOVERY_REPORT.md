# OSIRIS — WINDOWS HOST RECOVERY & RC1 OPERATIONAL ACTIVATION REPORT

**Report Timestamp:** `2026-11-30T15:30:00-05:00` (`2026-11-30T20:30:00Z`)  
**Host Orchestration Substrate:** Windows 11 Build `26200` / Windows PowerShell `5.1` (`C:\Users\osiri`)  
**Linux Compute Substrate (Node Beta):** Ubuntu `26.04.1 LTS` on WSL2 (`6.18.58.1-microsoft-standard-WSL2`, `/home/osiris`)  
**Android Edge Substrate (Node Alpha):** Physical Samsung Galaxy Z Fold 8 (`SM-F971U1` / `h8q`, Android 17 / SDK 37, Snapdragon `SM8850` 8 cores, serial `RFGLA2L296N`)  
**Web Platform:** Quantum Agent Lab (`https://quantumagentlab.com`, Vercel project `quantum-ide` `prj_R2STKCjKlmAhszmnNAfdsDxBrAWq`, Supabase project `osiris` ref `eirdsaeutzkzepibnfxf`)  
**Principal:** `osiris.dnalang@gmail.com` / GitHub `@quantum-osiris`

---

## Executive Summary & Subsystem Status Matrix

| Stage / Subsystem | Status | Authoritative Verdict & Key Evidence |
|---|---|---|
| **1. Authoritative Host, WSL2 & Device State** | `INTEGRATION_TESTED` | Host RAM `15.43 GB` (`16 GB` physical), Intel Core Ultra 9 290HX Plus (`24` cores), NVIDIA RTX 5070 Ti Laptop GPU (`12,227 MiB` VRAM, driver `592.15`), `800.36 GB` free on `C:`. Physical Fold 8 `RFGLA2L296N` (`SM-F971U1`) online via USB ADB + Wireless ADB. |
| **2. Windows & WSL2 Resource Recovery** | `INTEGRATION_TESTED` | `C:\Users\osiri\.wslconfig` (`memory=14GB`, `processors=16`, `swap=16GB`, `autoMemoryReclaim=gradual`) is **active** in WSL2: `MemTotal = 14,310,352 kB` (`13.65 GiB >= 12.0 GiB` gate), `MemAvailable = 13,227,836 kB` (`12.61 GiB`), `SwapTotal = 16.00 GiB`. No `wsl --shutdown` required (preserving active WSL2 sessions). |
| **3. Ollama & Local Intelligence Recovery** | `HARDWARE_VERIFIED` | Windows Ollama `0.40.19` active on `127.0.0.1:11434` (`0` desktop models installed). Physical Fold 8 Termux Ollama `0.30.10` active on `:11434` with `qwen2.5-coder:7b` (`4.68 GB`, digest `dae161e27b0e90dd...`). Measured Fold 8 cold load (`32,744.9 ms`, `load_duration = 21,765.9 ms`) vs warm inference (`13,654.4 ms`), explaining the prior 15s cold-load fallback. Executed live warm signed Ed25519 `/v1/chat/completions` round trip (`12,879.4 ms`) returning real `qwen2.5-coder:7b` inference (`"READY"`), attested at ledger row `11` (`head_hash: 64eb8cefeb3fd469...`). `SYS-026` (`SPEAK_BPB = 2.0`) preserved unchanged. |
| **4. Docker Desktop & Isolated PostgreSQL 16 Migration Validation** | `INTEGRATION_TESTED` | Started Docker Desktop `4.100.1` (`Engine 29.9.3`, `linux/amd64`), launched isolated disposable container `osiris-rc1-pg` (`public.ecr.aws/docker/library/postgres:16-alpine`), applied all 12 migrations through `20261130000001` & `20261130000002`, and passed all **14/14** real role-switching (`anon`, `authenticated`, `service_role`), RLS, negative quota, `FOR UPDATE` concurrency, revocation, and immutability tests. Discovered & fixed PostgreSQL global `PUBLIC` function default-privilege revocation in `20261130000001` and explicit `service_role` grants in `20261130000002`. |
| **5. Android Build & Signing Infrastructure** | `HARDWARE_VERIFIED` / `BLOCKED_EXTERNAL` | Windows Android Studio JBR (`OpenJDK 21.0.8`), `kotlinc.bat`, and Android SDK (`platforms/android-37.0/android.jar`, `build-tools/37.0.0`) verified operational. `osiris-edge-bridge` passed `71/71` JVM checks and compiled all `29` classes against SDK 37. Metadata-only search across Windows (`C:\Users\osiri`) and WSL2 (`/home/osiris`) confirmed original signing keystores matching installed `com.osiris.edge.bridge` cert SHA-256 `94b33f7cb98c709205b4ae5a86a7bf8d10e09f57377f528e40efadf1a8152f5a` and `org.osiris.android` cert `f78a180e` are not on disk (`SIGNING_KEY_UNAVAILABLE`). Existing installed APKs, enrolled keys, and 11-row device ledger preserved intact. |
| **6. Physical Fold 8 Integration (`RFGLA2L296N`)** | `HARDWARE_VERIFIED` | Verified `/healthz` (`ONLINE`, `SM-F971U1`, `SM8850`, `sdk_int: 37`), `/readyz` (`READY`, `chain_valid: true`, `rows: 11`, `head_hash: 64eb8cefeb3fd469f92195dd69dc41f280c2b0ba423eae396b77ab4e4cb2b4c6`), `/v1/node/identity` (`fp: 21ca5f99453d4ae2...`), live signed warm inference (`"READY"`), Ed25519 attestation signature verification in Python `cryptography`, and `HTTP 409 REPLAYED_REQUEST` replay rejection. |
| **7. Python & TypeScript 6-Dimension Verifier Parity** | `INTEGRATION_TESTED` | Resolved the `signer_trust` (`Untrusted` vs `Trusted`) and `ledger_inclusion` (`INCLUDED_VERIFIED` vs `NOT_IN_LEDGER`) discrepancy across `osiris_cli/execution_capsule.py`, `quantum-ide/worker/osiris_receipt_verifier.py`, and `quantum-ide/lib/quantum/evidence-receipt.ts`. Added shared trust policy (`trusted_signers.json` with `ACTIVE`/`REVOKED` status) and append-only ledger (`capsule_ledger.jsonl` + checkpoint) verification. Verified 100% 6-dimension parity across all 6 scenarios (`trusted`, `untrusted`, `revoked`, `missing-ledger`, `tampered`, `truncated-ledger`) and on the live Fold 8 round-trip bundle (`receipt_sha256: 02801e686c7e48defb569dae113c033f67f5934d8eb4016753bece20b4d84e13`). |
| **8. Android Keyboard Privacy Hardening (`c6ffe6a5`)** | `HARDWARE_VERIFIED` | Verified `org.osiris.android/.keyboard.ime.OsirisSmartKeyboardService` registered & enabled on physical Fold 8 (`RFGLA2L296N`), inner foldable geometry `2448x1848` (`420`/`360` dpi), on-device instrumentation `MainScreenTest` (`OK (1 test)`), and `12/12` JVM keyboard & privacy checks (`AT-IME-01..07`, `AT-PERF-03`, `in_process_window_flag_secure`, `no_personalized_learning`, `sensitive_autofill_hint`, and explicit user tap `submitSelectedTextForProcessing` / `insertExplicitlySelectedResult`). |
| **9. GitHub PR #92 & Deterministic Ignition Test** | `INTEGRATION_TESTED` | Fixed isolated `test_status_ignite_truthfulness.py::test_execute_ignite_truthfulness_and_banner_harmony` so both online (`DELIBERATIVE MESH READY`) and offline (`STANDBY (mentor offline)`) mentor states are deterministically verified. Merged `f4a0a36a` (`08b46260` JCS fallback + `PYTHONPATH` isolation) and pushed `bcb10276` to `quantum-osiris/osiris-cli` PR #92 (`lint` and `quantinuum` checks passed; matrix checks running). |
| **10. Quantum Agent Lab RC1 Convergence** | `INTEGRATION_TESTED` | `quantum-ide` passed `5/5` Node convergence & cross-language parity suites (`tests/dual-substrate-convergence.test.mjs`) and `33/33` worker security & RFC 8785 conformance tests (`worker/`). All 6 RC1 release documents updated with empirical Windows/WSL2/Docker/Fold 8 evidence. |

---

## Stage 1 & Stage 2 — Authoritative Windows Host & WSL2 Resource Recovery

### 1.1 Initial Condition & Root Cause
- Prior WSL2-only diagnostics assumed a 32 GB workstation and reported `MemTotal = 11 GiB` (`< 12 GiB` gate) and missing Android/Docker/Ollama tooling because Windows host binaries (`adb.exe`, `docker.exe`, `ollama.exe`, Android Studio JBR, Android SDK 37) were not inspected from the Windows PowerShell orchestration plane.
- `C:\Users\osiri\.wslconfig` had already been updated to `memory=14GB` and `swap=16GB` (with the deprecated `pageReporting=true` key removed).

### 1.2 Exact Commands Executed
```powershell
Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory, NumberOfProcessors, NumberOfLogicalProcessors
Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM, DriverVersion
Get-Content "$env:USERPROFILE\.wslconfig"
wsl --status
wsl -l -v
wsl -d Ubuntu -- bash -lc "uname -a; free -h; grep -E 'MemTotal|MemAvailable|SwapTotal' /proc/meminfo; nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader"
```

### 1.3 Authoritative Hardware & Memory Measurements
- **Windows Host OS:** Microsoft Windows 11 Build `26200`
- **CPU:** `Intel(R) Core(TM) Ultra 9 290HX Plus` (`24` cores / `24` logical processors)
- **Physical Host RAM:** `16,568,487,936` bytes (**`15.43 GiB`** physical RAM — 16 GB class laptop; 20 GB WSL allocation is physically impossible on a 15.43 GiB host, making `memory=14GB` with `autoMemoryReclaim=gradual` the maximum safe allocation)
- **GPUs:**
  - `NVIDIA GeForce RTX 5070 Ti Laptop GPU` (`12,227 MiB` dedicated VRAM, NVIDIA driver `592.15` / Windows driver `32.0.15.9215`)
  - `Intel(R) Graphics` (driver `32.0.101.8331`)
- **Disk Capacity:** Windows `C:` `952.35 GB` total, **`800.36 GB` free**; WSL2 `/` `1007 GB` total, **`943 GB` free** (`2%` used)
- **Active `.wslconfig` (`C:\Users\osiri\.wslconfig`):**
  ```ini
  [wsl2]
  memory=14GB
  processors=16
  swap=16GB
  localhostForwarding=true

  [experimental]
  autoMemoryReclaim=gradual
  sparseVhd=true
  ```
- **Live WSL2 Memory (`free -h` & `/proc/meminfo`):**
  - `MemTotal`: **`14,310,352 kB` (`13.65 GiB`)** — **PASSES** the `>= 12.0 GiB` `OSIRIS-VOICE-1` memory gate
  - `MemAvailable`: **`13,227,836 kB` (`12.61 GiB`)**
  - `SwapTotal`: **`16,777,216 kB` (`16.00 GiB`)**
- **Operational State:** `wsl --shutdown` was **not** executed because the `14GB` (`13.65 GiB`) `.wslconfig` allocation is already active in the running WSL2 VM and an active `copilot` session (`PID 814`) was preserved undisturbed.

---

## Stage 3 — Ollama & Local Intelligence Recovery

### 3.1 Initial Condition & Root Cause
- **Windows Host Ollama:** `C:\Users\osiri\AppData\Local\Programs\Ollama\ollama.exe` (`version 0.40.19`) is running (`PID 20516`) and listening on Windows `127.0.0.1:11434`, with `0` local desktop models installed (`GET http://127.0.0.1:11434/api/tags` $\rightarrow$ `{"models":[]}`). Because WSL2 uses `NAT` networking and Windows Ollama binds `127.0.0.1:11434`, Linux `curl http://127.0.0.1:11434` inside WSL2 returns exit code `7`, whereas invoking `/mnt/c/Windows/System32/curl.exe http://127.0.0.1:11434/api/version` or `/mnt/c/Users/osiri/AppData/Local/Programs/Ollama/ollama.exe` from WSL2 reaches Windows Ollama directly.
- **Physical Fold 8 Termux Ollama:** On the Samsung Galaxy Z Fold 8 (`RFGLA2L296N`), Termux `ollama serve` (`version 0.30.10`) is active on device `127.0.0.1:11434` with `qwen2.5-coder:7b` (`4,683,087,561` bytes, digest `dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364`, `Q4_K_M`, `7.6B` parameters).
- **Root Cause of Prior Cold-Load Fallback:** When `qwen2.5-coder:7b` (`4.68 GB` GGUF) is unloaded (`/api/ps` empty), cold-loading into Fold 8 RAM takes **`21,765.9 ms`** (`32,744.9 ms` total wall time for first response), which exceeded the pre-PR #1 `15,000 ms` `readTimeout` in the installed `com.osiris.edge.bridge` APK and triggered the deterministic `ACKNOWLEDGED` fallback.

### 3.2 Exact Commands Executed & Benchmarks
```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" -s RFGLA2L296N forward tcp:21434 tcp:11434
curl.exe -sS http://127.0.0.1:21434/api/version
curl.exe -sS http://127.0.0.1:21434/api/tags
Invoke-RestMethod -Uri "http://127.0.0.1:21434/api/generate" -Method Post -ContentType "application/json" -Body '{"model":"qwen2.5-coder:7b","prompt":"Reply with the single word READY.","stream":false,"keep_alive":"15m","options":{"num_predict":8,"temperature":0}}'
```

| Substrate & Mode | Model & Digest | Wall Latency | Load Duration | Eval / Prompt Details | Output & Classification |
|---|---|---|---|---|---|
| **Fold 8 Termux Ollama (Cold Load)** | `qwen2.5-coder:7b` (`dae161e27b0e90dd...`) | `32,744.9 ms` | `21,765.9 ms` | `eval_count=2`, `eval_duration=4,316.5 ms` | `"READY"` (`ANDROID_LOCAL_INFERENCE`) |
| **Fold 8 Termux Ollama (Warm in RAM)** | `qwen2.5-coder:7b` (`dae161e27b0e90dd...`) | `13,654.4 ms` | `525.1 ms` | `prompt_eval=6,985.5 ms`, `eval_duration=6,134.2 ms` | `"READY"` (`ANDROID_LOCAL_INFERENCE`) |
| **Fold 8 `com.osiris.edge.bridge` Signed `/v1/chat/completions` (Warm)** | `qwen2.5-coder:7b` (`dae161e27b0e90dd...`) | `12,879.4 ms` | Warm (`0.5s`) | `chunks=1`, `ledger_row_hash=64eb8cefeb3fd469...` | `"READY"` (Ed25519 attested `osiris.edge-attestation.v1`) |
| **Windows / WSL2 Desktop Ollama** | `0` models installed (`{"models":[]}`) | `N/A` | `N/A` | Step 1 hardware gate open (`13.65 GiB` RAM, RTX 5070 Ti `12,227 MiB` VRAM); Step 2 `osiris-voice-0` GGUF export pending | `DESKTOP_CPU_DETERMINISTIC_FALLBACK` |

- **Code Update:** Added `RECOVERED_WINDOWS_WSL2_PROBE_2026_11_30` to `lib/osiris/local-intelligence-router.ts` reflecting `wslTotalRamGiB: 13.65`, `wslAvailableRamGiB: 12.61`, `ollamaInstalled: true`, `ollamaReachable: true` (advancing `evaluateVoice1EnvironmentGate` from `BLOCKED_AT_STEP_1` to `BLOCKED_AT_STEP_2`), while preserving `SYS-026` (`SPEAK_BPB = 2.0`) in `osiris_cli/living.py`.

---

## Stage 4 — Docker Desktop & Isolated PostgreSQL 16 Migration Validation

### 4.1 Initial Condition & Root Cause
- Docker Desktop `4.100.1` (`Engine 29.9.3`) was installed on Windows (`C:\Program Files\Docker\Docker\resources\bin\docker.exe`), but its backend service (`com.docker.backend.exe`) had not been started.
- Earlier validation of `20261130000001_revoke_anon_rpc_execute.sql` and `20261130000002_dual_substrate_nodes_and_capsules.sql` had only used a static TypeScript SQL parser (`lib/osiris/rls-privilege-verifier.ts`) rather than a real PostgreSQL engine.

### 4.2 Exact Commands Executed
```powershell
Start-Process "C:\Program Files\Docker\Docker\resources\com.docker.backend.exe"
& "C:\Program Files\Docker\Docker\resources\bin\docker.exe" pull public.ecr.aws/docker/library/postgres:16-alpine
& "C:\Program Files\Docker\Docker\resources\bin\docker.exe" run --rm -d --name osiris-rc1-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=osiris_rc1_test -p 127.0.0.1:55432:5432 public.ecr.aws/docker/library/postgres:16-alpine
```

### 4.3 Security Findings Discovered & Remediated by Real PostgreSQL 16 Execution
1. **PostgreSQL Global `PUBLIC` Function Default Privilege Inheritance (`20261130000001_revoke_anon_rpc_execute.sql`):**
   - In real PostgreSQL 16, schema-scoped `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon;` revokes per-schema `anon` grants, **but cannot revoke PostgreSQL's built-in global `PUBLIC` `EXECUTE` privilege on newly created functions** (`=X/postgres`). Because `anon` is a member of `PUBLIC`, any future function created in `public` without an explicit `REVOKE` remained executable by `anon` (`has_function_privilege('anon', 'public.post_migration_probe_fn()', 'EXECUTE') = true`).
   - **Remediation Applied:** Added global `alter default privileges revoke execute on functions from public, anon;` alongside the schema-scoped statement in `supabase/migrations/20261130000001_revoke_anon_rpc_execute.sql`, reducing `has_function_privilege('anon', 'public.post_migration_probe_fn()', 'EXECUTE')` to `false`.
2. **Explicit `service_role` Table Grants (`20261130000002_dual_substrate_nodes_and_capsules.sql`):**
   - Added explicit `grant all on public.substrate_nodes to service_role;`, `grant all on public.substrate_pairings to service_role;`, and `grant all on public.execution_receipts_v2 to service_role;` in `supabase/migrations/20261130000002_dual_substrate_nodes_and_capsules.sql`.

### 4.4 Verbatim 14-Point Isolated PostgreSQL 16 Test Results
| # | Test Dimension | Role / Mechanism | Verbatim PostgreSQL 16 Result |
|---|---|---|---|
| 1 | **Anonymous RPC Denial & Default Privileges** | `SET LOCAL ROLE anon` | `PASS` — `is_org_member`, `has_org_role`, `consume_org_quota`, and post-migration `post_migration_probe_fn` all `f` (`4/4` raise `insufficient_privilege`) |
| 2 | **Authenticated Membership Checks** | `SET LOCAL ROLE authenticated` (`sub = Alice`) | `PASS` — `is_org_member(OrgA)=true`, `has_org_role(OrgA,['owner'])=true`, `is_org_member(OrgB)=false`, `has_org_role(OrgB,['owner','member'])=false` |
| 3 | **Service-Role Behavior** | `SET LOCAL ROLE service_role` | `PASS` — `allowed=t, shots_used=500/10000, tokens_used=100/100000, bypassrls_orgs=2` |
| 4 | **Unauthorized Quota Modification Denial** | `SET LOCAL ROLE authenticated` (`sub = Bob`) | `PASS` — direct `UPDATE`/`DELETE` on `org_usage_ledger` denied (`insufficient_privilege`); cross-tenant `consume_org_quota` denied (`Organization access denied`) |
| 5 | **Negative Quota Input Rejection** | `consume_org_quota(OrgA, -100, 0, 0)` | `PASS` — rejected with `EXCEPTION: Quota deltas must be non-negative` |
| 6 | **Concurrent Quota Reservations (`FOR UPDATE`)** | 2 parallel `psql` transactions (`+6000` shots each on `500/10000` ledger) | `PASS` — serialized via `SELECT ... FOR UPDATE`; `TX1|t|6500|10000`, `TX2|f|6500|10000` (zero race double-spend) |
| 7 | **Cross-Tenant Access Denial** | `SET LOCAL ROLE authenticated` (`sub = Bob`, `OrgB`) | `PASS` — `0` rows visible across `substrate_nodes`, `substrate_pairings`, `execution_receipts_v2`, `cli_job_queue`, `org_usage_ledger` |
| 8 | **Device Registration & Ownership** | `INSERT INTO public.substrate_nodes` | `PASS` — Node Alpha (`SM-F971U1`) & Node Beta (`WSL2`) registered; forged `registered_by != auth.uid()` rejected by RLS `WITH CHECK` |
| 9 | **Pairing Authorization** | `INSERT INTO public.substrate_pairings` | `PASS` — mutual Ed25519 challenge-response pairing persisted |
| 10 | **Expired Capabilities** | `substrate_pairings` (`status = 'EXPIRED'`, `expires_at < now()`) | `PASS` — expired pairing excluded; active pairings query returns `1` |
| 11 | **Device Revocation** | `UPDATE public.substrate_nodes SET status = 'REVOKED'` | `PASS` — plain `member` blocked (`0` rows updated); `owner` revoked (`1` row updated) |
| 12 | **Job Idempotency & Capsule Binding** | `cli_job_queue` + `claim_next_cli_job` (`FOR UPDATE SKIP LOCKED`) | `PASS` — `worker-alpha-1` claimed `1` job with 64-hex `capsule_sha256`; `worker-alpha-2` duplicate claim returned `0` |
| 13 | **Receipt Immutability** | `UPDATE` / `DELETE` on `public.execution_receipts_v2` | `PASS` — both `UPDATE` and `DELETE` denied to `authenticated` and `anon` with `insufficient_privilege` |
| 14 | **Ledger Checkpoint Integrity** | `execution_receipts_v2` (`ledger_sequence 0 -> 1`) | `PASS` — `r1.previous_entry_sha256 = r0.entry_sha256` hash-chain join verified |

*(Disposable container `osiris-rc1-pg` was stopped and removed immediately after validation; live Supabase `eirdsaeutzkzepibnfxf` was never touched.)*

---

## Stage 5, Stage 6 & Stage 8 — Android Build, Signing Status, Keyboard Hardening & Physical Fold 8 Integration

### 5.1 Android Toolchain & Metadata-Only Keystore Discovery
- **Windows Android Toolchain:**
  - `JAVA_HOME`: `C:\Program Files\Android\Android Studio\jbr` (`OpenJDK 21.0.8`)
  - `kotlinc`: `C:\Program Files\Android\Android Studio\plugins\Kotlin\kotlinc\bin\kotlinc.bat`
  - `ANDROID_HOME`: `C:\Users\osiri\AppData\Local\Android\Sdk` (`platforms\android-37.0\android.jar`, `build-tools\37.0.0`, `platform-tools\adb.exe` `1.0.41` / `37.0.0-14910820`)
- **Metadata-Only Signing Keystore Discovery:**
  - Scanned `C:\Users\osiri` (including `.android`, `Desktop`, `Documents`, `Downloads`, `AndroidStudioProjects`) and WSL2 `/home/osiris` for `*.keystore`, `*.jks`, `*.p12`, `*.pk8`.
  - Installed `com.osiris.edge.bridge` on Fold 8 (`RFGLA2L296N`) is signed by certificate SHA-256 `94b33f7cb98c709205b4ae5a86a7bf8d10e09f57377f528e40efadf1a8152f5a` (`CN=Android Debug, O=Android, C=US` from the pre-reinstall workstation).
  - Installed `org.osiris.android` (`versionName=1.0.0`, `versionCode=1`, `minSdk=33`, `targetSdk=36`, installed `2026-11-27 19:46:44`, updated `2026-11-27 21:04:55`) is signed by cert `f78a180e`.
  - **Signing Status:** **`SIGNING_KEY_UNAVAILABLE`**. Per Stage 5 rules, no replacement production key was generated and neither `com.osiris.edge.bridge` nor `org.osiris.android` was uninstalled or cleared on the Fold 8.

### 5.2 Build & JVM Test Results (`osiris-edge-bridge` & `osiris-android`)
- **`quantum-osiris/osiris-edge-bridge` (`main` @ `0b45b1014e052c41d5c6f6e49ee86e3fc88ce800`):**
  - `bash tools/test_jvm.sh`: **`71 checks passed`** (RFC 8032 vectors, 20 randomized JDK Ed25519 cross-checks, replay cache fail-closed & expiry, Fold 8 `SM-F971U1`/`h8q` -> `node_alpha_fold8` resolution, software key-backing truthfulness, attestation verification, model choice).
  - `bash tools/compile_check.sh`: **`compiled OK (29 classes)`** against Windows `platforms/android-37.0/android.jar`.
- **`devinphillipdavis/osiris-android` (`feat/rc1-keyboard-privacy-hardening` @ `c6ffe6a5f8ae274c058e8f22c33c7a03f55cd884`):**
  - Compiled `OsirisContracts.kt`, `PrivacyInputFilter.kt`, `DeveloperDeck.kt`, `VoiceCompositionEngine.kt`, `OsirisSmartKeyboardService.kt`, and `SmartKeyboardTest.kt` against `platforms/android-37.0/android.jar` using Windows Android Studio `kotlinc.bat` and executed on JBR 21:
  - **`TOTAL_OSIRIS_ANDROID_KEYBOARD_JVM_TESTS_PASSED=12` (`12/12` PASS)**:
    - `AT-IME-01`: standard text entry, composing, and deletion
    - `AT-IME-02`: password and PIN field redaction disables predictions, logging, and intent conversion (`ERR_PRIVACY_REDACTED_FIELD`)
    - `AT-IME-03`: cross-app isolation blocks background exfiltration when `explicitUserTap = false`
    - `AT-IME-04`: explicit voice composition populates editable buffer and never auto-executes
    - `AT-IME-05`: developer deck symbols and cursor navigation
    - `AT-IME-06`: intent preview gate requires explicit confirmation before dispatch
    - `AT-IME-07`: split-thumb layout switches between folded cover screen (`COMPACT_SINGLE_HAND` @ `380dp`) and unfolded inner display (`SPLIT_ERGONOMIC_UNFOLDED` @ `840dp`)
    - `AT-PERF-03`: keyboard key-press p95 latency <= `25.0 ms`
    - `c6ffe6a5` hardened checks: `in_process_window_flag_secure`, `no_personalized_learning` (`IME_FLAG_NO_PERSONALIZED_LEARNING` extracted in `onStartInput`), `sensitive_autofill_hint` (`smsOTPCode`), and deliberate user-tapped `submitSelectedTextForProcessing` + `insertExplicitlySelectedResult`.

### 5.3 Physical Samsung Galaxy Z Fold 8 (`RFGLA2L296N`) Verification
- **Explicit Device Target:** `adb -s RFGLA2L296N` (`model:SM_F971U1`, `device:h8q`, Android `17`, SDK `37`, SoC `SM8850`)
- **Foldable Inner Display Geometry (`wm size` / `wm density`):** `Physical size: 2448x1848`, `Physical density: 420`, `Override density: 360`
- **Registered & Enabled Android IME (`ime list -s` / `ime list -a`):**
  - `org.osiris.android/.keyboard.ime.OsirisSmartKeyboardService` (`nonLocalizedLabel=OSIRIS Smart Keyboard`, `permission=android.permission.BIND_INPUT_METHOD`, `enabled=true`)
- **On-Device Instrumentation Test (`am instrument -w -e class com.example.osirisandroid.ui.main.MainScreenTest org.osiris.android.test/androidx.test.runner.AndroidJUnitRunner`):**
  - **`com.example.osirisandroid.ui.main.MainScreenTest:. OK (1 test) Time: 1.127s`**
- **Edge Bridge Endpoints & Live Warm Inference Round Trip (`127.0.0.1:18080` -> Fold 8 `:8080`):**
  - `/healthz`: `{"status":"ONLINE","device_model":"SM-F971U1","manufacturer":"samsung","soc_platform":"SM8850 (qcom, 8 cores)","sdk_int":37,"backend":"On-Device Ollama Loopback (:11434 -> qwen2.5-coder:7b)","active_model":"qwen2.5-coder:7b","cpu_cores":8,"jvm_memory_mb":"10/512","enrolled_keys":1,"ledger_rows":11,"ledger_valid":true}`
  - `/readyz`: `{"status":"READY","chain_valid":true,"rows":11,"head_hash":"64eb8cefeb3fd469f92195dd69dc41f280c2b0ba423eae396b77ab4e4cb2b4c6","problem":null,"enrolled_keys":1,"backend":"On-Device Ollama Loopback (:11434 -> qwen2.5-coder:7b)"}`
  - `/v1/node/identity`: `{"schema":"osiris.edge-identity.v1","node_id":"node_alpha_s26_ultra","key_type":"Ed25519","public_key_b64":"MNHeQOqGpFo69jNAN/EiNqGDLgBWJjZx0pTlhh6MrhE=","fingerprint_sha256":"21ca5f99453d4ae2806f559fd48e611da3caa471eeaf31a13d9ad95e0f8ba7d8","attestation_schema":"osiris.edge-attestation.v1"}`
  - **Signed Warm Inference Round Trip:** Client key `214ed119bb1f9d13c79b4cee28a729fd0df8d8d2fff08e8dccf1ea0b441f2b10` signed `POST /v1/chat/completions` (`model: qwen2.5-coder:7b`, prompt: `"Reply with the single word READY."`); Fold 8 returned live model stream `data: {"status":"READY","substrate":"On-Device Ollama Loopback (:11434 -> qwen2.5-coder:7b)","choices":[{"delta":{"content":"READY"}}]}` and Ed25519-signed `osiris_attestation` (`signature_b64: WLKZW/J2rl0ng4XSVUoaCnaF0E4UZ7OGZL0GxnYJJPouPb5Yqqxfwc1RCJ2/IisdXYVae3GH5FqvqobnMn1PCQ==`, verified with Python `cryptography` over `OSIRIS-EDGE-ATTESTATION-V1.<canonical_json>`).

---

## Stage 7 — Python & TypeScript 6-Dimension Evidence Verifier Alignment

### 7.1 Root Cause of Previous Discrepancy
- Previously, `osiris verify-receipt` did not load `$OSIRIS_HOME/trusted_signers.json` or accept `--trusted-signers` / `--ledger` / `--checkpoint`, causing Python CLI invocations to report `signer_trust: SIGNER_UNTRUSTED` and `ledger_inclusion: INCLUDED_VERIFIED`, whereas TypeScript `verifyEvidenceReceiptBundle` passed `trustedSigners` in memory without `ledgerEntries`, causing TypeScript to report `signer_trust: SIGNER_TRUSTED` and `ledger_inclusion: NOT_IN_LEDGER`.
- In addition, `osiris_cli/execution_capsule.py` did not check `and ledger_inclusion != "INCLUSION_MISMATCH"` when computing `ok`.

### 7.2 Actual Changes Made
1. Updated `osiris_cli/execution_capsule.py` (`osiris-cli`), `worker/osiris_receipt_verifier.py` (`quantum-ide/worker`), and `lib/quantum/evidence-receipt.ts` (`quantum-ide/lib/quantum`) to consume the exact same trust policy (`trusted_signers.json` supporting `ACTIVE` and `REVOKED` signer statuses; never trusting an embedded public key merely because it is inside the receipt) and the exact same append-only ledger (`capsule_ledger.jsonl` + optional checkpoint).
2. Added CLI flags `--trusted-signers`, `--ledger`, and `--checkpoint` to both `osiris verify-receipt` and `worker/osiris_receipt_verifier.py`.
3. Added 6-scenario cross-language parity regression tests (`trusted`, `untrusted`, `revoked`, `missing-ledger`, `tampered`, `truncated-ledger`) to `tests/test_rc1_rfc8785_and_capsule.py` (`8/8 PASSED`) and `tests/dual-substrate-convergence.test.mjs` (`5/5 PASSED`).

### 7.3 Unified 6-Dimension Parity Table (Live Fold 8 Round-Trip Bundle `02801e68...`)
| Verification Dimension | Python (`osiris verify-receipt`) | Python (`worker/osiris_receipt_verifier.py`) | TypeScript (`verifyEvidenceReceiptBundle`) |
|---|---|---|---|
| `payload_integrity` | `INTEGRITY_VERIFIED` | `INTEGRITY_VERIFIED` | `INTEGRITY_VERIFIED` |
| `signature_validity` | `SIGNATURE_VALID` | `SIGNATURE_VALID` | `SIGNATURE_VALID` |
| `signer_trust` | `SIGNER_TRUSTED` | `SIGNER_TRUSTED` | `SIGNER_TRUSTED` |
| `ledger_inclusion` | `INCLUDED_VERIFIED` | `INCLUDED_VERIFIED` | `INCLUDED_VERIFIED` |
| `execution_provenance` | `SIMULATED` | `SIMULATED` | `SIMULATED` |
| `hardware_provenance` | `SIMULATION_ONLY` | `SIMULATION_ONLY` | `SIMULATION_ONLY` |
| `ok` | `true` | `true` | `true` |

---

## Stage 9 & Stage 10 — GitHub PR #92 & Quantum Agent Lab RC1 Convergence

- **`quantum-osiris/osiris-cli` PR #92 (`feat/capsule-cli-and-py39-guard` @ `bcb10276`):**
  - Integrated commit `08b46260` / `f4a0a36a` (offline pure-Python RFC 8785 JCS fallback in `orchestration_departments.py` when `rfc8785` is blocked by `test_bt2t002_paper.py` + `PYTHONPATH` isolation in `test_rc1_rfc8785_and_capsule.py`).
  - Made `tests/test_status_ignite_truthfulness.py` deterministic in isolation and in full-suite runs by explicitly testing both online mentor (`DELIBERATIVE MESH READY`) and offline mentor (`STANDBY (mentor offline)`).
  - Pushed commit `bcb10276` to `origin/feat/capsule-cli-and-py39-guard`. GitHub Actions `lint` (`20s`) and `quantinuum` (`51s`) passed immediately; Python 3.9–3.12 test matrix jobs are executing on run `46506326204`.
- **`quantum-osiris/quantum-ide` (`feat/workbench-pipeline`):**
  - `node --test tests/dual-substrate-convergence.test.mjs`: **`5/5 passed`** (`3.07s`)
  - `pytest worker/`: **`33/33 passed`** (`5.72s`)

---

## Remaining Owner Actions & Final Release Decision

### Remaining Owner Actions
1. **Android Production/Debug Keystore Provisioning (`SIGNING_KEY_UNAVAILABLE`):**
   - Provide the original signing keystore matching certificate SHA-256 `94b33f7cb98c709205b4ae5a86a7bf8d10e09f57377f528e40efadf1a8152f5a` (`com.osiris.edge.bridge`) and `f78a180e` (`org.osiris.android`), **or** explicitly authorize an archive-and-reinstall migration window on the Fold 8 (`RFGLA2L296N`) after backing up `trusted_keys.json` and the 11-row device evidence ledger (`head_hash: 64eb8cefeb3fd469...`) so the newly compiled Fold 8 APK (`node_alpha_fold8` with 45s cold-load timeout and `c6ffe6a5` keyboard hardening) can be installed without signature conflict.
2. **PR #92 Merge Authorization:**
   - Merge `quantum-osiris/osiris-cli` PR #92 (`bcb10276`) once run `46506326204` (`test 3.9–3.12`) finishes green.
3. **Controlled Supabase Migration & Vercel Preview Promotion:**
   - Apply the PostgreSQL-16-validated migrations (`20261130000001_revoke_anon_rpc_execute.sql`, `20261130000002_dual_substrate_nodes_and_capsules.sql`) to Supabase project `eirdsaeutzkzepibnfxf` during an approved maintenance window, then deploy and promote `quantum-ide` (`feat/workbench-pipeline`) to `https://quantumagentlab.com`.

**Final Readiness Decision:** **`RC1_READY_FOR_OWNER_APPROVAL`**

# OSIRIS CLI reference worker

`osiris_cli_worker.py` (backed by `osiris_isolation_boundary.py`) implements the IDE's `OSIRIS_CLI_WORKER_URL` contract. It is stdlib-only and supports a single command: `sim … --noise ideal`, run through `python -m dnalang.cli run`.

## What it guarantees today (0.4.0)

| Property | How | Test |
|---|---|---|
| Explicit execution boundary & provenance | Every execution records `execution_destination`, `confined_workspace_root`, `pinned_git_revision`, `executable`, `shell: False`, `is_sandbox: False`, and applied POSIX rlimits in `jobs/<runId>/execution_boundary.json` and the terminal NDJSON frame. | `test_worker_isolation_boundary.py` |
| Loopback-only listener | `make_server` enforces `assert_loopback_bind_host` (`127.0.0.1`, `::1`, `localhost`) and refuses `0.0.0.0`, `::`, and external bind hosts. | `test_worker_isolation_boundary.py`, `osiris/tests/test_loopback_binds.py` |
| SafePathGuard secret & path confinement | `confine_workspace_path` uses `Path.resolve()` + `is_relative_to`, rejects intermediate symlinks, and blocks `.env*`, `*.pem`, `*.key`, `*apikey*.json`, `*.age`, `id_ed25519*`, `id_rsa*`, `.ssh`, `.gnupg`, `.aws`, `.git`, `.netrc`, and shell history files. | `test_worker_isolation_boundary.py`, `test_symlinked_job_paths_are_refused` |
| Verified POSIX `resource` rlimits (`is_sandbox: False`) | At startup and per child execution, `probe_isolation_boundary` verifies irreversible soft+hard POSIX rlimits (`RLIMIT_CPU`, `RLIMIT_AS`, `RLIMIT_FSIZE`, `RLIMIT_NPROC`, `RLIMIT_NOFILE`, `RLIMIT_CORE=0`) in a real probe subprocess, explicitly disclosing `is_sandbox: False` and failing closed if rlimits cannot be applied. | `test_worker_isolation_boundary.py` |
| Allowlisted executables & `shell=False` | Rejects shell binaries (`sh`, `bash`, `zsh`, `powershell`, …), relative executable paths, NUL bytes, newlines, control characters, path traversal, and shell-dispatch metacharacters. | `test_worker_isolation_boundary.py` |
| It runs exactly the saved revision | The IDE reads `projects.source_code` once at submit, under the caller's RLS, and refuses unless the browser's `expectedInputSha256` matches. The worker re-hashes the delivered bytes and refuses on mismatch. | `test_delivered_bytes_run_not_the_stale_worker_copy`, `test_corrupted_bytes_fail_the_hash_check_before_simulation`, route test in `tests/capability-diagnostics.test.mjs` |
| No fallback inputs | No delivered input → refused. The simulator is only given a file from `jobs/<runId>/inputs/`. | `test_no_delivered_input_is_refused_even_if_worker_has_the_file` |
| Replay safety | Each `runId` is bound to `sha256(org, workspace, argv, input hashes)`. The same request returns the recorded result without re-running. A different payload is refused. A duplicate that arrives while the run is in flight gets exit 75 ("in progress"). | `test_same_run_id_*`, `test_concurrent_duplicates_execute_once` |
| Strict validation | `fullmatch` for UUIDs, hashes and paths. ASCII-only digits for shots and seed. Duplicate paths, symlinked job directories and `..` are refused. Size limits count UTF-8 bytes. | `test_validators_match_whole_strings`, `test_symlinked_job_paths_are_refused`, `test_input_limit_counts_utf8_bytes_not_characters` |
| Body limit fits a legal input | `MAX_BODY` allows for JSON escaping of up to 4 × 64 KiB inputs | `test_a_64kib_input_fits_in_the_request_body` |
| No credentials in the child | The environment is built from scratch: PATH, PYTHONPATH, HOME=job dir (verified inside confined root), LANG, PYTHONNOUSERSITE=1 | `test_child_environment_carries_no_credentials`, `test_worker_isolation_boundary.py` |
| Bounded output | 1 MiB per stream, marked `truncated` | `test_output_is_capped` |

## What it does NOT guarantee (`is_sandbox: False`)

**It is not a kernel namespace or filesystem sandbox (`is_sandbox: False`).** POSIX `resource` rlimits, allowlisted `shell=False` execution, and static `SafePathGuard` validation bound CPU, memory, file size, file descriptors, process count, and validated arguments, NOT kernel mount/PID/network namespaces: the subprocess still runs as the worker's OS user and can read files readable by that OS user. That is acceptable for single-user local use and nothing else.

Before any hosted or multi-tenant deployment, all of the following are required:

1. Run each job as a dedicated unprivileged identity, or in a per-job container or microVM (for example, `bwrap`/`nsjail` with only `inputs/` bind-mounted read-only, no network, and a tmpfs HOME).
2. Expose no other tenant data, worker token, or provider/database credentials inside the sandbox.
3. Set CPU, memory, process-count and wall-clock limits on the sandbox, not just a Python timeout.
4. Add a negative test that plants a file in another tenant's job directory, runs a circuit that tries to read it, and asserts the read is denied.
5. Use TLS between the IDE and the worker, and keep the worker unreachable from the public internet except through the IDE.

## Execution status as the IDE reports it

| IDE `executionStatus` | Meaning | Safe to retry? |
|---|---|---|
| `completed` | The worker sent a terminal frame (exit code ≥ 0, including worker refusals) | n/a |
| `running` | The same run id is still executing (HTTP 409 `RUN_IN_PROGRESS`); nothing new was started | Check again with the same `runId` |
| `not_delivered` | The TCP connection never opened (ECONNREFUSED, DNS, unreachable) | yes |
| `unknown` | The connection failed after the request may have arrived, it timed out, or the stream ended with no exit code | Retry with the **same `runId`**. The worker replays a finished run (even after a restart), refuses a conflicting one, and reports an attempt cut off by a restart as `interrupted`; it never re-runs it. |

Persistence: the IDE writes a `cli_runs` row only for a terminal result. It does not write one for "in progress", conflict, interrupted, not-delivered or unknown outcomes, so a retry under the same `runId` can still recover the real result. Same-tenant retries of a stored run return that row without contacting the worker.

Known gaps until `proposals/cli_runs_execution_identity.sql` is approved and applied:
- Input identity and request identity live in the worker's `[input]` stdout line, not in columns.
- Any org member can insert a run row directly through the REST API.
- A run id is global, so a collision with another tenant's id gets a generic 409 after the run has executed.

## Signed evidence and capsules

Run `python3 -m pip install -r worker/requirements-signatures.txt` from the repository root in the operator’s virtual environment. Ed25519 keys and signatures keep their current wire format. The capsule handler uses the native provider in `cryptography`. Unsigned simulation and digest verification remain available without it. Missing provider support rejects signed inputs and prevents signing. Keep the key on the operator’s host outside the checkout.

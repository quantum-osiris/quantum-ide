# RC1 blocker elimination: status as of 2026-12-01

**Release decision: BLOCKED.** One blocker is closed and one was found to be smaller than
reported. Three remain, and each needs an owner action from §6.

Every number below was measured on this workstation on 2026-12-01 unless it says
"reported".

## 1. Checkpoint verification

| Repository | Reported | Exists | In `origin/main` | `origin/main` now |
|---|---|---|---|---|
| quantum-ide | `b8920f01` | yes | yes | `d4fd7cb` (+CLS fix #52) |
| osiris-cli | `08b46260` | yes | yes | `2439d8ab` |
| osiris-android | `c6ffe6a5` | yes | yes | `c6ffe6a` |
| osiris-edge-bridge | `0b45b101` | yes | yes | `3e7dc68` |
| osiris-mobile-termux | `d46364a` | **not cloned on this machine** | n/a | n/a |
| Node Alpha snapshot | `0b20320` | not checked | n/a | n/a |

### osiris-android working tree was broken (repaired)

The local checkout had no `.git/index`, HEAD was at `9cc1bf2`, two commits behind, and these
17 source files were **missing from disk**:
- the whole keyboard privacy implementation (`keyboard/privacy/PrivacyInputFilter.kt`, the IME
  service and its tests)
- `runtime-bridge`
- the `sdk` sources
- `settings.gradle.kts`

No build or test run from that tree could have exercised the RC1 keyboard changes.

Repair:
- `.git` was backed up to `~/.local/share/osiris-git-backup-20261201/osiris-android.git.174917.tgz`.
- The 17 missing files were restored from `origin/main`. Only absent paths were written.
- The index and branch were moved to `c6ffe6a`, which is a fast-forward.
- `git fsck` is clean.

Remaining working-tree differences:
- 61 CRLF-only differences.
- 925 committed `*/build/` outputs that are absent on disk. Those outputs should not be in
  git at all.

## 2. Ignition truthfulness: closed

- The isolated failure in the report was fixed upstream in `4c16912c`, after the `08b46260`
  checkpoint. On `2439d8ab` the test passes alone, with a live Ollama URL and with a dead one.
- Branch `fix/ignite-mentor-state-isolation` (osiris-cli, local, not pushed) adds:
  - **`a76d62bf`**:
    - `OllamaMentor.installed()` fails closed on malformed tags payloads. Before this, a
      list payload or a non-string model name either escaped as an exception or produced
      `DELIBERATIVE MESH READY` for a model named `5`.
    - `execute_ignite()` reports the mentor and the SYS-026 gate independently.
    - `tests/test_ignite_mentor_states.py`: 12 cases, each checked alone and in reverse
      order. Covers available, refused, timeout, six malformed payloads, empty listing,
      runtime init failure, and gate failure with a live mentor.
  - **`73af9a58`**: `test_genome_ledger_supersession` used `3` as an "unsupported" version;
    v3 is now defined by SYS-021. The probe now uses 4/99, and every type case is kept.
- Mandatory protocol (AGENTS.md §6) on the branch before `73af9a58`:
  - `bootstrap --verify-only` exit 0, `py_compile` exit 0, `git diff --check` exit 0
  - `pytest tests/`: **3,725 passed, 39 skipped, 4 failed** in 770 s
  - All 4 failures also fail on unmodified `origin/main`. One was fixed in `73af9a58`.
- **Still open:** `test_bt2t00{2,3,4}` manifest-regeneration tests. Regenerated simulation
  manifests differ from the committed ones at about 1e-13 (for example
  `9.074167589834e-13` vs `9.070725910576e-13`). This is library-level numerical drift. The
  committed manifests were **not** regenerated, because overwriting evidence files to make a
  test pass is not acceptable. Decision needed:
  - pin the simulator stack that produced them, or
  - compare at a declared tolerance with the drift recorded.

## 3. RFC 8785: verified; the lock is still open

`osiris_cli/execution_capsule.jcs_canonicalize` (local implementation) was checked against:
- RFC 8785 Appendix B: 24/24 vectors.
- The RFC example document: byte-equal.
- §3.2.3 UTF-16 key order: correct.
- 200,000 random finite doubles: **0 mismatches** against `rfc8785` 0.1.4.
- Unsafe integers, NaN and ±Inf: rejected.

`pyproject.toml` declares `rfc8785>=0.1.4`, which is a floor, not a lock. No lock file exists
(`uv.lock`/`poetry.lock`/`*.lock` absent). Proposal: pin `rfc8785==0.1.4` with a hash in a
constraints file used by CI and the wheel build. Not done here because it changes the install
contract for every consumer.

## 4. BLKR-01 PostgreSQL

**Correction to the directive:** the two "staged" migrations are **already applied in
production** (`eirdsaeutzkzepibnfxf`, verified with `list_migrations`). So production
migration is no longer gated: it happened.

Production posture. These are read-only catalog queries against the real server; they are
not behavioural tests:
- `anon` may EXECUTE **0** public functions.
- All 7 `SECURITY DEFINER` functions pin `search_path`.
- All **34** public tables have RLS enabled.
- `anon` SELECT reaches only `marketplace_packages` and `public_verification_proofs`, both
  intended public.
- The advisor reports 5 SECURITY DEFINER functions callable by `authenticated`. The bodies of
  `consume_org_quota`, `match_workspace_embeddings` and `increment_marketplace_fork` all
  check `auth.uid()` and org membership first, and reject negative quota deltas.
- Residual risks:
  - any member role, including `viewer`, can spend org quota
  - any signed-in user can inflate fork counts on public packages
  - leaked-password protection is disabled in Auth
- No table uses `FORCE ROW LEVEL SECURITY`. The table owner and `service_role` bypass RLS by
  design, so service-role keys must stay server-side.

**Not done: behavioural tests on a real server.** This machine has no PostgreSQL, the Docker
engine is stopped, and the host has 0.2 GB free RAM. `scripts/rc1/local-postgres-acceptance.sh`
does the following on a socket-only throwaway cluster, never production:
- installs PG16 and pgvector from the Ubuntu archive (sudo)
- shims the Supabase roles and `auth.uid()`
- replays all 13 migrations
- runs `scripts/rc1/postgres-acceptance.sql` in a rolled-back transaction. It checks anon
  RPC denial, pinned search paths, RLS coverage, a two-tenant cross-read and cross-spend,
  and negative quota deltas.

**The script itself has not been run.** Concurrency, replay, device-revocation and
capsule-expiry cases are not written yet.

## 5. BLKR-02 Android / BLKR-03 local AI: findings

- **Device is connected now:** `SM-F971U1` (`RFGLA2L296N`), over USB and wireless ADB.
- **JDK/SDK already exist on Windows:** Android Studio JBR 25.0.4.1, SDK with android-36,
  build-tools 36.0.0. Nothing needs to be installed.
- **No Gradle cache exists** on either side, so the first build downloads Gradle 9.1.0 and
  the AGP 9.0.1 and Kotlin 2.3.20 dependency graph. `scripts/rc1/android-build.ps1` mirrors
  sources to `%USERPROFILE%\src\osiris-android-build`, runs unit tests plus `assembleDebug`,
  and writes `APK-SHA256SUMS.txt`. It does not install anything on the device and does not
  touch signing.
- **Not done: physical round trip and keyboard instrumentation.** They need a built APK,
  installation on the phone (owner-gated), and Termux sshd on the device.
- **16 GB for WSL is impossible on this host:** total RAM is **15.4 GB**. With
  `memory=14GB`, Windows had 0.2 GB free. The GPU model belongs in the Windows Ollama
  process, so WSL should shrink.
- **Ollama is reachable from WSL (update 2026-12-05).** A WSL snap install (`ollama` 0.40.2,
  service `ollama.listener`, autostarts) serves `127.0.0.1:11434` with the RTX 5070 Ti (12 GB)
  visible. The Windows install (0.40.19) is separate and not needed by osiris-cli. The default
  model set is being pulled: `gemma3:1b`, `gemma3:4b`, `qwen2.5-coder:7b`, `qwen3:8b`, `mistral:7b`,
  `nemotron-mini:4b`, `llama3.2:3b`, `codestral:22b`.
  - osiris-cli now starts `ollama serve` on console start if a loopback endpoint is down, and
    pulls any missing default model in one detached background process
    (`osiris_cli/ollama_bootstrap.py`; `OSIRIS_OLLAMA_AUTOSTART=0`, `OSIRIS_OLLAMA_AUTOPULL=0`,
    `OSIRIS_OLLAMA_MODELS=a,b` to override).
  - `scripts/rc1/wsl-ollama-remediation.ps1` is now optional: only needed to shrink WSL memory or
    to share the Windows Ollama instead.

  Benchmarks and OSIRIS-VOICE-1 Step 1 wait on this.

## 6. Owner actions, in order

1. Done 2026-12-05: Ollama runs in WSL and the model set is pulling (see §5).
2. `android-build.ps1` in Windows PowerShell; send back the SHA-256 lines.
3. `bash scripts/rc1/local-postgres-acceptance.sh` (one sudo prompt).
4. Decide on the bt2t manifest drift (§2) and the `rfc8785` pin (§3).
5. Done 2026-12-05: both branches were merged to `main` on the owner's instruction.

## 7. Qualification

| Capability | Classification |
|---|---|
| Ignite mentor-state truthfulness | UNIT_TESTED (deterministic, isolated) |
| RFC 8785 capsule canonicalization | UNIT_TESTED (+ 200k differential) |
| Full CLI regression | 3,725 pass / 3 known pre-existing failures (bt2t drift) |
| Production RLS/grant posture | PRODUCTION_VERIFIED (catalog inspection only) |
| Real-PostgreSQL behavioural security | BLOCKED (no server) |
| Android APK compilation | BLOCKED (owner-run build) |
| Physical pairing / signed round trip | BLOCKED |
| Ollama + GPU runtime | IN PROGRESS (reachable in WSL; models pulling) |
| OSIRIS-VOICE-1 | UNTESTED |

Machine-readable inventory: `docs/osiris/environment-capability-matrix.json`.

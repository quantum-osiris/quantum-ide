# Phase 2 Baseline Report — `quantum-ide` (`feat/workbench-pipeline`)

- **Captured at (UTC):** `2026-11-30T07:30:00Z`
- **Repository:** `/home/osiris/src/quantum-osiris/quantum-ide`
- **Branch:** `feat/workbench-pipeline`
- **Starting HEAD (Phase 1 Commit):** `f712d050b1fae280ab8e72eb0b63c4fb9cd3ba1e` (`feat(phase1): workbench IA, diff view, deterministic passes, worker sim, decision matrix`)
- **Pre-Phase 1 Base Commit:** `7c593bbb4d177065819d7fa0d609bf26de118a12`

## 1. Toolchain & Environment Inventory

| Tool / Runtime | Resolved Version | Notes |
| --- | --- | --- |
| Node.js | `v22.23.5` | Matches `package.json` `engines.node >=22 <23` |
| pnpm (via Corepack) | `10.34.9` | Activated via `corepack prepare pnpm@10.34.9 --activate` in `/home/osiris/.local/bin` |
| Python (system) | `3.14.4` (`/usr/bin/python3`) | Standard library tests (`osiris/tests`) |
| Python (OSIRIS venv) | `3.14.4` (`/home/osiris/.venvs/osiris/bin/python`) | Includes `dnalang 0.4.0`, `qiskit 2.6.2`, `qiskit_aer 0.18.4` |
| Chromium (Playwright) | `@playwright/test 1.65.1` (`chromium-1140`) | Run with `LD_LIBRARY_PATH=/tmp/pw-libs/usr/lib/x86_64-linux-gnu` |

### Sibling Repositories Inspected (Read-Only)
- `/home/osiris/src/quantum-osiris/dnalang-core` — commit `90b68053959f4e31627e746facc5dbde68c32e14` (`main`)
- `/home/osiris/src/quantum-osiris/osiris-cli` — commit `6289df1f3f5e6b12c1c08bfa04dcdb71e8796e3e` (`chore/root-tidy`, version `6.2.5`). Confirmed that `osiris-cli` currently defines retrieval evidence capsules (`osiris_cli/retrieval/evidence.py`) and department routing (`osiris_cli/orchestration_departments.py`), and does **not** yet implement a top-level `osiris run --capsule <sha256_id>` execution subcommand. Per user direction, `quantum-ide` Phase 2 ships `docs/osiris-cli-capsule-spec.md`, `lib/osiris/capsule.ts`, and the reference handler `worker/osiris_capsule_handler.py`.

### Dirty Paths Preserved Out of Commits
```text
 M .gitignore
?? .agents/
?? .claude/
?? skills-lock.json
```
`.env.local` is present on disk and was neither read, printed, nor modified.

---

## 2. Baseline Command Execution Results

| Check | Command | Exit Code | Result Summary |
| --- | --- | --- | --- |
| Install (frozen) | `pnpm install --frozen-lockfile` | `0` | Lockfile up to date, 0 packages changed |
| Node test suite | `pnpm test` | `0` | `365 passed, 0 failed, 0 skipped` |
| Planner unit tests | `python3 -B -m unittest discover -s osiris/tests` | `0` | `Ran 23 tests in 0.008s — OK` |
| Worker unit tests | `/home/osiris/.venvs/osiris/bin/python -B -m unittest discover -s worker -p 'test_*.py'` | `0` | `Ran 28 tests in 6.317s — OK` |
| ESLint | `pnpm run lint` | `0` | `0 errors, 163 pre-existing warnings` |
| TypeScript | `pnpm exec tsc --noEmit` | `0` | Clean (`0` type errors) |
| Production build | `pnpm run build` | `0` | Next.js 15.5.12 production build succeeded |

---

## 3. Legacy v1 Bell Receipt Reproduction (`bell-2q` / `bell_state.dna`)

Before introducing RFC 8785 (JCS) Evidence Receipt v2 (`osiris.evidence-receipt.v2`), we replayed `simulateSource` on `bell-2q` (`bell_state.dna`) using `dna-lang-ts-statevector/1.0`, `shots = 1024`, `depolarizing = 0`, `dephasing = 0`, `readout = 0`, `timestamp = "2026-11-30T00:00:00.000Z"`:

### Seed `42` (Reference Fixture)
- **Counts (canonical sorted order `"00"`, `"11"`):** `{"00": 494, "11": 530}` (raw engine map insertion order: `{"11": 530, "00": 494}`)
- **`source_sha256`:** `9f9c2d93bdcdab0e8532a1021992d0d98d13ea950f2b909a4951e3670c646151`
- **`qasm_sha256`:** `d968a17773b836bfcab2ce5eebf273c94697438547217c362f734c9c94bb0ffa`
- **`output_sha256`:** `bb6158efeec83f680a220036ff9fb59b889e6172094854f5951c65ea4474f5e1`
- **`receipt_sha256` (legacy v1):** `174437a509c496cc80541f1e99b5413cf19e4717abc8bd0dbe907ab0ec57ec9f`

### Seed `20261121` (Legacy UI Default before Phase 2)
- **Counts:** `{"00": 519, "11": 505}`
- **`output_sha256`:** `ad9b79b42365a6777a2b0dc8131a5731d719b77ffb3a32181da4637d5186e983`
- **Finding:** Prior to Phase 2, `components/workbench/osiris-ide-workbench.tsx` passed `seed: 20261121` on initial mount (`useMemo`) and omitted `seed` on manual `Run in browser` clicks (causing `simulateSource` to fall back to `seed = 42` in `engine.ts`). Phase 2 unifies the default deterministic seed to `42` across initial mount, `Run in browser`, and the user-configurable seed control while preserving v1 receipt verification for historical artifacts.

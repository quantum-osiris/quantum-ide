# [DRAFT PR] Phase 1 — UI/UX, Information Architecture, Diff View, Adaptive QEC & Offline Decision Matrix

> Historical snapshot. References below to Quantinuum, Nexus and Helios describe earlier designs or retired options. Quantum Agent Lab has no approved integration and provides no access to these services.

**Branch:** `feat/workbench-pipeline` → `main`
**Status:** Draft (Phase 1 complete; stopping for review before Phase 2)

---

## Summary of Phase 1 Changes

1. **Four-Anchor Primary Navigation & Utility Cluster (`components/layout/osiris-top-nav.tsx`, `hooks/use-focus-trap.ts`):**
   - Consolidated `PRIMARY_NAV_ITEMS` to the four primary anchors: **Workbench** (`/`), **Benchmarks** (`/ide-platform/terminal`), **Verify & Ledger** (`/verify`), and **Consulting & Pilots** (`/consulting`).
   - Preserved secondary routes (`Templates & Marketplace`, `GitHub & Zenodo Integrations`, `QCCD / Nexus Console`, `Settings`, `Sign In / Workspace`) in `UTILITY_NAV_ITEMS` and the responsive menu so zero destinations are lost.
   - Added a keyboard focus trap (`useFocusTrap`) and `Escape`-to-close with focus restoration on the mobile/compact navigation dialog (`#site-menu[role="dialog"][aria-modal="true"]`).

2. **Dismissible "How it works" Drawer & Above-the-Fold Layout (`components/workbench/how-it-works-drawer.tsx`, `lib/workbench/how-it-works-storage.ts`, `components/workbench/osiris-ide-workbench.tsx`):**
   - Collapsed the 3-step guest onboarding banner into a WAI-ARIA disclosure drawer (`HowItWorksDrawer`) with an always-available `"How it works"` reopen button and `Escape`-to-close.
   - Auto-collapses once on the user's first editor interaction (typing, compiling, running, or opening the diff view).
   - Migrates and preserves the legacy `localStorage` key (`qal.onboarding.dismissed.v1`) alongside `qal.howitworks.v2`.
   - Moves the editor, circuit diagram, and measurement histogram significantly higher above the fold (on a `1280×800` viewport, once collapsed: editor top moves from `415px → 213px`, circuit SVG top from `751px → 497px`, and measurement histogram top from `1010px → 754px`).

3. **Side-by-Side DNA-Lang ↔ OpenQASM 3.0 Diff View (`components/workbench/dna-qasm-diff-view.tsx`, `lib/quantum/line-map.ts`):**
   - Built `buildLineMap` directly from the real `compileSource` lowering output and `CompiledGate.line` (zero text-similarity guessing).
   - Synchronized scrolling and interactive bidirectional line highlighting (hover/focus/click on a DNA-Lang gene statement highlights every lowered OpenQASM 3.0 line produced across its `genome` invocations, and vice versa). Surfaces compiler diagnostics honestly if lowering fails.

4. **"DNA-Lang Adaptive QEC" Starter Circuit, Real Optimization Passes & Equivalence Checker (`lib/quantum/adaptive-qec.ts`, `lib/quantum/optimizer.ts`, `lib/quantum/equivalence.ts`, `lib/quantum/circuit-ops.ts`, `components/workbench/pass-search-panel.tsx`):**
   - Placed **DNA-Lang Adaptive QEC** (`adaptive_qec.dna`, 5Q bit-flip repetition code with Toffoli syndrome-dependent correction) first in `STARTER_CIRCUITS`, followed by `5Q Repetition Syndrome Check (All-to-All)`.
   - Added `AdaptiveQecPanel` demonstrating syndrome-dependent recovery on the injected X error on `q[1]` (`syndrome = 11`, `100%` data recovery to `|000⟩`) alongside its matched no-error control (`syndrome = 00`, `100%` data recovery to `|000⟩`).
   - Implemented three deterministic, unitary-preserving compiler passes (`cancel-inverses`, `fuse-rotations`, `commute-schedule`) and a seeded genetic search over pass orderings (`searchPassOrderings`, Mulberry32 PRNG, `fitness = 10·N2q + 20·N3q + depth + 0.01·Nops`).
   - Added `checkEquivalence` (exact $2^n$ unitary comparison up to global phase for $n \le 8$, $|0\dots0\rangle$ statevector comparison for $9 \le n \le 12$). On `DNA-Lang Adaptive QEC`, the pass search reduces measured depth `23 → 15` and operations `31 → 27` with `EQUIVALENT` unitary verification ($\max |\Delta U| = 2.22 \times 10^{-16}$).

5. **Web Worker Simulation (`lib/quantum/sim-protocol.ts`, `lib/quantum/sim.worker.ts`, `lib/quantum/sim-client.ts`):**
   - Moved browser circuit simulation and Decision Matrix evaluation into a shared module Web Worker running the existing TypeScript engine, labelled `"Web Worker (TypeScript)"`, with automatic fallback to `"UI thread (TypeScript fallback)"`.
   - Zero occurrences of `"WebAssembly"` in UI or docs.

6. **Offline Decision Matrix & Centralized Assumptions Config (`lib/config/backend-assumptions.ts`, `lib/quantum/routing.ts`, `lib/quantum/decision-matrix.ts`, `components/workbench/decision-matrix.tsx`, `components/workbench/benchmark-matrix.tsx`, `components/workbench/evidence-badge.tsx`):**
   - Compares **Statevector (ideal)**, **IBM Heron r2 (heavy-hex)**, and **QCCD trapped-ion (all-to-all)** client-side and 100% offline on identical source and shots.
   - Moves all error rates, decompositions, surface-code parameters, and pricing presets into `lib/config/backend-assumptions.ts` with `asOf: "2026-11-30"`, units, source citations, and `TODO(owner)`.
   - Implements deterministic greedy BFS SWAP-insertion routing (`lib/quantum/routing.ts`) on a 32-qubit heavy-hex coupling patch, clearly labeled `ESTIMATED` (not a vendor transpiler).
   - Labels every cell `MEASURED`, `MODELED`, `ESTIMATED`, `UNAVAILABLE`, or `N/A`, provides expandable per-row formula/parameter/source assumptions, and exports CSV client-side. Keeps `/api/osiris/benchmarks` as an optional signed-in organization ledger persistence path.

7. **Single-Source Company Configuration (`content/company.ts`, `components/layout/site-footer.tsx`, `app/consulting/page.tsx`, `lib/brand/config.ts`):**
   - Created `content/company.ts` with `Agile Defense Systems LLC`, `861 Corporate Dr.`, `Lexington, KY 40503, USA`, `CAGE 9HUP5`, contact details, and `TODO(owner): confirm before launch`.

---

## Coupled Test Updates (Decision 5)

| Test File | Old Assertion | New Assertion | Reason |
| --- | --- | --- | --- |
| `tests/sprint6-ux-overhaul.test.mjs` | `assert.match(wb, /Build, simulate, and verify quantum programs with OSIRIS AI\./)` | `assert.match(wb, /<HowItWorksDrawer/)` and `assert.match(read("components/workbench/how-it-works-drawer.tsx"), /Build, simulate, and verify quantum programs with OSIRIS AI\./)` | The onboarding headline moved from `osiris-ide-workbench.tsx` into `how-it-works-drawer.tsx` when collapsing the banner into the `HowItWorksDrawer` component. |
| `tests/consulting-and-helios-showcase.test.mjs` | Raw string matches in `app/consulting/page.tsx` for `devin@quantumosiris.com`, `(859) 513-2080`, `+18595132080`, and `assert.match(nav, /href="\/consulting"/)` | Checks `from "@/content/company"`, `COMPANY.contactEmail/Phone*` in `app/consulting/page.tsx`, checks actual values on `COMPANY` (`content/company.ts`), and matches `href:\s*"\/consulting"\|href="\/consulting"` in `osiris-top-nav.tsx` | Contact details now come from single-source `content/company.ts` (Decision 9), and `/consulting` is now a primary anchor in `PRIMARY_NAV_ITEMS` (Decision 10). |
| `tests/site-audit-remediation.test.mjs` | Checked literal `"861 Corporate Dr."`, `"Lexington, KY 40503"`, `"9HUP5"`, `"DEFAULT_BRAND_CONFIG.organization"` inside raw `site-footer.tsx` | Checks `site-footer.tsx` imports `from "@/content/company"` and verifies `"861 Corporate Dr."`, `"Lexington, KY 40503"`, `"9HUP5"`, `"Agile Defense Systems LLC"` in `content/company.ts` | Footer legal entity fields now come from single-source `content/company.ts` (Decision 9). |

---

## Dependency & Lockfile Diff (Decision 2)

Added `@playwright/test@^1.65.1` as a `devDependency` (`package.json` + `pnpm-lock.yaml`):
- `+ @playwright/test@1.65.1`
- `+ playwright@1.65.1`
- `+ playwright-core@1.65.1`

---

## Quality Gates vs. Baseline (`docs/baseline-phase1.md`)

- **`pnpm lint`**: `0 errors, 163 warnings` (Baseline: `0 errors, 163 warnings` — zero new warnings or errors).
- **`pnpm exec tsc --noEmit`**: `exit 0` (zero type errors).
- **`pnpm test`**: `365 tests | 365 pass | 0 fail | 0 skipped` (Baseline: `356 tests | 356 pass | 0 fail`).
- **`pnpm test:planner`**: `Ran 23 tests in 0.111s — OK` (Baseline: `23 tests — OK`).
- **`pnpm build`**: `exit 0` (73 static pages + dynamic routes built cleanly).
- **Playwright smoke, offline, accessibility & 12Q worker benchmark (`scripts/phase1-playwright-smoke.mjs`)**: `exit 0`.
  - Above-the-fold at `1280×800`: Editor top `415px (baseline) → 389px (drawer open) → 213px (drawer collapsed)`; Circuit SVG top `751px → 673px → 497px`; Measurement Histogram top `1010px → 930px → 754px`.
  - 12-qubit GHZ in `Web Worker (TypeScript)` (offline Chromium): ideal `1,024` shots = `3 ms` compute (`108 ms` wall); Heron r2 noisy `256` trajectories = `26 ms` compute (`71 ms` wall); Heron r2 noisy `1,024` trajectories = `104 ms` compute (`144 ms` wall).

---

## Not Verified / Deferred to Phase 2 & Phase 3

- **Not verified in Phase 1:**
  - `worker/test_osiris_cli_worker.py` (requires `dnalang-core` Python package, which is not installed in `/usr/bin/python3`).
  - Independent verification of `Agile Defense Systems LLC` CAGE `9HUP5` and street address against SAM.gov (marked `TODO(owner): confirm before launch` in `content/company.ts`).
  - Vendor-calibrated hardware error rates and pricing in `lib/config/backend-assumptions.ts` (currently carries over the repository's illustrative presets with `TODO(owner)`).
- **Deferred per Phase 1 scope decisions (Phase 2 & Phase 3 not yet approved):**
  - WebAssembly (`.wasm`) simulator kernel (Phase 2 will decide based on the 12-qubit TypeScript Web Worker timings above: `3 ms` ideal / `104 ms` for 1,024 noisy trajectories).
  - Browser-to-CLI capsule modal (`osiris run --capsule <sha256_id>`), loopback bridge (`127.0.0.1`), and `docs/osiris-cli-capsule-spec.md`.
  - Fourth output tab (`Evidence Receipt (RFC 8785)`), JCS canonicalizer, and RFC 8785 test vectors.
  - Offline/unauthenticated Copilot AST/compiler tool-calling loop.
  - Lead capture modal/table (`Export Verified Benchmark PDF` / `Request Hardware Pilot`), Phase 3 `/consulting` engagement tiers, and `/r/<hash>` permalinks + OpenGraph image route.

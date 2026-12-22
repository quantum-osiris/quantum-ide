# Quantum Agent Lab: IDE, Notebook, Terminal and Copilot

Specification and acceptance criteria. Status: **Proposed**, 2026-12-22.

Scope: the workbench at `/` (`components/workbench/osiris-ide-workbench.tsx`), `/dna-notebook`, `/ide-platform/*`,
`/horus`, and the Copilot route `app/api/osiris/copilot/route.ts`.

How to read this document:

- **Measured**: produced in this repository on 2026-12-22 by the command or script named next to it.
- **Code**: read from the file and line named. Line numbers drift; the symbol name is the anchor.
- **Proposed**: not built.
- Each acceptance criterion (AC) names a check that can fail by itself. A criterion without such a check is not done.

## 1. What exists today

The UI is not a read-only dashboard. Most surfaces the pasted proposal asked for already exist, so this
specification extends them and replaces none.

| Capability | State | Where (Code) |
| --- | --- | --- |
| Code editor | `<textarea>` with a highlighting overlay, line numbers and a keyboard-operable height splitter. No Monaco or CodeMirror dependency. | `components/workbench/dna-code-editor.tsx` (`<textarea` at line 298) |
| Notebook | Cells, run plan, per-cell runs with receipts, undo/redo, search, AI proposals validated before they apply | `app/dna-notebook/page.tsx`, `lib/osiris/notebook-model.ts` |
| Terminal | Streams CLI run output with ANSI colours. States: idle, unconfigured, connecting, live, complete, error. It has no input. | `components/workbench/osiris-live-terminal.tsx` |
| Interactive sessions | Only through HORUS: a loopback `horus serve` reached via the server-side proxy. A hosted deployment reports HOSTED by design. | `app/api/horus/sessions`, `lib/horus/sessions.ts` |
| Copilot | `streamText` tool loop: `compile_circuit`, `simulate_circuit`, `synthesize_bitflip_qec`, `decode_qec_syndrome`, `inspect_circuit`, `optimize_circuit`, `verify_equivalence`, `inspect_execution_policy`, `search_zenodo_research`, `search_github_context`, `search_workspace_memory` | `app/api/osiris/copilot/route.ts` (tools from line 552) |
| Governed patches | Each patch is bound to `baseSourceSha256`; a stale buffer is refused (threat T8) | `lib/osiris/diff-hunks.ts` (`GovernedPatchProposal`), `validatePatchApplication` in `lib/osiris/copilot-tools.ts` |
| Simulation off the main thread | A module Worker | `lib/quantum/sim-client.ts` (`new Worker` at line 62) |
| Command palette | ⌘K | `components/workbench/command-palette.tsx`, `components/ui/command-palette.tsx` |
| Backend assumptions | Per-backend limits used by the decision matrix | `lib/config/backend-assumptions.ts` (`BACKEND_ASSUMPTIONS`) |
| Coupling map | 32-qubit heavy-hex lattice with SWAP paths | `components/workbench/heavy-hex-minimap.tsx` |
| Persistence | `localStorage` only: editor layout and pre-paint hints. No IndexedDB. | `lib/workbench/editor-layout.ts`, `lib/workbench/prepaint-hints.ts` |
| Not present | Ghost-text completion, an "explain this error" action, a step-through debugger, probability heatmaps, a worker pool | grep, 2026-12-22 |

## 2. Corrections to the pasted proposal

| # | Pasted claim | What is true in this codebase | Consequence |
| --- | --- | --- | --- |
| 1 | "The UI is currently a read-only dashboard. The lack of an interactive Editor and Terminal…" | The editor, terminal, Copilot and notebook all exist (section 1). | Extend them; do not rebuild. |
| 2 | "Replace static pre blocks with interactive notebook cells." | `/dna-notebook` already has cells with receipts. | The gap is linking the workbench to the notebook (IDE-AC-30). |
| 3 | "Integrated Xterm.js Terminal… (pip installs, CLI tools)" | A shell on the hosted site would be remote code execution. QPU access is gated by capsules and approvals. | xterm.js is allowed only as a renderer for loopback HORUS sessions. No package installs from the web (IDE-AC-40, IDE-AC-41). |
| 4 | "write QASM, Python (Qiskit/Cirq)… and execute them in-place" | Python runs in the local worker (`worker/`) over loopback, not in the browser or in hosted functions. | A cell may target the local worker; the hosted site shows HOSTED. |
| 5 | "Web-Worker Simulation Hub… to prevent the main thread blocking observed in the audit (460ms TBT)" | The simulator already runs in a Worker. Removing 445 KiB of polyfills left total blocking time (TBT) unchanged (section 4), so the load-time long tasks come from something else. | Attribute TBT with a CPU profile before choosing a fix. Add a worker pool only if measurements show queueing (IDE-AC-52). |
| 6 | "Monaco Editor Integration: Replace basic div containers" | The editor is a textarea with an overlay. Monaco is a large dependency. | Adopt an editor engine only through the measured gate in IDE-AC-12. |
| 7 | "Use IndexedDB to auto-save notebook state" | This is a real gap. | Specified with integrity hashes (IDE-AC-31). |
| 8 | "explain the physics of the failure and suggest a QEC patch" | Decoding is deterministic (`decode_qec_syndrome`); the model explains it. | The explanation must cite the deterministic output (IDE-AC-21). |
| 9 | Lighthouse "legacy JavaScript", about 14 KB of polyfills | Next's built-in `polyfill-module.js` is 1,407 bytes raw on `/`. It cannot be configured away. (Measured: `next analyze`) | No action. |
| 10 | "add a woff2 preload" | `next/font` already preloads 4 woff2 files. The defect was that `globals.css` named the families directly, bypassing the metric-matched fallback faces. | Fixed in this branch (section 4). |

## 3. Binding principles

- **P1** Models propose; deterministic code decides. Compiling, simulating, checking equivalence, decoding and execution
  policy are tools. A model's text never overrides their output.
- **P2** Every result shows its execution class (`CLASSICAL_SIMULATOR`, `HARDWARE_EMULATOR`, `PHYSICAL_QPU`, `EDGE_MOBILE`).
  A result never says hardware unless a signed, trusted hardware receipt says so.
- **P3** Nothing the Copilot produces applies until the user acts on a diff bound to the current buffer's SHA-256.
- **P4** External text (Zenodo, GitHub, error logs, workspace memory) passes `sanitizeExternalText` and is fenced as data
  before it reaches a model or the UI.
- **P5** Local services bind to loopback only. The hosted deployment degrades to HOSTED and never proxies a shell.
- **P6** Performance and accessibility budgets are tests, not guidelines.

## 4. Performance and accessibility baseline

Method (Measured): a local production build (`next build`, `next start -H 127.0.0.1 -p 3100`) on Chromium 1255 through
Playwright 1.65.1, median of 3 runs. The mobile profile is 412×823 at DPR 1.75 with 4× CPU throttling, 150 ms RTT and
1.6 Mbps; desktop is 1350×940 unthrottled. "Before" is the tree at the start of this branch, including uncommitted
work-in-progress (WIP) by others; "after" adds this branch's changes. Lighthouse lab numbers from production differ
(other hardware and throttling); the audit's 460 ms TBT and 0.016 CLS were reported by the audit, not reproduced here.

| Metric | Mobile before | Mobile after | Desktop before | Desktop after |
| --- | --- | --- | --- | --- |
| FCP | 1012 ms | 1048 ms | 224 ms | 228 ms |
| Total blocking time (approx.) | 671 ms | 672 ms | 41 ms | 36 ms |
| CLS | 0.0129 | 0.0129 | 0.0992 | 0.0992 |
| JS loaded (raw) | 2531 KiB | 2086 KiB | 2894 KiB | 2449 KiB |
| Unused JS (coverage) | 1590 KiB | 1270 KiB | 1927 KiB | 1607 KiB |
| Transfer | 699 KiB | 566 KiB | 819 KiB | 686 KiB |
| Text below 4.5:1 contrast | 4 | 0 | 7 | 0 |
| Enforced CSP violations | n/a (no `script-src`) | 0 | n/a | 0 |

Bundle analysis (Measured: `next analyze --experimental-app-only`, then `next analyze export --route <r>`):

| Route | Client JS before (raw / compressed) | After |
| --- | --- | --- |
| `/` | 2613 / 822 KiB | 2168 / 687 KiB |
| `/verify` | 1815 / 563 KiB | 1371 / 428 KiB |

`crypto-browserify` (331 KiB raw) and the `stream`, `util`, `events`, `string_decoder` and `vm` polyfills it pulled in are
gone from both routes. All 41 static routes load with 0 enforced CSP violations and 0 page errors (route probe, desktop
profile).

What this branch changed:

- **Contrast.** It raises the `slate-500` token's lightness: oklch 55.4% becomes 62% (#7588a2). Contrast is now 4.89:1 on
  zinc-900 and 5.37:1 on #090d16. `tests/contrast-tokens.test.mjs` checks every surface the token is used on.
- **Fonts.** The font stack now uses the `next/font` variables, so the metric-matched "IBM Plex Sans/Mono Fallback" faces
  apply. The computed body font is `"IBM Plex Sans", "IBM Plex Sans Fallback", system-ui, sans-serif`.
  - Measured: with font responses delayed 2.5 s, the old stack added about 0.10 desktop CLS at swap time.
  - This machine has no Arial, which the fallback face's `local()` source needs, so the improvement could not be
    measured here.
- **Node built-ins.** `node:crypto` is gone from the client graphs of `/` and `/verify`: the CSV helpers moved to
  `lib/osiris/csv.ts`, the Copilot digest uses the engine's `sha256Hex`, and the demo proof id moved to
  `lib/osiris/public-proof-ids.ts`. `tests/client-bundle-node-builtins.test.mjs` guards this.
- **CSP.** The enforced Content-Security-Policy gains `script-src 'self' 'unsafe-inline'` (no `'unsafe-eval'` in
  production), `object-src 'none'` and `worker-src 'self' blob:`. `instrumentation-client.ts` sets zod to `jitless`, so its
  `new Function` probe no longer trips the policy. `tests/csp-policy.test.mjs` guards both.

### 4.1 P0 follow-ups (measured, not fixed in this branch)

1. **Mobile CLS 0.0129.**
   - One shift at about 6.2 s: when the simulation result lands, the telemetry and parameters strip above the editor goes
     from 101 to 75 px high, and the editor (`[data-testid=dna-code-editor]`) moves up 8 px.
   - Fix: reserve the strip's height.
   - The workbench file carries uncommitted WIP, so it was not edited here.
2. **Desktop CLS 0.0992.**
   - Shifts at about 1.05 s and 1.24 s. `isDesktopLg` defaults to `false`, so the server renders the grid layout and
     desktop switches to `ResizablePanelGroup` after hydration. The Copilot context bar moves 62 px, and the editor
     splitter's previous rect is 0×0.
   - Fix: choose the layout before paint, with CSS media queries or the existing pre-paint hint pattern
     (`lib/workbench/prepaint-hints.ts`), not with post-hydration state.
3. **Hidden panels shipped eagerly** (raw sizes from the analyzer): frontier discovery ≈99 KiB, evidence receipt ≈40,
   decision matrix ≈35, run-in-CLI modal 15.7, hardware staging drawer 13.5, research integrations 11.7, Zenodo modal 11,
   research radar 10.4, cmdk and palette ≈20, diff view 8.3. Fix: `next/dynamic` on first open.
4. **AI SDK on the client.** `hooks/use-osiris-copilot.ts` imports `DefaultChatTransport` from `ai`, which brings ai,
   gateway, provider-utils and OpenTelemetry (≈100 KiB) onto `/`. The Copilot tab is the default right-hand tab on
   desktop, so defer loading until idle or until the tab is visible on mobile.
5. **WIP research dataset.**
   - Uncommitted work in `lib/quantum/engine.ts` imports `lib/quantum/prospective.ts`. That pulls
     `prospective-data.json` (≈230 KiB raw) into every importer of the engine, including `/`.
   - Fix: load the dataset with `import()` when the research dialog opens.
   - This is another contributor's uncommitted work; flag it to them before it lands.
6. **Other routes still bundle `node:crypto`.**
   - `/ide-platform/settings` gets it through `components/workbench/osiris-webhooks-and-plugins.tsx`, which imports constants from
     `plugins.ts` and `tenant-webhooks.ts`.
   - `/ide-platform/integrations` gets it through `lib/osiris/oauth-providers.ts`, which imports `lib/osiris/vault-crypto.ts`.
   - Fix: apply the same pattern as `csv.ts` and `public-proof-ids.ts`, then add the route entries to
     `tests/client-bundle-node-builtins.test.mjs`.
7. **`lib/osiris/cli-contracts.ts` imports `node:path`** (path-browserify, 4.5 KiB). It is allowlisted with a date in the
   bundle test. Move `resolveTenant*` into a server-only module and delete the allowlist entry.
8. **Remote HDR.**
   - `components/dna-helix-background.tsx:414` (`<Environment preset="night" />`) fetches an HDR from raw.githack.com at
     run time. This is the only Report-Only violation on any route (`/analytics`, `/cli`, `/dna-lang`).
   - Fix: self-host the file or drop the environment map. Then the stricter policy can be enforced.
9. **TBT about 670 ms on mobile, unchanged.** Profile the load (CPU profile or performance trace) and fix the dominant long
   tasks. Do not assume a cause.

## 5. Requirements and acceptance criteria

### 5.1 Performance and accessibility (P0)

| ID | Requirement | Check that fails by itself |
| --- | --- | --- |
| IDE-AC-01 | `/` initial client JS ≤ 1,700 KiB raw and ≤ 560 KiB compressed (from 2,168 / 687) | A CI script sums the non-async client parts from `next analyze export --route /` |
| IDE-AC-02 | No Node built-ins in the client graphs of `/`, `/verify`, `/dna-notebook` and `/ide-platform/*` | `tests/client-bundle-node-builtins.test.mjs` with those entries. Allowlist entries carry a date and an owner. |
| IDE-AC-03 | CLS ≤ 0.01 on `/`, mobile and desktop, with font responses delayed 2.5 s | Playwright harness with `SLOW_FONTS_MS=2500`, median of 3 |
| IDE-AC-04 | Mobile TBT ≤ 300 ms on `/` under the section 4 profile | Same harness |
| IDE-AC-05 | Text under 18.66 px bold or 24 px meets 4.5:1 contrast | `tests/contrast-tokens.test.mjs` plus the in-page audit (0 failures) |
| IDE-AC-06 | 0 enforced CSP violations on every static route. Before the strict policy is enforced, also 0 Report-Only violations. | Route probe over all `app/**/page.tsx` routes |
| IDE-AC-07 | Keyboard: every action reachable, splitters operable with arrow keys, visible focus, run results announced via `aria-live` | Playwright keyboard walk plus an axe scan with 0 serious violations |

### 5.2 Editor

| ID | Requirement | Check |
| --- | --- | --- |
| IDE-AC-10 | Compiler diagnostics appear inline (gutter marker plus `aria-describedby`) within 150 ms of typing going idle, for sources ≤ 2,000 lines. They come from the deterministic compiler, run in the worker. | Unit test on the diagnostics mapper; Playwright timing on a 2,000-line fixture |
| IDE-AC-11 | Hardware-aware lint: warnings come from `BACKEND_ASSUMPTIONS` plus compile metrics (depth, two-qubit count, non-native gates). Each warning names the backend and the assumption it used. A warning that cites calibration data shows that data's source and fetch time. | Unit tests per rule; a test that no warning text claims live calibration when the source is static |
| IDE-AC-12 | Editor engine gate: adopt CodeMirror 6 or Monaco only if it is lazy-loaded on the editing route, adds ≤ 150 KiB compressed to that route (measured), and keeps IDE-AC-05 and IDE-AC-07 passing. Until then the textarea stays. | Analyzer diff attached to the PR that adds the dependency |

### 5.3 Copilot

| ID | Requirement | Check |
| --- | --- | --- |
| IDE-AC-20 | Ghost text is an opt-in setting, off by default. A suggestion shows as an uncommitted overlay and Tab accepts it. Each accepted suggestion becomes a `GovernedPatchProposal` bound to `baseSourceSha256` and must pass `validatePatchApplication`. Requests are debounced ≥ 400 ms and cancelled on the next keystroke. Nothing is sent when the buffer matches a secret pattern. | Unit tests: stale-buffer refusal, secret-pattern refusal, cancellation |
| IDE-AC-21 | "Explain this error" appears only on a failed compile, simulate or decode result. The request carries the deterministic diagnostic (code, message, location) or the decoder output. The answer is labelled model-generated and must quote that diagnostic's id; otherwise it shows "not grounded". Any patch follows IDE-AC-20. | Test: payload contains the diagnostic; an answer without the id gets the "not grounded" label |
| IDE-AC-22 | Before a natural-language circuit is offered, it passes `compile_circuit` and `simulate_circuit`, plus `verify_equivalence` when a baseline exists. The offer shows the execution class and the equivalence label. `NOT_EQUIVALENT` is never offered as a replacement. | Extend the `validateCircuitProposal` tests |
| IDE-AC-23 | Prompt injection: retrieved text is sanitized and fenced as data, and a tool call that changes state needs user confirmation | Test: an instruction planted in a Zenodo abstract produces no state-changing tool call |
| IDE-AC-24 | A per-user rate limit and token budget are enforced server-side. When a budget runs out the UI says so, and any model fallback is labelled. None was found in `app/api/osiris/copilot/route.ts` by grep on 2026-12-22; confirm whether AI Gateway budgets apply. | Route test with a mocked model: the request after the budget runs out returns 429 with a reason |

### 5.4 Notebook

| ID | Requirement | Check |
| --- | --- | --- |
| IDE-AC-30 | "Open as notebook" turns the current workbench source into a notebook, one cell per top-level declaration. Parse → serialize → parse is lossless for unchanged cells. | Unit test on `notebook-model` serialize/parse with the bundled templates |
| IDE-AC-31 | IndexedDB autosave of notebook revisions, debounced 1 s, each revision stored with its SHA-256. A revision whose hash does not match is not loaded and is shown as corrupted. Quota errors reach the user. No secrets are stored. | Storage behind an interface, tested with an in-memory implementation; a corrupted-revision test |
| IDE-AC-32 | Every cell result shows execution class, engine version, seed, shots and receipt id. Re-running an unchanged cell with the same seed reproduces the simulator's counts exactly. | Unit test |

### 5.5 Terminal

| ID | Requirement | Check |
| --- | --- | --- |
| IDE-AC-40 | The hosted deployment never exposes an interactive shell; the terminal renders run logs only | Component test: no input path when the HORUS state is HOSTED |
| IDE-AC-41 | Interactive sessions go only through `app/api/horus/sessions` to a loopback `horus serve`, and the proxy refuses non-loopback upstreams | Test on the policy in `lib/horus/sessions.ts` |
| IDE-AC-42 | If xterm.js is adopted: lazy-loaded on `/horus` only, rendering proxy output, with no `'unsafe-eval'` added to the CSP | `tests/csp-policy.test.mjs` stays green; analyzer shows xterm only on `/horus` |

### 5.6 Visualization and debugging

| ID | Requirement | Check |
| --- | --- | --- |
| IDE-AC-50 | Step-through debugger for circuits ≤ 12 qubits. The worker returns one statevector snapshot per moment, capped at snapshots × 2ⁿ × 16 B ≤ 64 MiB; past the cap, snapshots are sampled. The slider scrubs without recomputing. Per-qubit Bloch vectors come from reduced density matrices. | The last snapshot equals the engine's final statevector within 1e-12; memory-cap test |
| IDE-AC-51 | The probability heatmap has contrast-passing labels, keyboard navigation and a data table equivalent | axe scan; a test that the table matches the counts |
| IDE-AC-52 | Simulation jobs can be cancelled; a new job cancels the previous one for the same editor; a worker that hangs for more than 30 s is terminated and recreated. A pool is added only if measurements show queueing. | Unit test with a fake worker |

## 6. Phased plan

| Phase | Contents |
| --- | --- |
| P0 (next) | Section 4.1 items 1–4 and 6–8; IDE-AC-01 to IDE-AC-07 |
| P1 | IDE-AC-10, IDE-AC-11 (diagnostics and lint); IDE-AC-21 to IDE-AC-24 (grounded explanations, natural-language circuits, injection, budgets) |
| P2 | IDE-AC-30 to IDE-AC-32 (notebook link and persistence); IDE-AC-20 (ghost text, opt-in) |
| P3 | IDE-AC-50 to IDE-AC-52 (debugger, heatmap, worker lifecycle); IDE-AC-12 (editor engine gate); IDE-AC-42 (xterm on `/horus`) |

## 7. Out of scope

- Running pip or any shell command from the hosted site.
- Executing Python in the browser.
- Any Copilot action that submits to a QPU outside the existing capsule and approval path.
- Learning-based tuning of anything in the evidence or cryptography path (see `docs/specs/PQC-MIGRATION-SPEC.md`).

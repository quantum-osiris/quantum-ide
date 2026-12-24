# Phase 0 Audit — `quantumagentlab.com` (`quantum-ide`)

> Historical snapshot. References below to Quantinuum, Nexus and Helios describe earlier designs or retired options. Quantum Agent Lab has no approved integration and provides no access to these services.

**Branch:** `feat/workbench-pipeline` (branched from `main`, zero source-code edits)
**Audit Date:** 2026-11-30
**Scope:** Read-only repository inspection, baseline test/build verification, UI/API/schema/compiler/hashing inventory, and risk list prior to Phase 1–3 implementation.

---

## 1. Current Stack & Environment (Verified)

- **Framework:** Next.js `16.4.5` (App Router), React `19.2.0`, TypeScript `5.9.3` (`strict: true`, `ignoreBuildErrors: false`), Tailwind CSS `4.2.0` (`@tailwindcss/postcss`), ESLint `9.39.5` (`eslint-config-next 16.4.5`).
- **Package Manager declared:** `pnpm@10.34.9` (`package.json`, `pnpm-lock.yaml`).
- **UI & Visualization Libraries:** Radix UI primitives, `lucide-react`, `recharts`, `framer-motion`, `react-resizable-panels`, `three` / `@react-three/fiber` / `@react-three/drei`, `sonner`, `cmdk`.
- **AI & Validation:** Vercel AI SDK `ai@6.0.97`, `@ai-sdk/react@3.0.99`, `@ai-sdk/anthropic`, `@ai-sdk/openai`, `zod@3.25.76`.
- **Backend / Persistence:** `@supabase/ssr@0.12.7`, `@supabase/supabase-js@2.119.0`, `@neondatabase/serverless@0.10.4`.
- **Middleware / Proxy:** `proxy.ts` (`refreshWorkspaceSession` matching `/auth/*`, `/mission-control/workspace/*`, `/mission-control/developer/*`, `/ide-platform/*`, `/workspace/*`, `/api/osiris/*`).
- **Security Headers (`next.config.mjs`):** HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; form-action 'self'` (minimal CSP — no `script-src`, `worker-src`, `connect-src`, or `wasm-unsafe-eval` directives yet).
- **Local Machine Toolchain Observations (Verified):**
  - `node`: `v22.23.5` (`/usr/bin/node`, supports TypeScript type-stripping via `process.features.typescript`).
  - `python3`: `/usr/bin/python3`.
  - `pnpm`: **not found on PATH** (`corepack` and `npm` exist at `/usr/bin/corepack`, `/usr/bin/npm`).
  - `node_modules/`: **not installed** in workspace.
  - `playwright`: **not in `package.json` and not installed on PATH**.
  - `gh` (GitHub CLI): **not installed on PATH**.
  - Companion `osiris-cli` repository: **not present** in `/home/osiris/src/quantum-osiris/` (only `quantum-ide/` is mounted in this workspace). An embedded `osiris/` Python planner/TUI subdirectory and `worker/osiris_cli_worker.py` exist inside `quantum-ide/`.
  - Pre-existing working-tree state on `main`: unstaged 1-line edit in `.gitignore` (adding `.env*.local`) plus untracked `.agents/`, `.claude/`, `skills-lock.json`. `.env.local` exists on disk (not read).

---

## 2. Current UI & Page Architecture Map

### 2.1 Global Shell & Top Navigation
- **Root Layout:** `app/layout.tsx`
  - Loads `IBM_Plex_Sans` and `IBM_Plex_Mono`, renders `<SkipLink />`, `<ToastProvider>`, `<TopNav />`, `<main id="main-content">`, and `<SiteFooter />`.
- **Top Navigation Bar:** `components/layout/osiris-top-nav.tsx`
  - Exports `PRIMARY_NAV_ITEMS` (currently **5** primary links):
    1. `/` — `Workbench & Copilot`
    2. `/ide-platform/terminal` — `Terminal & Benchmarks`
    3. `/ide-platform/marketplace` — `Templates & Marketplace`
    4. `/ide-platform/integrations` — `GitHub & Zenodo`
    5. `/verify` — `Verify`
  - Right controls add **4** more links/buttons: `QCCD / Nexus` (`/ide-platform/quantinuum`), `Consulting` (`/consulting`), `Settings` (`/ide-platform/settings`), and `Sign In / Get Started` (`/auth` or `/mission-control/workspace` + Sign Out).
  - Mobile drawer (`<768px`) toggles via `mobileOpen` state; no focus trap or Escape-key dismissal implemented yet.
- **Footer & Legal Entity:** `components/layout/site-footer.tsx`
  - Hardcodes `LEGAL_ENTITY` (`Agile Defense Systems LLC`, `861 Corporate Dr.`, `Lexington, KY 40503, USA`, `CAGE 9HUP5`, `devin@quantumosiris.com`).
  - Brand defaults live in `lib/brand/config.ts` (`DEFAULT_BRAND_CONFIG`). There is currently **no `content/company.ts`**.

### 2.2 Homepage Workbench (`app/page.tsx` → `components/workbench/osiris-ide-workbench.tsx`)
- **Guest Onboarding Banner (lines 668–723):**
  - 3-step card strip (`1. Prompt OSIRIS Copilot` → `2. Run osiris-cli` → `3. Verify & Publish`), shown when `!onboardingDismissed && isSignedIn !== true`.
  - Dismissal persists in `localStorage` under key `qal.onboarding.dismissed.v1`.
  - **Gaps vs Phase 1:** Does not auto-collapse on first editor interaction; has no "How it works" drawer or reopen control once dismissed.
- **Guest Status Banner (lines 726–746):** Non-blocking strip inviting sign-in to save workspaces / run cloud CLI / connect GitHub & Zenodo.
- **Authenticated Onboarding Checklist (`components/workbench/onboarding-checklist.tsx`, rendered at line 749):** 3-step checklist persisted via `/api/osiris/onboarding` (`ranSimulation`, `usedCopilot`, `connectedProvider`).
- **3-Pane IDE Layout (`lg:grid-cols-12`, lines 779–1213):**
  - **Left Pane (`lg:col-span-2`):** Cloud Workspace projects (when signed in), **Starter Circuits** (`STARTER_CIRCUITS`, lines 57–147), and 4 quick links (`Browse Marketplace`, `Multi-QPU Benchmarks`, `Council & Tasks`, `Consulting & Pilots`).
    - Current Starter Circuits order:
      1. `helios_qec_starter.qasm` — `5Q Repetition Syndrome Check (All-to-All)` (`openqasm`, 5Q)
      2. `bell_state.dna` — `Bell State 2Q` (`dna-lang`, 2Q)
      3. `ghz_4q.dna` — `GHZ 4Q` (`dna-lang`, 4Q)
      4. `bitflip_qec.qasm` — `Bit-Flip QEC` (`openqasm`, 3Q)
      5. `vqe_h2.qasm` — `VQE H2` (`openqasm`, 2Q)
      6. `steane_qec.dna` — `Steane [[7,1,3]]` (`dna-lang`, 7Q)
    - **Note:** No `DNA-Lang Adaptive QEC` starter circuit exists yet.
  - **Center Pane (`lg:col-span-6` or `lg:col-span-10` when Copilot collapsed):**
    - **Editor Card (lines 907–1037):** Plain `<textarea>` (`rows={11}`), toolbar with `Save` (signed-in), `Compile`, `Run in browser`, `Run on worker` (signed-in + saved project), `Export QASM`, and Copilot collapse toggle. Parameter strip with Noise (`ideal`, `heron`, `qccd`), Shots (`256`, `1024`, `4096`), and live qubit/depth/2Q metrics.
    - **No side-by-side DNA-Lang ↔ OpenQASM 3.0 diff view** exists yet.
    - **Lower Output Tabs (lines 1040–1146):** Currently **3 tabs**:
      1. `Circuit & Measurement Histogram` — SVG `CircuitDiagram` (`components/workbench/circuit-diagram.tsx`) + horizontal bar histogram (top 6 outcomes) + truncated `sha256:...` receipt snippet.
      2. `Simulation Log (Browser)` / `Run Log (osiris-cli worker)` — `OsirisLiveTerminal` (`components/workbench/osiris-live-terminal.tsx`).
      3. `Backend comparison (simulated + cost estimates)` — mounts `<BenchmarkMatrix />` (`components/workbench/benchmark-matrix.tsx`).
    - **No 4th tab (`Evidence Receipt (RFC 8785)`)** exists yet.
  - **Right Pane (`lg:col-span-4`, open by default, lines 1150–1212):**
    - Tab 1: `OSIRIS Copilot` — `components/workbench/osiris-copilot-panel.tsx` (uses `hooks/use-osiris-copilot.ts` → `POST /api/osiris/copilot`). Requires sign-in (`authStatus === "authenticated"`). Has 3 starter prompt chips including `"Explain this circuit and optimize its gate depth"`. Supports Tier 2 `propose_patch` diff preview (`lineDiff` from `lib/osiris/editor-model.ts`) with `Apply patch` / `Reject` (no undo stack, no equivalence check, no before/after depth/2Q metrics computed by tools) and Tier 3 QPU approval modal.
    - Tab 2: `Research Radar` — `components/workbench/osiris-research-radar.tsx` (`POST /api/osiris/research-radar`). Requires sign-in. Searches Zenodo + GitHub, offers BibTeX copy, `Cite in editor`, and `Ask Copilot`.

### 2.3 Secondary & Dedicated Routes
- **Multi-QPU Benchmarks & Terminal (`app/ide-platform/terminal/page.tsx`):** 3 tabs (`Backend Comparison`, `Cloud CLI & Audit`, `Local CLI Daemon`). Default tab is `benchmarks` mounting `<BenchmarkMatrix />`.
- **Benchmark Matrix (`components/workbench/benchmark-matrix.tsx` & `lib/osiris/benchmarks.ts`):**
  - Calls `POST /api/osiris/benchmarks` (server-side execution, not offline browser-only!).
  - Supports 4 simulator profiles (`statevector`, `depolarizing`, `heron_r2`, `qccd`) + 7 hardware estimate targets (`ibm_fez`, `ibm_marrakesh`, `ibm_torino`, `ionq_aria`, `braket_sv1`, `quantinuum_h2_1`, `quantinuum_helios`).
  - Computes Bhattacharyya overlap vs ideal, static USD/HQC estimates (hardcoded in `HARDWARE_SPECS` inside `lib/osiris/benchmarks.ts` and `TARGET_SPECS` inside `lib/osiris/providers/quantinuum.ts`), and CSV export (`?format=csv`).
  - **Gaps vs Phase 1:** Not structured as a Decision Matrix comparing `Statevector`, `IBM Heron r2 (heavy-hex)`, and `QCCD Trapped-Ion (all-to-all)`; does not compute post-transpilation heavy-hex routing overhead or projected logical error rate with expandable assumptions; pricing parameters are hardcoded in library files without an `"as of"` date config file; requires network (`fetch("/api/osiris/benchmarks")`) instead of running offline in-browser.
- **Verify & Evidence Ledger (`app/verify/page.tsx`, `app/verify/[dispositionId]/page.tsx`):**
  - PQA bundle verifier (`POST /api/pqa/verify`), disposition UUID lookup (`/verify/[dispositionId]`), sample simulated Helios proof (`11111111-1111-4111-8111-111111111111`), and static `VERIFIED_EVIDENCE_LEDGER` + QEC-001 `ibm_fez` tables from `lib/quantum/workspace-data.ts`.
  - **No `/r/[hash]` permalink route** exists yet.
- **Consulting (`app/consulting/page.tsx`):**
  - Individual profile for Devin Phillip Davis with direct SMS/email composer, published Zenodo hardware records (HP-004, QEC-001), and 3 current options (`Nexus Enterprise Governance Reference App`, `Helios / Guppy AI Copilot & Benchmark Suite`, `Regulated Vertical Proof-of-Concept`).
  - Hardcodes contact info and copy in the component rather than `content/company.ts`. Does not yet feature Agile Defense Systems LLC CAGE 9HUP5 credentials or the Phase 3 defense/SBIR tiers (`QEC Architecture Audit`, `QCCD vs. Superconducting Trade Study`, `Custom OSIRIS Edge Deployment`).
- **Other App Routes:** `/auth`, `/about`, `/analytics`, `/capabilities`, `/cli`, `/data-platform`, `/devices`, `/dna-lang`, `/dna-notebook`, `/docs`, `/genomic-twin`, `/ide-platform/*` (`editor`, `integrations`, `marketplace`, `quantinuum`, `settings`, `templates`, `terminal`), `/mission-control/*` (`developer`, `workspace`, `workspace/sign-in`), `/orchestrator`, `/osiris-bridge`, `/performance`, `/privacy`, `/quantum-hardware`, `/setup`, `/shift-platform/*`, `/sovereign-stack`, `/terms`, `/workspace`.
- **Legacy / Alternate Workspace Component:** `components/workbench/quantum-workspace.tsx` (2,494 lines; not mounted on `/` — `/` mounts `IdeWorkbench`).
- **OpenGraph Image:** `app/opengraph-image.tsx` (static site-level OG PNG via `next/og` `ImageResponse`).

---

## 3. State Management

- **No Redux/Zustand/Context store for IDE state.** State is local React `useState` / `useCallback` / `useMemo` inside `components/workbench/osiris-ide-workbench.tsx` and child panels.
- **Persistence:**
  - `localStorage`: `qal.onboarding.dismissed.v1` (onboarding dismissal), `helix.brand.config.v1` (brand overrides), `osiris-editor-draft:<fileId>` (in `/ide-platform/editor`), and `helix.workspace.*` keys (in `quantum-workspace.tsx`).
  - **Cloud Workspace:** Supabase Auth client (`lib/osiris-hosted-workspace/realtime-client.ts`) + `GET/POST/PATCH /api/osiris/projects` + Supabase Realtime channels (`hooks/use-osiris-cli-stream.ts`, `hooks/use-workspace-presence.ts`).
  - **Copilot Stream:** `@ai-sdk/react` `useChat` with `DefaultChatTransport({ api: "/api/osiris/copilot" })` (`hooks/use-osiris-copilot.ts`).
  - **Cross-Component Events:** Browser `CustomEvent("osiris:onboarding-step")` dispatched from workbench/copilot to `OnboardingChecklist`.

---

## 4. Compiler, AST Parser, Simulator & QEC Engine

### 4.1 Primary In-Browser & Serverless Engine (`lib/quantum/engine.ts`)
- **Strictly erasable TypeScript**, zero Node-only or browser-only imports (runs identically in browser, Next.js API routes, and `node --test`).
- **AST / Parser Entry Points:**
  - `compileSource(source: string): CompileResult` (lines 1106–1129) — strips comments preserving line numbers, dispatches to:
    - `compileDnaLang(cleaned, sourceSha256)` (lines 437–772): Parses `organism <Name> { gene <name>(params) on wires { ... } genome { call() @ [indices]; } }`. Maps DNA-Lang ops (`helix`→`h`, `bond`→`cx`, `twist`→`rz`, `fold`→`ry`, `flip`/`xflip`→`x`, `yflip`→`y`, `zflip`→`z`, `sgate`→`s`, `tgate`→`t`, `phase`→`p`, `cleave`→`measure`, plus standard QASM gates) to `RawInstruction[]` with line numbers (`ins.line`).
      - **Important limitation:** `compileDnaLang` does **not** currently accept `meta { ... }`, `fitness ...`, `splice`, `wait`, `echo`, or `barrier` statements documented in `docs/dna-lang-supported-syntax.md` (which documents Python `dnalang-core` 0.4.0). Also, it has **no structured AST export** (only `CompiledGate[]` flat gate list) and **no gate-optimization or evolutionary optimization pass** yet!
    - `compileOpenQasm(cleaned, sourceSha256)` (lines 776–948): Parses OpenQASM 2.0 / 3.0 `qubit[n] q`, `qreg`, `bit[n] c`, `creg`, `measure`, `reset`, and standard 1Q/2Q/3Q gates.
  - `finalizeCompiledCircuit(...)` (lines 985–1104): Computes column scheduling, depth, 1Q/2Q/3Q gate counts, `couplingEdges`, `hasMidCircuitMeasurement`, and **lowers to canonical OpenQASM 3.0 (`openqasm3`)** with `sourceSha256` and `qasmSha256`.
  - **Real lowering path exists** (`DNA-Lang → CompiledGate[] → OpenQASM 3.0`), and each `CompiledGate` already records source `line`, which can be extended to track exact source-to-QASM line mappings for the Phase 1 diff view!
- **Quantinuum OpenQASM 2.0 Lowering (`lib/osiris/providers/quantinuum.ts`):**
  - `lowerToQuantinuumQasm(source, language, options)` (lines 208–372) lowers DNA-Lang / OpenQASM 3.0 to OpenQASM 2.0 (preserving mid-circuit measurement, `reset`, and `if(...)` classical control).
- **Simulator (`simulateSource` in `lib/quantum/engine.ts`, lines 1444–1673):**
  - Pure TypeScript `Float64Array` statevector simulation on the **main UI thread** (NOT WebAssembly, NOT Web Worker).
  - Hard limits: `MAX_QUBITS = 12`, `MAX_SHOTS_EXACT = 50000`, `MAX_SHOTS_TRAJECTORY = 4096`.
  - Deterministic Mulberry32 PRNG (`createSeededRng`).
  - Noiseless path: exact $2^N$ statevector + CDF shot sampling.
  - Noisy / mid-circuit path: Monte Carlo quantum trajectories (`shots` full statevector rollouts — **slow at 12 qubits** on main thread: e.g. $4096$ trajectories × $2^{12}$ amplitudes will block the UI thread!).
  - Computes Shannon entropy, single-qubit Bloch expectations, Pauli correlators, 2Q Bell witness, and a `1.0` `ExecutionReceipt`.
- **QEC Decoder (`lib/quantum/engine.ts`, lines 1677–1927):**
  - `runQecSyndromeCheck(codeId, xErrors, zErrors)` supports `steane_7_1_3`, `rep_d3`, `rep_d5`, `tesseract_16_6_4` (minimum-weight brute-force up to weight 2).
- **Non-compiler DNA-Lang legacy modules (`lib/dna-lang/*`):**
  - `lib/dna-lang/evolutionary-router.ts` is an old web-route fitness demo using `Math.random()` — **not** a quantum circuit optimizer.
- **External CLI Worker (`worker/osiris_cli_worker.py` & `lib/osiris/cli-runner.ts`):**
  - `lib/osiris/cli-runner.ts` falls back to in-process TypeScript engine for Tier 1 (`compile`, `sim`, `inspect`) when `OSIRIS_CLI_WORKER_URL` is unset; dispatches NDJSON over HTTP to `worker/osiris_cli_worker.py` when configured.
  - `worker/osiris_cli_worker.py` (`v0.3.0`) executes `python3 -m dnalang.cli run <file>` for `sim --noise ideal` only, with SHA-256 input verification and replay-safe job claiming.

---

## 5. Existing API Routes Inventory (`app/api/**`)

### OSIRIS Core Workbench & Governance (`/api/osiris/*`)
- **Copilot:**
  - `POST /api/osiris/copilot` (`app/api/osiris/copilot/route.ts`) — Auth-gated (Supabase user + org membership + `consume_org_quota`), AI SDK `streamText` with `stopWhen: stepCountIs(6)`, BYOK/env model resolution (`lib/osiris/ai-model-resolver.ts`) with deterministic fallback. Current tools: `compile_circuit`, `simulate_circuit`, `decode_qec_syndrome`, `inspect_circuit`, `search_zenodo_research`, `search_github_context`, `search_workspace_memory`, `propose_patch` (Tier 2), `sync_github_repo` (Tier 2), `request_qpu_submission` (Tier 3), `create_github_pr` (Tier 3), `create_zenodo_deposit` (Tier 3).
  - `/api/osiris/copilot/sessions`
- **Research Radar:**
  - `POST /api/osiris/research-radar` (`app/api/osiris/research-radar/route.ts`) — Auth-gated; calls `fetchZenodoRecords` + `fetchGitHubRepos` (`lib/osiris/research-radar.ts`).
- **Benchmarks:**
  - `GET/POST /api/osiris/benchmarks` (`app/api/osiris/benchmarks/route.ts`) — `POST` runs `runMultiBackendBenchmark` (unauthenticated unless `persist=true`), supports `?format=csv`; `GET` lists `benchmark_runs` (authenticated).
- **CLI & Queue & Approvals:**
  - `GET/POST /api/osiris/cli` (`app/api/osiris/cli/route.ts`) — Governed Tier 1/2/3 CLI runner with idempotency, optional `OSIRIS_RUN_LEDGER=v2` reservation, HMAC approval token verification, and Realtime broadcast.
  - `/api/osiris/cli/queue`, `/api/osiris/approvals`, `/api/osiris/sync`, `/api/osiris/capabilities`, `/api/osiris/usage`, `/api/osiris/projects`, `/api/osiris/tasks`, `/api/osiris/onboarding`, `/api/osiris/memory`, `/api/osiris/council`, `/api/osiris/marketplace`, `/api/osiris/plugins`, `/api/osiris/webhooks`, `/api/osiris/webhooks/github`, `/api/osiris/audit/export`, `/api/osiris/audit-export`, `/api/osiris/org/governance`, `/api/osiris/plan`, `/api/osiris/agents/task`, `/api/osiris/code-runs`.
- **Auth & OAuth & Providers:**
  - `/api/osiris/auth/providers`, `/api/osiris/auth/sso-lookup`, `/api/osiris/oauth/[provider]/start`, `/api/osiris/oauth/[provider]/callback`, `/api/osiris/integrations`, `/api/osiris/providers/test`, `/api/osiris/providers/quantinuum/{dashboard,submit,test}`, `/api/osiris/zenodo/deposit`.
- **Loopback Workbench Proxy (disabled on Vercel; origin-checked via `lib/osiris/local-origin.ts`):**
  - `/api/osiris/editor`, `/api/osiris/workbench/{chat,execute,status,store,task-graph,terminal}`.

### Public Quantum, Verification & Auxiliary Routes
- **Public Simulation:** `GET/POST /api/quantum/run` (`app/api/quantum/run/route.ts`) — Unauthenticated compile/simulate/QEC endpoint using `lib/quantum/engine.ts`.
- **Verification:**
  - `POST /api/pqa/verify` (`app/api/pqa/verify/route.ts`) & `POST /api/pqa/submit`.
  - `GET/POST /api/verify/[dispositionId]` (`app/api/verify/[dispositionId]/route.ts`) — Public proof JSON + embeddable SVG badge (`?format=svg`).
- **Health / Billing / MCP / Legacy Subsystems:**
  - `/api/health`, `/api/billing/{checkout,webhook}`, `/api/mcp`, `/api/mission`, `/api/performance`, `/api/telemetry/{metrics,stream}`, `/api/data/query`, `/api/notebook-chat`, `/api/dna-evolve`, `/api/dna-health`, `/api/dnalang-quantum/{backends,status/[jobId],submit}`, `/api/quantum-bridge/status`, `/api/11dcrsm/{process,security}`, `/api/ccce/metrics`, `/api/lambda-phi/{consciousness,health}`, `/api/nclm/infer`, `/api/noncausal-lm/{chat,telemetry}`, `/api/peripherals/scimitar`, `/api/scimitar-ion/{manifold/tension,piezo/coupling,status,sweep/data,sweep/start}`, `/api/world-engine/{bind,collapse,evolve,status}`.

---

## 6. Database & Ledger Schema (`supabase/migrations/` & `proposals/`)

No local SQLite database exists in this repo (SQLite receipt chains live in the separate local `osiris-cli` daemon when connected over `127.0.0.1:8765`). Supabase PostgreSQL migrations define:

| Migration File | Tables & RPC Functions |
| --- | --- |
| `20261116145612_osiris_workspace.sql` | `osiris_projects`, `osiris_tasks`, `osiris_dispositions` (RLS enabled) |
| `20261116145623_osiris_workspace_ownership_and_lifecycle.sql` | Ownership & lifecycle columns on `osiris_projects`, `osiris_dispositions` |
| `20261116154042_osiris_hosted_workspace.sql` | `osiris_dispositions_append_only()` trigger, `osiris_proposal_requests`, `osiris_platform_developers` |
| `20261121000001_osiris_multitenant_rls.sql` | `organizations`, `organization_members`, `workspaces`, `projects`, `tasks`, `cli_runs`, `osiris_dispositions`, `tenant_api_keys`; RPCs `is_org_member`, `has_org_role`, `handle_new_organization` |
| `20261121000002_osiris_sprint2_vault_quota_verified.sql` | `tenant_provider_secrets`, `approval_tokens_used`, `verified_dispositions`, `org_usage_ledger`, `workspace_sync_blobs`; RPC `consume_org_quota` |
| `20261121000003_osiris_sprint3_zenodo_pgvector_billing.sql` | `zenodo_depositions`, `workspace_embeddings` (+ `match_workspace_embeddings`), `org_audit_logs` |
| `20261121000004_osiris_sprint4_presence_marketplace_benchmarks_verify.sql` | `copilot_sessions`, `copilot_messages`, `marketplace_packages` (+ `increment_marketplace_fork`), `benchmark_runs`, `public_verification_proofs` |
| `20261121000005_osiris_sprint5_council_webhooks_queue_plugins.sql` | `council_runs`, `council_turns`, `tenant_webhooks`, `webhook_deliveries`, `cli_job_queue` (+ `claim_next_cli_job`), `tenant_plugins` |
| `20261121000006_osiris_quantinuum_nexus_provider.sql` | Quantinuum provider constraints & columns on `tenant_provider_secrets`, `verified_dispositions` |
| `20261121000007_fix_org_provisioning_rls.sql` | Org provisioning RLS fix |
| `proposals/cli_runs_execution_identity.sql` (unapplied proposal) | `cli_run_inputs`, `cli_run_events`, execution status constraints on `cli_runs`; RPCs `reserve_cli_run`, `transition_cli_run` |

**Missing tables needed for Phase 3:**
- `public.leads` (lead capture with work email, target QPU architecture, source action, consent metadata).
- `public.shared_runs` / permalink receipt store (or opt-in receipt storage keyed by receipt SHA-256 for `/r/<hash>`).

---

## 7. Existing Hashing & Canonicalization Code

| File | Function(s) | Implementation & RFC 8785 (JCS) Gap |
| --- | --- | --- |
| `lib/quantum/engine.ts` | `sha256Hex(input)` (L164–229), `simulateSource` receipt builder (L1618–1671) | Pure JS FIPS 180-4 SHA-256 (browser + Node). **Not RFC 8785 JCS:** uses manual `JSON.stringify` with ad-hoc key ordering and does not recursively canonicalize nested objects, UTF-16 code-unit key sorting, or ECMAScript number serialization rules. |
| `lib/osiris/pqa-verify.ts` | `canonicalJson(value)` (L60–87), `sha256Hex`, `safeHexEqual` | Node `crypto`. Recursive `Object.keys(value).sort()` — close to JCS for ASCII keys, **not verified against RFC 8785 test vectors** (e.g., `-0`, non-ASCII UTF-16 code-unit sort order vs `localeCompare`, Unicode escaping, `undefined` object properties). Node-only (`node:crypto`), cannot run in browser. |
| `lib/osiris/provenance-manifest.ts` | `stableJson(value)` (L61–68), `sha256Utf8`, `buildProvenanceManifest`, `verifyProvenanceManifestHash` | Node `crypto`. Recursive key sort (`a < b ? -1 : 1`), **not verified against RFC 8785 vectors**, Node-only. |
| `lib/osiris/approval-token.ts` | `stableStringify` (L20–27), `hashCommandArgs`, `issueApprovalToken`, `verifyApprovalToken` | Node `crypto` HMAC-SHA256 single-use approval tokens. |
| `lib/osiris/public-proof.ts` | `computeProofRecordDigest` (L81–93), `renderVerificationBadgeSvg` | Node `crypto` SHA-256 over fixed-order `JSON.stringify`. |
| `lib/osiris/run-ledger.ts` | `requestSha256` (L36–39) | Node `crypto` SHA-256 over JSON array. |
| `worker/osiris_cli_worker.py` | `request_digest` (L119–123) | Python `json.dumps(..., sort_keys=True, separators=(",", ":"))` + `hashlib.sha256`. |

**Summary:** There is currently **no browser+Node RFC 8785 (JCS) canonicalizer** and **no RFC 8785 test-vector suite**.

---

## 8. Baseline Verification Results (Actual Command Outputs)

| Check | Command | Result |
| --- | --- | --- |
| Node unit/contract tests | `node scripts/run-tests.mjs` | **283 total: 272 passed, 1 skipped, 10 failed** (729ms). All 10 failing test files failed identically with `Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod'` because `node_modules/` is absent. Zero logic failures in the 272 runnable tests. |
| Python planner tests | `python3 -B -m unittest discover -s osiris/tests` | **23 tests ran in 0.310s — OK (all passed).** |
| Python worker tests | `python3 -B -m unittest discover -s worker -p 'test_*.py'` | **Exit 1:** `dnalang not importable: No module named 'dnalang': install dnalang-core into this interpreter`. |
| Lint | `pnpm lint` | **Blocked:** `pnpm: command not found` and `node_modules/` absent. |
| Typecheck | `pnpm exec tsc --noEmit` | **Blocked:** `pnpm: command not found` and `node_modules/` absent. |
| Production build | `pnpm build` | **Blocked:** `pnpm: command not found` and `node_modules/` absent. |
| Playwright smoke tests | `which playwright` | **Blocked:** Playwright is neither in `package.json` nor installed on PATH. |

---

## 9. Risk List & Open Questions

### High-Priority Environment & Repo Blockers
1. **Missing `node_modules/` & `pnpm`:** Quality gates (`tsc --noEmit`, `eslint .`, `next build`, full `pnpm test` including `zod`-dependent tests) cannot pass until dependencies are installed (and Playwright + Chromium are installed for browser smoke tests).
2. **Companion `osiris-cli` repository not mounted in this workspace:** Phase 2 requests implementing `osiris run --capsule <sha256_id>` as a separate branch/PR in `osiris-cli`. Only `/home/osiris/src/quantum-osiris/quantum-ide` is accessible in this workspace. Either the `osiris-cli` repo needs to be mounted/provided, or the capsule handler spec + reference implementation in `worker/` should be confirmed before Phase 2.
3. **No `gh` CLI on PATH:** Opening DRAFT PRs automatically requires either `gh` CLI + auth (with explicit approval) or pushing the branch and opening the PR in GitHub UI.

### Architecture, Evidence & Regression Risks
4. **Tightly-coupled UI regression tests will break on Phase 1 & Phase 3 changes unless intentionally updated:**
   - `tests/sprint6-ux-overhaul.test.mjs` asserts `TopNav` contains **all 5 legacy routes** (`/`, `/ide-platform/terminal`, `/ide-platform/marketplace`, `/ide-platform/integrations`, `/verify`, `/ide-platform/settings`, `/mission-control/workspace`) and asserts the exact onboarding headline string `"Build, simulate, and verify quantum programs with OSIRIS AI."`. Updating TopNav to **exactly 4 anchors** (`Workbench`, `Benchmarks`, `Verify & Ledger`, `Consulting & Pilots`) requires updating `tests/sprint6-ux-overhaul.test.mjs` to match the new contract.
   - `tests/consulting-and-helios-showcase.test.mjs` asserts legacy `/consulting` copy (`Nexus Enterprise Governance Reference App`, `Helios / Guppy AI Copilot & Benchmark Suite`, `Regulated Vertical Proof-of-Concept`, `Devin Phillip Davis`, SMS/phone) and asserts `5Q Repetition Syndrome Check (All-to-All)` exists in `osiris-ide-workbench.tsx`. Phase 1 & Phase 3 must keep `5Q Repetition Syndrome Check` in Starter Circuits (below `DNA-Lang Adaptive QEC`) and clarify whether Devin's direct contact details stay on `/consulting` alongside Agile Defense Systems LLC (CAGE 9HUP5) or are replaced.
   - `tests/site-audit-remediation.test.mjs` asserts `SiteFooter` references `861 Corporate Dr.`, `Lexington, KY 40503`, `9HUP5`, and `DEFAULT_BRAND_CONFIG.organization`, and asserts `Sign in to use OSIRIS Copilot` in `osiris-copilot-panel.tsx`.
5. **No evolutionary compiler optimization pass exists today:** `lib/quantum/engine.ts` compiles DNA-Lang directly to unoptimized `CompiledGate[]` and OpenQASM 3.0. For Phase 1's `"DNA-Lang Adaptive QEC"` starter circuit to show **real before/after depth and 2Q gate counts from actual passes**, we must implement real deterministic optimization passes (e.g., adjacent inverse-gate cancellation, single-qubit rotation fusion, commutation/parallelization scheduling, and/or deterministic topology-aware search) rather than faking numbers, and label every metric `MEASURED`.
6. **12-qubit trajectory simulation performance & WASM toolchain:** Running 12-qubit noisy trajectory simulation in JS on the main thread can freeze the UI. Moving simulation to a Web Worker is straightforward; shipping a compiled WebAssembly kernel requires either a local compiler (`rustc`/`wasm-pack`/`emcc`/`wat2wasm`, none yet verified on PATH) or assembling a minimal verified `.wasm` binary (or clarifying if pure typed-array Worker + optional WASM kernel is acceptable if no Rust/WASM toolchain is installed).
7. **Backend Comparison currently requires a network round-trip:** `components/workbench/benchmark-matrix.tsx` posts to `/api/osiris/benchmarks`. Because the operating rule mandates **local-first, offline-capable** browser simulation, the upgraded Decision Matrix must compute simulations, transpilation/routing counts, logical error models, and CSV export **client-side offline** (with optional cloud persistence only when signed in and online).
8. **Copilot & Research Radar are currently auth-gated:** Both `OsirisCopilotPanel` and `OsirisResearchRadarPanel` block unauthenticated users (`!isAuthenticated`), and `POST /api/osiris/copilot` + `POST /api/osiris/research-radar` require Supabase Auth. Phase 2 should clarify whether local deterministic tool-calling (AST parse, OpenQASM lowering, depth/2Q optimization patch + equivalence verification) should also work offline/unauthenticated in the browser while cloud LLM & authenticated Zenodo/GitHub tokens remain optional enhancements.
9. **CSP & Loopback Bridge security (`next.config.mjs`):** Current CSP only sets `frame-ancestors 'none'; base-uri 'self'; form-action 'self'`. Adding a strict CSP in Phase 2/3 must explicitly permit `worker-src 'self' blob:`, `connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*` (for the local loopback bridge), and `wasm-unsafe-eval` if WASM is used. Also note mixed-content browser rules: HTTPS pages (`https://www.quantumagentlab.com`) are allowed by modern browsers to connect to `http://127.0.0.1` / `ws://127.0.0.1` as a potentially trustworthy origin, except Safari which may block mixed-content loopback — making the offline **"paste result bundle"** fallback essential.
10. **Capsule signing without private keys in browser:** Per Phase 2 rules, no private key may ever reside in browser bundles. Client-generated capsules from offline browser runs must be explicitly marked `UNSIGNED` (with a clear modal notice) unless signed by a server-side signing endpoint or verified locally by `osiris-cli`.
11. **Permalinks `/r/<hash>` storage:** Storing opt-in shared runs for `/r/<hash>` requires either a Supabase table (`public.shared_runs`, migration SQL not applied remotely) plus a local/serverless fallback or verifiable URL-encoded/self-contained fallback so `/r/<hash>` works and re-verifies honestly in all environments without PII.

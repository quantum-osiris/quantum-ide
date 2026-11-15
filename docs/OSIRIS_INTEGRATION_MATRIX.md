# OSIRIS integration matrix (2026-11-15, branch `feat/osiris-integration` at `209bbaa`)

What already exists in this repository, what it is connected to, and what each part needs before it can show real results. Nothing here was pushed, merged or deployed. No route, page or design was removed.

## How this was produced

A scanner followed every page's imports (skipping `components/ui`) and recorded `fetch` targets, `Math.random` and timers. Each API route was then read. The scan covers 69 pages and 36 API routes (32 on `origin/main` plus the 4 workbench routes).

| Status | Meaning |
|---|---|
| CONNECTED | Calls the local OSIRIS IDE API v1 through the workbench adapter; checked in a browser |
| CONTRACT-FIXED | Output now validates against its contract; nothing consumes it yet |
| SIMULATED | Produces its values in the browser or the route (random numbers, timers, canned text) |
| PROXY-UNVERIFIED | Forwards to a service or database that was not available here |
| MISSING | The interface refers to a route that does not exist |
| BROKEN | Does not parse or does not type-check |

## Summary numbers

- 10 of 69 pages call an API; 59 do not.
- 44 pages have `Math.random` in their import closure, 52 use timers, 54 have either. This does not count the site-wide metrics strip, which is on every page. The scanner cannot detect hard-coded numbers.
  - **Correction:** the message of commit `209bbaa` says "61 pages". No scan supports that figure; use the numbers above.
- 12 API routes are called by no page.
- 8 Python files under `osiris/` do not parse.

Pages with `Math.random` in their import closure:
`/`, `/agent-collaboration`, `/ai-assistant`, `/analytics`, `/architecture`, `/asae-terminal`, `/aura`, `/bio-twin`, `/cancer-research`, `/ccce`, `/cli`, `/command-center`, `/data-platform`, `/dev-swarm-arena`, `/device-mesh`, `/devices`, `/digital-twin`, `/dna-lang`, `/dna-notebook`, `/framework`, `/genesis-cockpit`, `/ide-platform/builder`, `/ide-platform/editor`, `/observation-deck`, `/omega-analysis`, `/orchestrator`, `/organism-dashboard`, `/osiris-copilot`, `/physics-research`, `/post-quantum`, `/pqa-service`, `/quantum-command`, `/quantum-hardware`, `/quantum-os`, `/repo-evolution`, `/research-gateway`, `/shift-platform/iris`, `/sovereign-cockpit`, `/sovereign-security`, `/sovereign-stack`, `/telemetry-capsule`, `/uqcb`, `/wardenclyffe`, `/world-engine`.

## Connected and verified on this branch

| Feature | Path | Status |
|---|---|---|
| Notebook, DNA-Lang cells | `app/dna-notebook/page.tsx` → `/api/osiris/workbench/execute` → `POST /api/v1/slice/run` | CONNECTED. `bell.dna` returns `COMPLETED`, `evidence_class: SIMULATED`, `hardware: false` and a `slice.evidence` receipt with `chain_valid: true` |
| Notebook, other cells | same page | Python and SQL cells show `NOT EXECUTED`; the API has no route for them |
| Notebook terminal (TTY tab) | `components/osiris-terminal.tsx` → `/api/osiris/workbench/terminal` | CONNECTED, read-only: `help`, `status`, `repos`, `governance`, `jobs`, `receipts`, `claims`. Anything else is refused |
| Receipts | terminal `receipts` → `GET /api/v1/governance/receipts` | CONNECTED. 25 slice rows, chain valid, all `SIMULATED` |
| Claims register | terminal `claims` → `GET /api/v1/research/claims` | CONNECTED. 48 claims with verdict and standing |
| Backend status badge | `/api/osiris/workbench/status` | CONNECTED (`LOCAL OSIRIS`) |
| Plan route | `app/api/osiris/plan/route.ts`, `lib/osiris/plan.ts` | CONTRACT-FIXED. Emits Plan Artifact v1, never confirmed. No page calls it |
| Python planner | `osiris/planner.py` | CONTRACT-FIXED. Validates with or without `jsonschema`; fails closed if the schema cannot be read |

Workbench routes answer loopback Hosts only and refuse cross-origin requests (`lib/osiris/local-origin.ts`).

## Feature matrix: everything else

| Area | Pages and components | Backing today | Status | Needs |
|---|---|---|---|---|
| AURA chat | `/aura`, `components/aura-chatbot.tsx`, `lib/aura-chatbot-engine.ts` | Local text generator, 7 `Math.random`, no network call | SIMULATED | A chat or task route in IDE API v1 |
| AURA tab in the notebook | `/api/osiris/workbench/chat` | Returns 503 `BACKEND REQUIRED` | Correctly closed | Same |
| Hosted notebook chat | `/api/notebook-chat` | AI SDK, `openai/gpt-4o-mini` (`route.ts:16`) | PROXY-UNVERIFIED | A provider decision and key; not exercised here |
| AIDEN / orchestrator | `/orchestrator`, `components/aiden-aura-orchestrator.tsx:231` | "Simulate real-time updates" | SIMULATED | Task events from a governed engine |
| IRIS | `app/shift-platform/iris/page.tsx:85` | "Simulate workflow execution" | SIMULATED | Same |
| Copilot, swarm, collaboration | `app/osiris-copilot/page.tsx:148`, `app/dev-swarm-arena/page.tsx:136`, `app/agent-collaboration/page.tsx:87` | Timers and canned replies | SIMULATED | Same |
| Other terminals | `components/dna-cli-terminal.tsx:61`, `app/ide-platform/terminal/page.tsx:24`, `app/asae-terminal/page.tsx:131` | Local command tables | SIMULATED | Point them at `/api/osiris/workbench/terminal` |
| OSIRIS bridge | `app/osiris-bridge/page.tsx` | 32-bit hash (`:101`) labelled "SHA-256:" (`:637`), fixed 1.5 s delay (`:151`), canned directives | SIMULATED | Real receipts from the API, or a "demo" label |
| Quantum hardware | `/quantum-hardware`, `app/api/dnalang-quantum/*` | `submit/route.ts:14` simulates; `backends/route.ts:6` is a fixed list; `status/[jobId]` returns a mock job | SIMULATED | Stays disconnected until the gateway is hardened (owner decision) |
| Hardware calibration and cancel | `lib/dnalang-quantum/quantum-hardware-interface.ts:213`, `:247` | No such routes | MISSING | Remove the calls or add routes |
| Telemetry and metrics | `/telemetry`, `/performance`, `/quantum-os`; `app/api/ccce/metrics/route.ts:34`, `app/api/performance/route.ts:54`, `app/api/quantum-bridge/status/route.ts:8`, `app/api/telemetry/stream/route.ts:12`, `app/api/lambda-phi/consciousness/route.ts:6` | Random numbers | SIMULATED | A measured source, or a label like the strip's |
| Site-wide metrics strip | `components/quantum-metrics-bar.tsx` | `Math.random()` every 2 s | SIMULATED, now labelled "Demo values · not measured" | A measured source |
| Scimitar device | `/scimitar-power-dashboard`, `app/api/scimitar-ion/*` | Proxy to `SCIMITAR_ION_API_URL` or `http://localhost:5000` | PROXY-UNVERIFIED | The device service |
| Device mesh | `/device-mesh`, `app/api/peripherals/scimitar/route.ts:8` | Simulated state | SIMULATED | Real device status |
| World engine, data | `/world-engine`, `app/api/world-engine/*`, `app/api/data/query/route.ts:45` | Neon database; `data/query` falls back to mock rows | PROXY-UNVERIFIED | A database; not exercised here |
| NCLM | `/ai-assistant`, `/noncausal-lm`, `app/api/nclm/infer`, `app/api/noncausal-lm/*` | Computed locally in the route | SIMULATED | Register verdict NCLM_CORE is PILOT |
| PQA | `app/api/pqa/submit`, `verify` | Hashes with simulated job ids; no page calls them | SIMULATED | — |
| Landing API list | `components/landing/api-section.tsx:29`, `:41`, `:53` | Lists `/api/nclm/correlate`, `/api/osiris/execute`, `/api/attestation` | MISSING | Remove or build |
| IDE editor highlighting | `app/ide-platform/editor/page.tsx:230` | Same sequential-regex defect the notebook had | BROKEN (display) | Reuse `lib/osiris/highlight.ts` |
| `status/[jobId]` route | `app/api/dnalang-quantum/status/[jobId]/route.ts` | Declares `params` as an object; Next 16 passes a Promise | BROKEN (types) | `await params` |
| Python `osiris/` | `agents/sovereign_agent.py:28`, `backend/devos_backend.py:65`, `cli/interactive.py:14`, `nclm/engine.py:37`, `physics/ncphysics.py:278`, `tools/nobel_generator.py:26`, `tools/osiris_tools.py:26`, `tui/devos.py:36` | Syntax errors at the lines given | BROKEN | Repair or mark as archived |

API routes no page calls: `/api/11dcrsm/process`, `/api/11dcrsm/security`, `/api/data/query`, `/api/dna-evolve`, `/api/dna-health`, `/api/lambda-phi/consciousness`, `/api/lambda-phi/health`, `/api/osiris/plan`, `/api/pqa/submit`, `/api/pqa/verify`, `/api/telemetry/metrics`, `/api/telemetry/stream`.

## Contracts

**Plan Artifact v1 (fixed).** `app/api/osiris/plan/route.ts`, `osiris/planner.py` and `osiris/contracts/plan_schema_v1.json` now agree. The TypeScript builder and the Python reference produce the same hashes, rounding and projections (pinned by generated vectors). The old route shape is rejected by all three validators.

**IDE API v1 (adapters in place).** The workbench uses `slice/run`, `governance/receipts`, `research/claims`, `workspace` and `meta`. The contract has no chat, agent or task route.

**Plan Artifact v1 and the osiris-cli orchestration contracts do not line up yet.**

| Plan Artifact v1 | osiris-cli (`osiris_cli/orchestration/schemas.py`) | Gap |
|---|---|---|
| `authority.confirmed` (a boolean the plan carries) | `ExecutionGrant` (owner-issued, bound to `payload_digest`, expiring, revocable) | A plan must never authorize itself. Treat `confirmed` as display only; authority is the grant |
| `meta.intent_id` (hash from the reference function) | `IntentProposal.intent_id` (`str(uuid.uuid4())[:8]`) | Different formats; needs one rule |
| `execution_level` | `risk_level` | Vocabulary mapping not defined |
| `domain` (Executor domain lock, default `dnalang.io`) | `IntentProposal.domain` | Same name; not established to mean the same thing |

**Python Executor.** It implements schema validation, the domain lock, the two projection gates and dry-run. It does not check `authority.confirmed`, and gates 3 to 6 of `executor_gates.md` are not implemented. As the formulas stand, the two projection gates cannot stop any plan: the largest possible projection (gamma 0.08, lambda_delta −0.015) is inside the limits (0.3 and −0.05). A test records this; the formulas were not changed.

## AURA and AIDEN task integration: blocked, with exact requirements

- IDE API v1 has no chat, agent or task route, so there is nothing verified to adapt.
- osiris-cli has `GovernedAgentEngine` (`run_sprint_step` stops at VERIFIED without a grant and reports `SKIPPED_NOT_AUTHORIZED`). It needs a model provider, and it has no agents named AURA or AIDEN.
- Required before wiring: (1) the owner's mapping of AURA and AIDEN to engine roles; (2) a model-provider decision; (3) task routes added to the API contract with a version bump, read-only first; (4) task events that the interface can display. The interface side then reuses the existing adapter in `lib/osiris/workbench.ts`.

## Evidence status of what the interface displays

Verdicts come from the claims register (`osiris_cli.claims.REGISTER`, read 2026-11-15): CCCE_METRICS and LAMBDA_PHI NOT_MEASURED; THETA_LOCK REFUTED; PHI_THRESHOLD and TAU_PHASE ARTIFACT; QUANTUM_ADVANTAGE and OSIRIS_ON_QPU OVERCLAIM; LOCAL_QVM, ORGANISM_LAYER, K8_REVIVAL and LLM_PRIORS REFUTED; QUANTUM_LM and COMPLIANCE_CLAIMS NO_EVIDENCE; NCLM_MECHANICS NOT_MEASURED; CRSM_ARCH UNTESTED; NCLM_CORE PILOT; OPEN_ENDED SUPPORTED.

No hypothesis was removed. The strip and the planner route now show the register's verdict next to the value. One text contradicts the register and is unchanged: `components/aura-chatbot.tsx:38` says the chatbot is "powered by real IBM Quantum hardware measurements"; its engine makes no network call.

## Regression results at `209bbaa`

| Check | Result |
|---|---|
| `pnpm test` | 47 of 47 pass |
| Python planner tests | 20 pass on 3.14.4 with `jsonschema`; 20 pass (2 skipped) on 3.10.22 and 3.12.15 without it |
| `tsc --noEmit` | 37 errors, none in files this branch added or changed |
| `pnpm build` | Passed on the second try; the first failed fetching Google fonts |
| Plan route over HTTP | 57 checks pass, 0 fail |
| Origin, terminal and chat probes | 22 as expected, 0 unexpected |
| Browser (headless Chrome, `127.0.0.1:3100` and `localhost:3100`) | Notebook run, receipt, terminal and claims as described above |
| Mutation check of the plan tests | 10 of 10 mutations caught |

Evidence files are kept outside the repository, in the assessment workspace under `test-runs/s13-*`.

## Remaining blockers

1. AURA, AIDEN and IRIS: the four requirements above.
2. Product structure: the integration memo says to preserve all routes; the "V0 Re-Engineering Directive" says to restructure. This is the owner's decision; nothing was restructured.
3. `next@16.0.10` has four critical advisories. Loopback use only until upgraded.
4. The build fetches fonts from Google and fails intermittently.
5. Quantum hardware stays disconnected pending gateway hardening.
6. Executor gates 3 to 6 and a real authority check are not implemented.
7. The release gate is closed pending the owner's Sprint 0 items (credential rotation, account evidence, branch protection, signing key).

## Not verified

The hosted chat provider, the Neon-backed routes, the Scimitar proxy, and every page other than the notebook in a browser. The first headless run after a server restart was flaky; reruns passed.

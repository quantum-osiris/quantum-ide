# OSIRIS integration matrix

State of branch `feat/osiris-integration` on 2026-11-15. This document records what already exists in this repository, what each part is connected to, and what each part needs before it can show real results.

Nothing on this branch was pushed, merged or deployed. No route, page, document or design was removed.

## How this was produced

- `scripts/osiris-inventory.mjs` follows the imports of every page and API route (skipping `components/ui`) and records `fetch` targets, `Math.random` and timers. It only reads files. Run `node scripts/osiris-inventory.mjs . > inventory.json`.
- Each of the 36 API routes was then read, and its status in Appendix A assigned by hand.
- The notebook, its terminal and the plan route were exercised in a browser and over HTTP against the local OSIRIS IDE service (`127.0.0.1:8765`, IDE API v1).

| Status | Meaning |
|---|---|
| CONNECTED | Calls the local OSIRIS IDE API v1 through the workbench adapter. Checked in a browser |
| CONTRACT-FIXED | Output validates against its contract. Nothing consumes it yet |
| CLOSED | Refuses until the backend offers the route it needs |
| LOCAL | Computed by this repository's own code from the request. No backend |
| SIMULATED | Random numbers, timers, hard-coded values or canned text |
| PROXY-UNVERIFIED | Forwards to a service or database that was not available during this work |
| MISSING | The interface refers to a route that does not exist |
| BROKEN | Does not parse, does not type-check, or returns a wrong answer |

## Summary numbers

- 69 pages and 36 API routes (32 on `origin/main` plus the 4 workbench routes).
- 10 pages call an API. The scanner found no API call in the other 59.
- 44 pages have `Math.random` in their imports, 52 use timers, and 54 have either. This does not count the metrics strip under the navigation, which is on every page. The scanner cannot detect hard-coded numbers.
  - **Correction:** the message of commit `209bbaa` says "61 pages". No scan supports that figure. Use the numbers above.
- 12 API routes are called by no page.
- 22 Python files are tracked. 8 of them do not parse.

## The ten features the integration memo listed as disconnected

| Existing feature | What the memo asked for | State on this branch | Still missing |
|---|---|---|---|
| DNA Notebook (`/dna-notebook`) | Connect the execution controls to the working DNA-Lang service | CONNECTED. A DNA-Lang cell runs through `POST /api/v1/slice/run` and returns a receipt | Notebook cells are saved in the browser only (`localStorage`) |
| AURA Chat | Connect trustworthy context, agent roles and evidence | The notebook's AURA tab is CLOSED: it shows `BACKEND REQUIRED`. The hosted tab uses `/api/notebook-chat` (PROXY-UNVERIFIED). `/aura` is SIMULATED | A chat or task route in the backend. See "AURA and AIDEN" |
| IRIS (`/shift-platform/iris`) | Replace scripted stages with OSIRIS task events | SIMULATED, unchanged | A task-event route in the backend |
| OSIRIS Terminal | Route governed operations to `osiris-cli` | The notebook's terminal is CONNECTED and read-only. `/cli` and `/ide-platform/terminal` still run browser-side command tables | Those two terminals |
| OSIRIS Bridge (`/osiris-bridge`) | Connect actual plan generation and authority decisions | The plan route is CONTRACT-FIXED. The page does not call it yet | Wire the page to `/api/osiris/plan` |
| Sovereign Stack (`/sovereign-stack`) | Bind status cards to actual service and governance state | SIMULATED, unchanged | Read `/api/osiris/workbench/status` |
| Quantum Job Interface (`/quantum-hardware`) | Connect to the approved execution backend | SIMULATED, unchanged. The only approved backend is the simulator, which the notebook uses | Hardware stays disconnected until the gateway is hardened (owner decision) |
| PQA Ledger (`/pqa-service`) | Connect to persistent, verifiable receipts | SIMULATED, unchanged. The page does not call the PQA routes | A backend route that records a PQA entry |
| Device Mesh (`/device-mesh`) | Connect authenticated heartbeat and task transport | SIMULATED, unchanged | A device service |
| Code Arena (`/shift-platform/code-arena`) | Connect a challenge or task service | Runs in the browser only, unchanged | A task service |

## Connected and verified on this branch

| Feature | Path | Result |
|---|---|---|
| Notebook, DNA-Lang cells | `app/dna-notebook/page.tsx` calls `/api/osiris/workbench/execute`, which calls `POST /api/v1/slice/run` | `bell.dna` returns `COMPLETED`, `evidence_class: SIMULATED`, `hardware: false` and a `slice.evidence` receipt with `chain_valid: true` |
| Notebook, other cells | same page | A cell that is not a DNA-Lang `organism` (Python, SQL) shows `NOT EXECUTED`. The API has no route for it |
| Notebook terminal | `components/osiris-terminal.tsx` calls `/api/osiris/workbench/terminal` | Read-only commands `help`, `status`, `repos`, `governance`, `jobs`, `receipts`, `claims`. Anything else is refused |
| Receipts | terminal `receipts`, from `GET /api/v1/governance/receipts` | 25 slice receipts, chain valid, every one `SIMULATED` |
| Claims register | terminal `claims`, from `GET /api/v1/research/claims` | 48 claims, each with verdict and standing |
| Backend status | `/api/osiris/workbench/status` | The notebook shows `LOCAL OSIRIS` |
| Plan route | `app/api/osiris/plan/route.ts`, `lib/osiris/plan.ts` | Emits Plan Artifact v1. A plan never confirms itself |
| Python planner | `osiris/planner.py` | Validates with or without `jsonschema`. Fails closed if the schema cannot be read |

The workbench routes answer loopback Hosts only and refuse cross-origin requests (`lib/osiris/local-origin.ts`).

## Exact code paths that still need a change

### Can be done now with what exists

| Path | Today | Change |
|---|---|---|
| `app/osiris-bridge/page.tsx:101`, `:151`, `:637` | A 32-bit string hash shown as "SHA-256:", a fixed 1.5 s delay, canned directives | Get the plan and its authority state from `/api/osiris/plan`. Label the hash for what it is |
| `components/dna-cli-terminal.tsx:61`, `app/ide-platform/terminal/page.tsx:24` | Browser-side command tables. The IDE terminal prints `Connected Habitat: ibm_brisbane` | Add the governed read-only commands through `/api/osiris/workbench/terminal` |
| `app/sovereign-stack/page.tsx:189` | Numbers animated with `Math.random` | Read `/api/osiris/workbench/status` |
| `app/ide-platform/editor/page.tsx:230` | Same sequential-regex defect the notebook had: markup leaks into the code | Use `lib/osiris/highlight.ts` |
| `app/api/dnalang-quantum/status/[jobId]/route.ts` | `params` typed as an object | `await params` |
| `lib/dnalang-quantum/quantum-hardware-interface.ts:213`, `:247` | Calls `/api/dnalang-quantum/cancel/` and `/calibration/`, which do not exist | Remove the calls or add the routes |
| `components/landing/api-section.tsx:29`, `:41`, `:53` | Lists `/api/nclm/correlate`, `/api/osiris/execute` and `/api/attestation`, which do not exist | Remove them from the list or build them |
| `app/api/pqa/verify/route.ts:30`, `:34` | Reports success without checking anything | Fail closed: unverified unless the manifest matches and the results equal a stored hash |
| `components/aura-chatbot.tsx:38` | Greeting says "powered by real IBM Quantum hardware measurements". The engine (`lib/aura-chatbot-engine.ts`) makes no network call | Owner's wording decision |
| `components/osiris-terminal.tsx` | The transcript is lost when the tab is left | Keep it in the notebook's state |

### Needs a backend route first

| Path | Today | Needs |
|---|---|---|
| `app/shift-platform/iris/page.tsx:85`, `components/aiden-aura-orchestrator.tsx:231`, `app/osiris-copilot/page.tsx:148`, `app/dev-swarm-arena/page.tsx:136`, `app/agent-collaboration/page.tsx:87` | Timers and scripted messages | Task events from a governed engine |
| `lib/aura-chatbot-engine.ts` | Local text generator with 7 `Math.random` calls | A chat route |
| `app/api/ccce/metrics/route.ts:34`, `app/api/performance/route.ts:54`, `app/api/quantum-bridge/status/route.ts:8`, `app/api/telemetry/stream/route.ts:12`, `app/api/lambda-phi/consciousness/route.ts:6`, `components/quantum-metrics-bar.tsx` | Random numbers | A measured source. IDE API v1 has none |
| `app/api/pqa/submit/route.ts:17` | The ledger is an array in memory | A route that records an entry in the receipt chain |
| `app/api/dnalang-quantum/submit/route.ts:14`, `backends/route.ts:6` | Simulated jobs, fixed backend list | Owner decision on hardware |
| `app/api/peripherals/scimitar/route.ts:8`, `app/api/scimitar-ion/*` | Simulated state; proxy to a device service | The device service |

### Python files that do not parse

| File | Error |
|---|---|
| `osiris/agents/sovereign_agent.py:28` | expected an indented block after `try` on line 26 |
| `osiris/backend/devos_backend.py:65` | expected an indented block after the function definition on line 64 |
| `osiris/cli/interactive.py:14` | expected an indented block after `try` on line 13 |
| `osiris/nclm/engine.py:37` | expected an indented block after the class definition on line 36 |
| `osiris/physics/ncphysics.py:278` | `]` does not match `{` opened on line 256 |
| `osiris/tools/nobel_generator.py:26` | expected an indented block after the class definition on line 25 |
| `osiris/tools/osiris_tools.py:26` | expected an indented block after the class definition on line 25 |
| `osiris/tui/devos.py:36` | expected an indented block after the class definition on line 35 |

The tested implementations of these roles are in the `quantum-osiris/osiris-cli` repository. These copies should be repaired from there or marked as archived; they were not edited.

## Contracts

**Plan Artifact v1 (fixed).** `app/api/osiris/plan/route.ts`, `osiris/planner.py` and `osiris/contracts/plan_schema_v1.json` agree. The TypeScript builder and the Python reference produce the same hashes, rounding and projections, pinned by generated vectors. The old route shape is rejected by all three validators.

**IDE API v1 (adapters in place).** The workbench uses `meta`, `workspace`, `slice/run`, `governance/receipts`, `research/experiments` and `research/claims`. The contract has no chat, agent or task route.

**Plan Artifact v1 and the osiris-cli orchestration schemas do not line up yet.**

| Plan Artifact v1 | osiris-cli (`osiris_cli/orchestration/schemas.py`) | Gap |
|---|---|---|
| `authority.confirmed`, a boolean the plan carries | `ExecutionGrant`: issued by the owner, bound to `payload_digest`, expiring, revocable | A plan must never authorize itself. Treat `confirmed` as display only; authority is the grant |
| `meta.intent_id`, a hash from the reference function | `IntentProposal.intent_id`, `str(uuid.uuid4())[:8]` | Different formats. One rule is needed |
| `execution_level` | `risk_level` | No vocabulary mapping is defined |
| `domain`, the Executor's domain lock (default `dnalang.io`) | `IntentProposal.domain` | Same name. Not established to mean the same thing |

**Python Executor (`osiris/planner.py`).** It implements schema validation, the domain lock, the two projection gates and dry-run. It does not check `authority.confirmed`, and gates 3 to 6 of `osiris/docs/executor_gates.md` are not implemented. As the formulas stand, the two projection gates cannot stop any plan: the largest possible projection (gamma 0.08, lambda_delta -0.015) is inside the limits (0.3 and -0.05). A test records this. The formulas were not changed.

## AURA and AIDEN task integration: blocked

- IDE API v1 has no chat, agent or task route, so there is nothing verified to adapt.
- osiris-cli has `GovernedAgentEngine`. Its `run_sprint_step` stops at VERIFIED without a grant and reports `SKIPPED_NOT_AUTHORIZED`. It needs a model provider, and it has no agents named AURA or AIDEN.

Required before wiring:

1. The owner's mapping of AURA and AIDEN to the engine's roles.
2. A model-provider decision.
3. Task routes added to the API contract with a version bump, read-only first.
4. Task events the interface can display.

The interface side then reuses the adapter in `lib/osiris/workbench.ts`.

## Evidence status of what the interface displays

Verdicts are from the claims register (`osiris_cli.claims.REGISTER`, read 2026-11-15).

| Verdict | Claims shown in this interface |
|---|---|
| REFUTED | THETA_LOCK, LOCAL_QVM, ORGANISM_LAYER, K8_REVIVAL, LLM_PRIORS |
| ARTIFACT | PHI_THRESHOLD, TAU_PHASE |
| NOT_MEASURED | CCCE_METRICS, LAMBDA_PHI, NCLM_MECHANICS |
| OVERCLAIM | QUANTUM_ADVANTAGE, OSIRIS_ON_QPU |
| NO_EVIDENCE | QUANTUM_LM, COMPLIANCE_CLAIMS |
| UNTESTED | CRSM_ARCH |
| PILOT | NCLM_CORE |
| SUPPORTED | OPEN_ENDED |

No hypothesis was removed. The metrics strip and the plan route now show the register's verdict next to the value.

## Regression results at `209bbaa`

| Check | Result |
|---|---|
| `pnpm test` | 47 of 47 pass |
| Python planner tests | 20 pass on 3.14.4 with `jsonschema`. 20 pass with 2 skipped on 3.10.22 and 3.12.15 without it |
| `tsc --noEmit` | 37 errors, none in files this branch added or changed |
| `pnpm build` | Passed on the second try. The first failed fetching Google fonts |
| Plan route over HTTP | 57 checks pass, 0 fail |
| Origin, terminal and chat probes | 22 as expected, 0 unexpected |
| Browser (headless Chrome at `127.0.0.1:3100` and `localhost:3100`) | Notebook run, receipt, terminal and claims as in the table above |
| Mutation check of the plan tests | 10 of 10 mutations caught |

The evidence files are kept outside the repository, in the assessment workspace under `test-runs/s13-*`.

## Remaining blockers

1. **AURA, AIDEN and IRIS.** The four requirements above.
2. **Product structure.** The integration memo says to preserve all routes. The "V0 Re-Engineering Directive" says to restructure the product. This is the owner's decision. Nothing was restructured.
3. **`next@16.0.10`** has four critical advisories. Use on loopback only until it is upgraded.
4. **The build fetches fonts from Google** and fails intermittently.
5. **Quantum hardware** stays disconnected until the gateway is hardened.
6. **Executor.** Gates 3 to 6 and a real authority check are not implemented.
7. **The release gate is closed** until the owner's Sprint 0 items are done: credential rotation, account evidence, branch protection and a signing key.

## Not verified

- The hosted chat provider, the Neon-backed routes and the Scimitar proxy. None was available.
- Every page other than the notebook in a browser.
- The first headless browser run after a server restart was flaky. Reruns passed.

## Appendix A: all API routes

| Route | Methods | Called by | Status | Backing |
|---|---|---|---|---|
| `/api/11dcrsm/process` | POST, GET | no page | LOCAL | Computes in `lib/11dcrsm`; waits a random 50 to 150 ms (`lib/11dcrsm/index.ts:129`). The default anchor `ibm_torino_40q` is a label; nothing contacts hardware |
| `/api/11dcrsm/security` | POST, GET | no page | LOCAL | Identity, key and token helpers in `lib/11dcrsm/kyber-security.ts`; token data includes `Math.random()` (`:382`) |
| `/api/ccce/metrics` | GET, POST | `/telemetry` | SIMULATED | Fixed values plus random noise (`route.ts:34`) |
| `/api/data/query` | POST | no page | PROXY-UNVERIFIED | Neon database; returns mock rows when the query fails (`route.ts:45`) |
| `/api/dna-evolve` | POST | no page | SIMULATED | In-memory router with random mutation (`lib/dna-lang/evolutionary-router.ts:71`) |
| `/api/dna-health` | GET, POST | no page | SIMULATED | In-memory immune-system model; "Simulate threat detection" (`route.ts:72`) |
| `/api/dnalang-quantum/backends` | GET | `/quantum-hardware` | SIMULATED | Fixed list of backend names (`route.ts:6`) |
| `/api/dnalang-quantum/status/[jobId]` | GET | `/quantum-hardware` | SIMULATED | Mock job. Also declares `params` as an object; Next 16 passes a Promise |
| `/api/dnalang-quantum/submit` | POST | `/quantum-hardware` | SIMULATED | "For now, simulate job submission" (`route.ts:14`) |
| `/api/lambda-phi/consciousness` | POST | no page | SIMULATED | Uses a random entropy when none is sent (`route.ts:6`) |
| `/api/lambda-phi/health` | GET | no page | SIMULATED | Hard-coded constants and `status: "healthy"` |
| `/api/nclm/infer` | POST, GET | `/ai-assistant` | SIMULATED | One of five canned replies chosen by keyword (`route.ts:127`). Its numbers come from a 32-bit string hash of the prompt. `ledger_entry` is a formatted string; nothing is written to a ledger (`route.ts:208`) |
| `/api/noncausal-lm/chat` | POST | `/noncausal-lm` | LOCAL | Keyword intent matcher in `lib/noncausal-lm/inference.ts` |
| `/api/noncausal-lm/telemetry` | GET | `/noncausal-lm` | LOCAL | State of the same library plus its constants |
| `/api/notebook-chat` | POST | `/dna-notebook` | PROXY-UNVERIFIED | AI SDK with `openai/gpt-4o-mini` (`route.ts:16`) |
| `/api/osiris/plan` | POST, GET | no page | CONTRACT-FIXED | Plan Artifact v1; never confirmed |
| `/api/osiris/workbench/chat` | POST | `/dna-notebook` | CLOSED | IDE API v1 has no chat route, so this returns 503 |
| `/api/osiris/workbench/execute` | POST | `/dna-notebook` | CONNECTED | `POST /api/v1/slice/run` |
| `/api/osiris/workbench/status` | GET | `/dna-notebook` | CONNECTED | `GET /api/v1/meta` |
| `/api/osiris/workbench/terminal` | POST | `/dna-notebook` | CONNECTED | Seven read-only commands |
| `/api/performance` | GET, POST | `/performance` | SIMULATED | Random walk around target values (`route.ts:54`) |
| `/api/peripherals/scimitar` | GET, POST | `/device-mesh` | SIMULATED | "Simulated Scimitar state" (`route.ts:8`) |
| `/api/pqa/submit` | POST, GET | no page | SIMULATED | Real SHA-256 over a placeholder circuit; made-up job ids (`route.ts:68`); the ledger is an in-memory array (`route.ts:17`) |
| `/api/pqa/verify` | POST | no page | BROKEN | Reports `verified: true` when no manifest is sent (`route.ts:34`) and `results_integrity: "VALID"` for any results (`route.ts:30`) |
| `/api/quantum-bridge/status` | GET | `/quantum-os` | SIMULATED | Random booleans and numbers (`route.ts:8`) |
| `/api/scimitar-ion/manifold/tension` | GET | `/scimitar-power-dashboard` | PROXY-UNVERIFIED | Forwards to `SCIMITAR_ION_API_URL` or `http://localhost:5000` |
| `/api/scimitar-ion/piezo/coupling` | GET | `/scimitar-power-dashboard` | PROXY-UNVERIFIED | Forwards to `SCIMITAR_ION_API_URL` or `http://localhost:5000` |
| `/api/scimitar-ion/status` | GET | `/scimitar-power-dashboard` | PROXY-UNVERIFIED | Forwards to `SCIMITAR_ION_API_URL` or `http://localhost:5000`; answers HTTP 200 with zeros when that service is unreachable |
| `/api/scimitar-ion/sweep/data` | GET | `/scimitar-power-dashboard` | PROXY-UNVERIFIED | Forwards to `SCIMITAR_ION_API_URL` or `http://localhost:5000` |
| `/api/scimitar-ion/sweep/start` | POST | `/scimitar-power-dashboard` | PROXY-UNVERIFIED | Forwards to `SCIMITAR_ION_API_URL` or `http://localhost:5000` |
| `/api/telemetry/metrics` | GET | no page | SIMULATED | Hard-coded numbers; "Simulated metrics aggregation" (`route.ts:4`) |
| `/api/telemetry/stream` | GET | no page | SIMULATED | Random numbers (`route.ts:12`) |
| `/api/world-engine/bind` | POST | `/world-engine` | SIMULATED | Random binding strength (`route.ts:11`) |
| `/api/world-engine/collapse` | POST | `/world-engine` | PROXY-UNVERIFIED | Writes a SHA-256 checkpoint to Neon |
| `/api/world-engine/evolve` | POST | `/world-engine` | PROXY-UNVERIFIED | Writes random world-states (`route.ts:24`) to Neon |
| `/api/world-engine/status` | GET | `/world-engine` | PROXY-UNVERIFIED | Reads Neon |
| `/api/dnalang-quantum/calibration/` | none | `/quantum-hardware` | MISSING | No such route |
| `/api/dnalang-quantum/cancel/` | none | `/quantum-hardware` | MISSING | No such route |

## Appendix B: all pages

The numbers count occurrences in the page and everything it imports.

| Page | Calls | `Math.random` | Timers |
|---|---|---|---|
| `/aaf-dashboard` | none | no | no |
| `/agent-collaboration` | none | 2 | 2 |
| `/ai-assistant` | `/api/nclm/infer` | 7 | 5 |
| `/analytics` | none | 15 | 2 |
| `/architecture` | none | 5 | 1 |
| `/asae-terminal` | none | 3 | 1 |
| `/aura` | none | 12 | 2 |
| `/bio-twin` | none | 5 | 2 |
| `/cancer-research` | none | 2 | 1 |
| `/capabilities` | none | no | no |
| `/ccce` | none | 4 | 1 |
| `/cli` | none | 16 | 12 |
| `/clinical-trials` | none | no | no |
| `/command-center` | none | 4 | 1 |
| `/data-platform` | none | 6 | 2 |
| `/dev-swarm-arena` | none | 12 | 1 |
| `/device-mesh` | `/api/peripherals/scimitar` | 4 | 3 |
| `/devices` | none | 4 | 1 |
| `/digital-twin` | none | 9 | 1 |
| `/dna-lang` | none | 12 | 9 |
| `/dna-notebook` | `/api/notebook-chat`, `/api/osiris/workbench/chat`, `/api/osiris/workbench/execute`, `/api/osiris/workbench/status`, `/api/osiris/workbench/terminal` | 1 | 4 |
| `/framework` | none | 8 | 3 |
| `/genesis-cockpit` | none | 8 | 1 |
| `/genomic-twin` | none | no | no |
| `/ide-platform/builder` | none | 1 | no |
| `/ide-platform/circuit-designer` | none | no | no |
| `/ide-platform/debugger` | none | no | 1 |
| `/ide-platform/docs` | none | no | no |
| `/ide-platform/editor` | none | 1 | 3 |
| `/ide-platform/integrations` | none | no | 1 |
| `/ide-platform/marketplace` | none | no | no |
| `/ide-platform` | none | no | no |
| `/ide-platform/projects` | none | no | no |
| `/ide-platform/settings` | none | no | no |
| `/ide-platform/templates` | none | no | no |
| `/ide-platform/terminal` | none | no | no |
| `/lottery-generator` | none | no | 7 |
| `/noncausal-lm` | `/api/noncausal-lm/chat`, `/api/noncausal-lm/telemetry` | no | 1 |
| `/observation-deck` | none | 2 | no |
| `/omega-analysis` | none | 11 | 7 |
| `/orchestrator` | none | 12 | 1 |
| `/organism-dashboard` | none | 2 | 1 |
| `/osiris-bridge` | none | no | 2 |
| `/osiris-copilot` | none | 7 | 3 |
| `/` | none | 4 | 1 |
| `/performance` | `/api/performance` | no | 1 |
| `/physics-research` | none | 7 | 2 |
| `/post-quantum` | none | 2 | 1 |
| `/pqa-service` | none | 6 | 1 |
| `/pricing` | none | no | no |
| `/quantum-command` | none | 7 | 2 |
| `/quantum-hardware` | `/api/dnalang-quantum/backends`, `/api/dnalang-quantum/calibration/` (missing), `/api/dnalang-quantum/cancel/` (missing), `/api/dnalang-quantum/status/[jobId]`, `/api/dnalang-quantum/submit` | 6 | 3 |
| `/quantum-os` | `/api/quantum-bridge/status` | 10 | 3 |
| `/repo-evolution` | none | 7 | 1 |
| `/research-gateway` | none | 4 | 1 |
| `/scimitar-power-dashboard` | `/api/scimitar-ion/manifold/tension`, `/api/scimitar-ion/piezo/coupling`, `/api/scimitar-ion/status`, `/api/scimitar-ion/sweep/data`, `/api/scimitar-ion/sweep/start` | no | 2 |
| `/setup` | none | no | 2 |
| `/shift-platform/code-arena` | none | no | no |
| `/shift-platform/extensions` | none | no | no |
| `/shift-platform/iris` | none | 1 | 2 |
| `/shift-platform` | none | no | 1 |
| `/sovereign-cockpit` | none | 4 | 2 |
| `/sovereign-security` | none | 18 | 1 |
| `/sovereign-stack` | none | 3 | 1 |
| `/telemetry-capsule` | none | 8 | 2 |
| `/telemetry` | `/api/ccce/metrics` | no | 1 |
| `/uqcb` | none | 7 | 1 |
| `/wardenclyffe` | none | 10 | 1 |
| `/world-engine` | `/api/world-engine/bind`, `/api/world-engine/collapse`, `/api/world-engine/evolve`, `/api/world-engine/status` | 3 | 2 |

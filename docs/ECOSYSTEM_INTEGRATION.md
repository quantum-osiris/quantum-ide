# OSIRIS / DNA-Lang integration inventory — 2026-11-15

Public code reviewed using GitHub connector, not inferred from marketing or README status claims.

| Repository | Notebook role | Integration state |
| --- | --- | --- |
| `quantum-osiris/dnalang-core` | Authoritative organism DSL compiler, Aer simulator, quantum conformance, hash-chained ledger | Preferred execution foundation through governed Sprint 1 OSIRIS API |
| `quantum-osiris/osiris-governance` | Independent capability checks and receipt verification | Required for every mutating or simulator execution operation |
| `quantum-osiris/osiris-cli` | Local console/terminal, authenticated GitHub read adapter | Preferred read-only status and research interface |
| `quantum-osiris/bridge` and `organism_sim` | Evolutionary and algorithmic experiments | Research adapters only until each capability is separately governed |
| `ENKI-420/quantum-ide` | Next.js notebook, chat and terminal frontend | This patch; offline by default, local-only backend adapter |
| `ENKI-420/dnalang-gateway` | Legacy FastAPI IBM/LLM facade | **Quarantined**; do not wire to user-accessible execution |
| `ENKI-420/aeterna-porta-v2` | Exploratory circuit and hypothesis/protocol artifacts | **Research-only**; no deployment shortcut or established wormhole claim |

## Critical reconciliation: dnalang-gateway

The public `main.py` in `ENKI-420/dnalang-gateway` implements `POST /v1/quantum/execute` using `SamplerV2` against real IBM hardware, but the visible route has no authentication, per-user authorization, rate limit, cost guard, or independent OSIRIS governance receipt. The service's `POST /v1/inference` sends a fixed VQE-like circuit regardless of the prompt and returns a templated natural-language narrative; this is **not evidence of quantum-enhanced language model inference**. `GET /v1/agents/status` and `/v1/benchmarks` return static illustrative metrics while attaching current timestamps. Their responses cannot be treated as live telemetry or an objective leaderboard.

Its advertised “Φ consciousness” is normalized Shannon entropy from measurement counts, **not** an operational measurement of IIT integrated information or consciousness. The other custom metrics similarly need independent definitions and validation; a count-distribution functional should not be equated with density-matrix coherence, decoherence, or a Wasserstein-2 distance without proof.

**Required hardening before any connection:** authentication; deny-by-default capability policy; user-specific confirmation and quotas for all QPU operations; write-ahead signed intent receipt; strict validated backend/circuit/shots bounds; tests proving unauthorized requests cannot submit; remove fixed/status-pretending endpoints; label metrics as explicit experimental proxies. Do not expose a route that can expend IBM Quantum resources to an unauthenticated website.

## AETERNA-PORTA v2

The repository's README proposes quantum Zeno / Floquet / thermofield double circuits and speculative wormhole interpretations, including predictions of negative traversal delays. The `FALSIFICATION_FRAMEWORK.md` usefully requires bound physical parameters and controls. Treat predicted p-values and “Nobel-level” thresholds as hypotheses, not measurements or evidence of spacetime traversal. Current `dnalang-core` explicitly describes previously reported 51.843° locks, huge suppression factors, and related constants as refuted or artifacts; the notebook must honor that more recent provenance statement.

In the Research tab we can later expose its protocol, controls, and archived evidence as read-only documents, with measured outcomes separate from hypotheses. Hardware execution requires a new explicit governed experiment approval, outside this sprint.

## External platforms and memory exports

- **GCP**: the pasted `living-language-model` Logs Explorer shows zero entries for a particular audit-log filter over seven days. That is not evidence the project is down or running; no Cloud Logging connector or service identity has been granted to this notebook. Use a read-only, least-privilege Cloud Logging adapter after verification. Do not enable deployments from a log panel.
- **Claude**: the pasted settings page says a memory ZIP was downloaded. That file has not been provided as an authorized dataset. Never auto-train, auto-ingest, or treat model memory text as executable system instructions. If uploaded later, provide a review/quarantine workflow with opt-in selections, provenance and deletion controls.
- **GitHub**: continue read-only queries while Sprint 0 owner checks, rotations, signing and branch protections are outstanding. This frontend does not bypass SYS-021 or change the policy gate.

## Next acceptance tests

1. Confirm exact Sprint 1 `docs/api/osiris-ide-api-v1.json` shapes for status, simulation and receipt verification, plus SSH-signed request authorization.
2. Bind notebook UI to those documented endpoints; run and verify Bell experiment with tamper test.
3. Add read-only GitHub repo explorer and research artifact cards, using the authenticated OSIRIS backend rather than untrusted browser tokens.
4. Add optional read-only GCP audit probe and an explicit human-curated memory import workflow.
5. Run security regression on denied GitHub writes, rejected QPU requests, invalid DSL and forged receipts before release.

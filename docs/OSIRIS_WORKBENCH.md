# OSIRIS Notebook / AURA / Terminal — local integration

This branch upgrades `/dna-notebook` from an animated UI to an honest local-first workbench. It **does not deploy, push, submit quantum hardware jobs, or bypass Sprint 0 governance gates**.

## Features

1. **Notebook**: edit DNA::}{::lang organism DSL, run simulation requests, display the backend's JSON response and included receipt, retain cells in browser local storage, import/export the validated `osiris-notebook-v1` JSON format. Markdown and pharma/SQL/metrics templates are deliberately **not executable** until adapters and permission checks exist.
2. **Hosted chat**: the original hosted AI SDK conversation remains available under `Hosted`, with an evidence-aware system prompt. Provider credentials and availability are not part of this patch.
3. **AURA local chat**: calls a local-only backend chat endpoint and clearly distinguishes a model reply from policy approval.
4. **OSIRIS TTY**: read-only `help`, `status`, `repos`, `governance`, `jobs`, `receipts`, `clear`. Arbitrary shell, GitHub writes, policy changes, hardware submission, and local subprocesses are **not implemented**.
5. **Status**: a loopback-only health check, a visible connection badge, no fabricated collaborator/agent/job presence, and explicit offline errors.

## Connect your existing WSL OSIRIS Sprint 1 backend

1. From the Next.js checkout, copy `.env.local.example` to `.env.local`.
2. Confirm your separate OSIRIS service is running locally (previous report: `http://127.0.0.1:8765/`). Read `~/osiris-assessment/SPRINT1_DEMO.md` and that backend's `docs/api/osiris-ide-api-v1.json` for the **exact route shapes, authentication header, and JSON payloads**.
3. Set `OSIRIS_API_BASE_URL` and `OSIRIS_API_SESSION_TOKEN` locally; never expose the token as `NEXT_PUBLIC_*` or commit it. Configure `OSIRIS_SESSION_HEADER` as `X-Session-Token` or `Authorization`, to match the real server.
4. Map each `OSIRIS_*_PATH` to a real approved path in the backend's contract. The default health path is `/health`; all other endpoints are intentionally unconfigured. If the actual backend uses other request/response schemas, update the adapters in `app/api/osiris/workbench/*/route.ts` to match them. **A healthy response is not proof that a compile/run route is wired.**
5. Run `pnpm install --frozen-lockfile` and `pnpm dev`, then browse `http://127.0.0.1:3000/dna-notebook`. Nothing in this patch changes the existing service on port 8765.

The bridge is intended for a Next.js server running on the same host/network namespace as OSIRIS. A public Vercel deployment explicitly refuses the local bridge. Browser requests go only to the same-origin Next API; the server injects the backend session header. Never point the bridge to a public URL or non-loopback host.

## Mapping to OSIRIS IDE API v1 (Sprint 1.2)

The adapters now follow the real contract, `osiris-cli/docs/api/osiris-ide-api-v1.json` (`api_version` 1.0.0). The header is `X-OSIRIS-Token`. The status route refuses a backend whose major version is not 1.

| Workbench operation | OSIRIS route | Notes |
|---|---|---|
| `status` | `GET /api/v1/meta` | Version check |
| `execute` | `POST /api/v1/slice/run` with `{source}` | Simulator only; the backend seals its own receipt |
| `repos` | `GET /api/v1/workspace` | |
| `governance`, `receipts` | `GET /api/v1/governance/receipts` | Both map to the same route |
| `jobs` | `GET /api/v1/research/experiments` | |
| `claims` | `GET /api/v1/research/claims` | Terminal command `claims`: each claim with its verdict and standing |
| `chat` | none | API v1 has no chat route, so local chat fails closed |

## Who may call the workbench routes

`lib/osiris/local-origin.ts` holds the rule, and every route under `app/api/osiris/workbench/` applies it:

1. The request must arrive on a loopback address: its `Host` header names `localhost`, `127.0.0.1` or `[::1]`. A page on another site that points its own name at `127.0.0.1` (DNS rebinding) still sends its own name as `Host`, so it is refused.
2. If the request has an `Origin` header, it must be this application on that same address. Browsers send `Origin` on every POST and on every cross-origin request.

The rule reads the `Host` header, not `req.url`. Next.js builds `req.url` with the hostname `localhost` whatever address the browser used, so the earlier check (`Origin` against `req.url`) refused the notebook's own requests when it was opened at `http://127.0.0.1:<port>`.

## Verified in a browser (2026-11-15)

Headless Chrome opened `/dna-notebook` on a production build at `http://127.0.0.1:3100` and at `http://localhost:3100`, with the IDE service on `127.0.0.1:8765`:

- The badge showed `LOCAL OSIRIS`.
- Running a cell holding `dnalang-core/examples/bell.dna` showed the backend's result: `status` `COMPLETED`, `evidence_class` `SIMULATED`, `hardware` `false`, and a `slice.evidence` receipt with `chain_valid` `true`.
- Running a Python cell showed `NOT EXECUTED` and sent nothing.
- In the TTY tab, `receipts` listed the receipt of the run just made, and `ls -la` was refused.
- The AURA tab showed `BACKEND REQUIRED`: API v1 has no chat route.

The sections below are the patch's original proposal and are superseded where they differ.

## Backend contract expectations

- `status`, `repos`, `governance`, `jobs`, `receipts`: GET with JSON responses. No side effects.
- `execute`: POST `{ "source": "organism ...", "mode": "simulation", "language": "dna-lang" }`. Backend must independently compile, check policy, run only the authorized simulator, verify the result, and issue its own receipt. The UI does not attest, sign, or fabricate any run receipt.
- `chat`: POST `{ "message": "..." }` with JSON reply. The frontend accepts string or structured responses.
- All endpoints must enforce the backend's authentication and deny unauthorised requests. The bridge passes a token; it is not itself a replacement for OSIRIS governance.

These are **proposed adapter payloads**, not a claim that the current local API already has these shapes. Align with the actual versioned Sprint 1 specification before declaring end-to-end success.

## Security/accuracy checklist

- [x] Localhost-only target and public-deployment fail-closed guard
- [x] Backend token remains server-side; no arbitrary shell command execution
- [x] Notebook source length limit and syntax family restriction
- [x] Model replies distinct from simulator receipts and governance decisions
- [x] No fake 0.99999 fidelity, HIPAA, quantum hardware, swarms or connected data sources
- [x] Import refuses unsupported format, oversized files and unrecognized cell types
- [ ] Confirm backend API path/payload contract against the real WSL source
- [ ] Validate live execution + receipt under an actual signed Sprint 1 session
- [ ] Verify all Sprint 0 security gates before any GitHub **writes**
- [ ] Remediate the known independent Node Beta permit-signing flaw before trusting broader operations

## Operational boundary

The browser's `Audit` panel is a local UX event log, **not** the backend's cryptographic audit chain. Import/export and browser local storage are not encrypted; never paste credentials or regulated patient data into a notebook. Keep real scientific provenance in the governed OSIRIS backend.

For related repositories and the reasons the legacy hardware gateway is currently excluded, see [ECOSYSTEM_INTEGRATION.md](./ECOSYSTEM_INTEGRATION.md).

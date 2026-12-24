# Architecture audit — Quantum Agent Lab (quantum-ide)

Discovered at baseline `6bd627b5` (2026-12-20). Replaces the directive's target model with what the code shows.

| Layer | What is there | Where |
|---|---|---|
| Frontend | Next.js 16.4.5 (App Router), React 19.2, Tailwind, Radix UI | `app/`, `components/` |
| Request proxy | Next 16 `proxy.ts`: apex → `www` 308 redirect; refreshes the Supabase session and redirects unauthenticated **pages** under `/ide-platform`, `/workspace`, `/mission-control/{workspace,developer}` to `/auth`. API routes are matched for cookie refresh only: each route checks auth itself. | `proxy.ts`, `lib/osiris-hosted-workspace/proxy.ts` |
| Authentication | Supabase Auth via `@supabase/ssr` cookies (publishable key only) or a mobile `Authorization: Bearer <user JWT>`; OAuth start/callback routes for provider integrations; SSO-enforcement lookup | `lib/osiris-hosted-workspace/session.ts`, `app/api/osiris/oauth/*`, `app/api/osiris/auth/*` |
| API | 86 route handlers: 31 call an auth helper, 19 are 13–14-line refusal stubs (`backendRequiredRefusal`, HTTP 503), the rest are public read/simulate endpoints, local-only workbench proxies, or secret-authenticated webhooks | `app/api/**` (inventory: `audit/data/api-route-inventory.json`) |
| Database | One Supabase Postgres project (`osiris`, `eirdsaeutzkzepibnfxf`), shared by Production, Preview and Development targets and by another app's `family_*` tables. RLS on all public tables; tenant model `organizations` / `organization_members` / `workspaces` / `projects` with `is_org_member` / `has_org_role` helpers | `supabase/migrations/*` |
| Simulation | In-process TypeScript statevector engine (≤ 12 qubits in browser; server limits in `lib/quantum/engine.ts`) labelled `SIMULATED, hardware=false` | `lib/quantum/engine.ts`, `app/api/quantum/run` |
| CLI execution | `/api/osiris/cli`: Tier 1 runs in-process when no worker is configured; otherwise dispatches to `OSIRIS_CLI_WORKER_URL` (not set in Vercel). In-repo Python worker accepts only `sim` | `lib/osiris/cli-runner.ts`, `worker/osiris_cli_worker.py` |
| Local OSIRIS bridge | Workbench routes forward to a loopback OSIRIS API with a server token; refused on Vercel and for non-loopback hosts | `lib/osiris/workbench.ts`, `lib/osiris/local-origin.ts` |
| Local capsule handler | Browser → `http://127.0.0.1:8788` on the user's own machine (osiris-cli); outside this repo | `components/workbench/run-in-cli-modal.tsx` |
| QPU providers | IBM and BlueQubit plus Mistral/Google/OpenAI model providers use tenant BYOK secrets. Legacy Quantinuum credential records are retained for revocation only. BlueQubit hardware runner refuses without operator authorization env (`worker/bluequbit_runner.py`) | `lib/osiris/providers`, `worker/` |
| Credential vault | AES-256-GCM with `OSIRIS_VAULT_MASTER_KEY`, rows in `tenant_provider_secrets` | `lib/osiris/vault-crypto.ts` |
| AI agents | Copilot, council runner, Research Radar; model router over Anthropic/OpenAI/Mistral/Gemini | `app/api/osiris/copilot`, `lib/osiris/council-runner.ts` (governance review is slice 3) |
| Approvals | Server-issued HMAC approval tokens, single-use via `approval_tokens_used` | `lib/osiris/approval-token.ts`, `app/api/osiris/approvals` |
| CI/CD | GitHub Actions `ci.yml` (lint, node tests, Python tests, `tsc --noEmit`) and `osiris-verify-capsule.yml`; Vercel Git deploys; a "Supabase Preview" check (failing on main at baseline) | `.github/workflows/` |

Not yet audited: Phase 4 compiler, Phase 5 provenance (partly started), Phase 6 agent governance, Phase 7 UX.

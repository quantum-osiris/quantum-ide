# Execution and trust-boundary map

```
Browser (untrusted; any field it sends is a claim)
  |  Supabase session cookie (httpOnly:false, QAL-SEC-005) or Bearer user JWT
  v
proxy.ts ── pages: redirect to /auth if no valid claims
  |          API:  cookie refresh only
  v
API route handlers (each enforces its own auth)
  |-- public, no auth ............ /api/quantum/run, /api/osiris/tasks, /api/osiris/substrate/dispatch,
  |                                /api/verify/zenodo, /api/osiris/auth/sso-lookup (service key, minimal output),
  |                                /api/osiris/integrations/google-readonly (operator creds now local-only, QAL-SEC-002)
  |-- refusal stubs (503) ........ 19 routes, no side effects
  |-- secret-authenticated ....... billing/webhook (Stripe signature), osiris/webhooks/github (HMAC),
  |                                mcp (bearer token), integrations/zenodo/mint-pr (static token, QAL-SEC-009)
  |-- local-only ................. workbench/*, mission, agents/task, code-runs: refuse VERCEL=1 and non-loopback Host
  |                                -> loopback OSIRIS API with server token
  `-- signed-in (31) ............. supabase.auth.getUser() -> RLS-scoped queries
        |
        |-- /api/osiris/approvals  -> HMAC token (Production only has the secret)
        |-- /api/osiris/cli        -> quota RPC -> approval gate (Tier>=2: verified token only, QAL-SEC-001)
        |                             -> Tier 3 role check (owner/admin/operator)
        |                             -> in-process TS simulator | worker (OSIRIS_CLI_WORKER_URL, unset in Vercel)
        |-- /api/osiris/integrations, oauth/* -> vault (AES-256-GCM, env master key, QAL-SEC-006)
        `-- copilot / council / research-radar -> model providers (slice 3)
  v
Supabase Postgres (production project; also used by Preview/Development, QAL-SEC-004)
  RLS on every public table; helpers is_org_member / has_org_role (SECURITY DEFINER, membership-checked)

Off-site, user's own machine: browser -> http://127.0.0.1:8788 osiris-cli capsule handler
  (unsigned browser capsules; hardware=true needs a local Ed25519 countersignature per the UI text; not tested here)
```

Privileged operations and their gates (as found):

| Operation | Gate | Server-side? |
|---|---|---|
| Physical QPU submit via site (`submit`, Tier 3) | verified HMAC token + owner/admin/operator role; no worker configured in Vercel | yes |
| `hardware=true (CLI)` checkbox | none needed: it never reaches the site's server | n/a |
| `/api/dnalang-quantum/submit` hardware mode | always refused | yes |
| BlueQubit hardware (worker script) | operator authorization token + `OSIRIS_HARDWARE_AUTHORIZED=1` + key | yes (worker) |
| Store/rotate BYOK secret | owner/admin via RLS + route role check | yes |
| Change member roles | RLS `members_manage` (admin can self-promote, QAL-SEC-003) | yes (flawed) |

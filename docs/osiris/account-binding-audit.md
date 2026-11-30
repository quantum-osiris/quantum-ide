# Account Binding Audit — Iteration A

Rule applied: a matching email string is **not** treated as proof of ownership. Each binding below is the
principal the tool actually authenticated as.

| Provider | Authenticated principal | Email on principal | Controls | Gmail = owner? |
|---|---|---|---|---|
| GitHub (gh CLI) | `quantum-osiris` (id 354534380); scopes `repo, workflow, read:org, gist` | `quantumosiris@yahoo.com` | ADMIN on `quantum-osiris/quantum-ide`, `quantum-osiris/osiris-cli`; READ on `osiris-dnalang/*`, `devinphillipdavis/*`, `osirisdnalang-spec/*` | **No** — GitHub org owner is a different account |
| Vercel (MCP) | `osirisdnalang-3344` (`HYYr9OphZH8mhqscZhXgNtiE`), Hobby plan | `osiris.dnalang@gmail.com` | team `team_Cu8zq0Mzr8KWCHtkgs0HHbHW`, project `quantum-ide`, domain `quantumagentlab.com` | **Yes** (VERIFIED) |
| Supabase (MCP) | org `vercel_icfg_NwNpP0R0tQbVw91fALg9XDXY` ("osirisdnalang-3344's projects") | via Vercel Marketplace integration | projects `osiris` (active), `supabase-apricot-feather` (inactive) | **Yes, indirectly** — Supabase org is owned through the Vercel integration |
| Google Drive (MCP) | `osiris.dnalang@gmail.com` | same | My Drive docs | **Yes** |
| Google Drive #2 (MCP) | `devin@quantumosiris.com` | same | not inspected | separate Workspace identity |
| IBM Quantum | not authenticated this session | — | token present in `~/.env.local` | **BLOCKED** (deliberately not used) |
| Supabase Auth user UUID for Gmail | not queried (would require reading `auth.users`) | — | — | **BLOCKED** pending approval to run a read-only SQL |

## Findings requiring owner decision

1. **Production provenance gap (HIGH).** `quantumagentlab.com` serves `dpl_BtqYp5iUrFPxSbZTroagy3b8FCMx`
   (2026-11-24, `source: redeploy`, no git SHA). Last git-attributed prod deploy is `main@7c593bb`. Confirm in the
   Vercel inspector which deployment was redeployed; until then production commit = UNVERIFIED.
2. **Split identity.** GitHub (`quantum-osiris`, Yahoo) and Vercel/Supabase/Drive (Gmail) are different
   principals. The Vercel Git integration (`importFlowGitNamespaceId 128574150`) must be checked to confirm
   which GitHub namespace is linked; with a different GitHub owner, git-push deploys may not be connected —
   consistent with the CLI redeploys.
3. **Supabase anon can execute SECURITY DEFINER RPCs (MEDIUM).** Advisor: `consume_org_quota`, `has_org_role`,
   `is_org_member` are executable by `anon`. Migration `20261121000002` does `revoke … from public` +
   `grant … to authenticated`, but Supabase grants `anon` explicitly by default, so `revoke from public` does not
   remove it. Fix (draft only, not applied): `revoke execute … from anon;`. Also: leaked-password protection is off.
4. **IBM token on disk.** `IBM_QUANTUM_TOKEN` sits in `~/.env.local` next to a Vercel OIDC token. Any agent or
   script running as `osiris` can read it. Recommend moving it to a dedicated credential store and keeping it
   out of the Vercel `development` env pull.
5. **Inactive Supabase project** `supabase-apricot-feather` — leave alone; confirm it is not referenced anywhere.

## Not done (by design)

No pushes, deploys, migrations, Drive writes, SQL against `auth.*`, or IBM calls.

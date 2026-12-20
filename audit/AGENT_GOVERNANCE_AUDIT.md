# Agent governance audit (Phase 6)

Baseline: main at `f1c4bd7` (after PR #72). Static reading of the code plus two read-only aggregate queries on the
production database. Statuses as in `audit/SECURITY_FINDINGS.md`.

## Capability map (as found)

| Capability | Where | Gate |
|---|---|---|
| Copilot Tier 1 tools (parse, lower, metrics, optimize, equivalence, simulate, verify receipt, QEC synthesis, ledger search) | `app/api/osiris/copilot/route.ts`, `lib/osiris/copilot-tools.ts` | signed-in user, org visible under RLS, token quota; run in-process, `hardware: false` |
| Copilot editor patches | `validatePatchApplication` | stale-buffer SHA check; refuses `NOT_EQUIVALENT`; anything other than `UNITARY_EQUIVALENT` needs explicit user confirmation |
| Copilot Tier 3 tools: `request_qpu_submission`, `create_github_pr`, `create_zenodo_deposit` | Copilot route | the tools only return `AWAITING_APPROVAL_TOKEN` proposals; execution needs `/api/osiris/approvals` (owner/admin/operator for Tier 3) and then the executing route, which since PR #72 accepts only a verified token |
| Shell | `/api/osiris/workbench/terminal` | allow-list of 8 read-only commands, local-only (refused on Vercel); worker runs `sim` only with `shell=False` |
| Git / GitHub writes | `/api/osiris/github/pr-export` | Tier 3 approval token (not re-read line by line here) |
| Database writes | user-scoped clients under RLS; service-key writer for `cli_runs` | see QAL-AGT-003 |
| External MCP agents | `/api/mcp` (`mcp.quantumosiris.com` is on the production project) | one static bearer token; read-only tools; workspace tools read with a secret key |
| Hardware submission | Tier 3 `submit` | verified token + role; no worker configured in Vercel; in-repo worker refuses anything but `sim` |

No tool found that lets a model edit authorization policy, read decrypted provider keys into its context, or run a
production shell.

## Findings

### QAL-AGT-001 — MCP workspace tools read every owner's projects when no owner is configured

- **Evidence:** `lib/osiris/mcp-server.ts` reads `osiris_projects`, `osiris_tasks` and `osiris_dispositions` with
  `OSIRIS_MCP_SUPABASE_SECRET_KEY` (bypasses RLS). The owner filter is applied only if `OSIRIS_MCP_OWNER_ID` is a
  UUID. Vercel has `OSIRIS_MCP_TOKEN` and `OSIRIS_MCP_SUPABASE_SECRET_KEY` but no `OSIRIS_MCP_OWNER_ID` (names only).
  Tasks and dispositions are fetched by project id without an owner filter.
- **Exposure today:** the production table holds 3 projects from 1 owner (aggregate query), so no other tenant's
  data was exposed. It becomes a cross-tenant read for anyone holding the MCP token once a second user creates a
  project.
- **Correction:** `workspaceReady()` now refuses until `OSIRIS_MCP_OWNER_ID` is a UUID, so no request reaches the
  store without the owner filter. Test: `tests/audit-agent-governance.test.mjs` (fails on the old code).
- **Effect to plan for:** after this merges, the MCP workspace tools return "disabled" on production until
  `OSIRIS_MCP_OWNER_ID` is set in Vercel to the owner's user id. The other MCP tools are unaffected.
- **Status:** REMEDIATED (branch `audit/agent-governance`).

### QAL-AGT-002 — MCP authentication is one shared static token

- One `OSIRIS_MCP_TOKEN` (Production and Preview targets) authorizes every MCP client, with no per-client identity,
  scope or expiry. Comparison is constant-time over SHA-256 digests. Tools are read-only.
- **Status:** CONFIRMED, UNRESOLVED (design decision: per-client tokens or OAuth for MCP).

### QAL-AGT-003 — Service-key `cli_runs` writes trust the browser's `workspaceId`

- `/api/osiris/copilot` and the non-ledger path of `/api/osiris/cli` insert `cli_runs` rows with the secret-key
  writer. `orgId` is checked under RLS first, but `workspaceId` is never checked against that organisation, so a row
  in the caller's org can name another org's workspace id. No data from the other org is read or changed.
- **Status:** CONFIRMED, UNRESOLVED (low; verify `workspaces.org_id = orgId` before the write).

### QAL-AGT-004 — Removed creators keep organisation access in org-visibility checks

- Live policy `orgs_select` allows `is_org_member(id) OR created_by = auth.uid()`. Routes that gate on "can I select
  this organisation" (Copilot, CLI) therefore still pass for a creator who was later removed from
  `organization_members`. Tier 3 role checks read `organization_members` and are not affected.
- **Status:** CONFIRMED (policy text), UNRESOLVED.

### QAL-AGT-005 — Approval tokens are self-issued

- `/api/osiris/approvals` issues a token to the same signed-in user who asks for it (role-checked for Tier 3), with
  a 1-use replay guard. It is a confirmation click with an audit trail, not an independent second approver.
- **Status:** CONFIRMED, UNRESOLVED (design decision; matches a single-operator deployment).

## Not tested

- Adversarial prompt injection through Zenodo, GitHub or Research Radar content placed in the model's context. The
  gate above means injected text can at most produce a Tier 3 proposal that waits for the user's approval click.
- Whether provider API calls could leak a decrypted BYOK key into model context or logs (provider code not read).
- `/api/osiris/org/governance` PATCH and `/api/osiris/github/pr-export` line by line.

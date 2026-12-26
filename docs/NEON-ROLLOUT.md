# Quantum Agent Lab Neon rollout

Neon stores editor projects, immutable revisions, server-simulated research runs and receipt ledgers. See [HORUS workspace access](HORUS_WORKSPACES.md) for managed login and signed-in history. Project source is confidential. Keep plaintext credentials out of editor state, database payloads, receipts and logs.

## Native Workbench cutover

With `QAL_IDENTITY_BACKEND=neon`, the Workbench, Settings and Integrations use the same managed login. Enter through `/?account=neon`. Email codes require `HORUS_NEON_OTP=1`, a trusted origin and a pre-approved subject. Passwords and sessions do not transfer. Workspace membership and organization administration are separate database grants. Test both independently with the restricted runtime role.

1. Rehearse on an isolated deployment with a dedicated database, Auth URL, runtime role and exact trusted preview origins. Disable public signup. Verify the complete set of mappings, including revoked accounts and SSO restrictions. Never use a production credential in a preview.
2. Back up the target. Pause writes to the migrating records. Compare canonical row counts and digests against the restricted transition snapshot for every in-scope table. Investigate missing tables, newly populated legacy tables and live queue entries before proceeding. Keep shared and unrelated data untouched.
3. On a prepared 001–004 database with matching projects and subjects, rehearse 005–008 and `scripts/promote-neon-snapshots.sql` together inside one owner transaction with a deliberate rollback. Check actor mapping, typed parity and membership joins. Apply once only after successful rehearsal. Rehearse and apply 009–010 for the restricted sync and session writers. Do not rerun the promotion on populated native tables.
4. Verify the runtime role cannot read transition snapshots, and confirm owner, viewer, revoked, cross-tenant and SSO cases. Enable `FF_NEON_WRITE`, `FF_NEON_HORUS_WORKSPACES`, `FF_NEON_RESEARCH` and `FF_NEON_RECEIPTS` with value `1` alongside native identity. Use a fresh build because the layout also selects the identity provider. Test the signed-out challenge and protected routes on each deployed origin.
5. Reconcile native writes before any rollback. Preserve receipts and revision history, and restore backups into isolation for inspection. Never restore over later edits or assume the old store has new native writes.

Keep legacy access for previous-account history, personal BlueQubit, Mission Control, Council, queued CLI, publishing, marketplace, plugins, webhooks, realtime and billing reconciliation. Native checkout is unavailable while billing reconciliation is legacy. Native audit exports declare omitted legacy sources. Do not revoke shared Supabase access based on Workbench parity alone.

## Earlier dual-store rollout

The remaining projection and shadow instructions describe the Supabase-identity compatibility path. Native project writes do not require this projection.

## Configuration

| Setting | Behavior with value 1 |
| --- | --- |
| FF_NEON_SHADOW | Compare the active 50-project listing against Neon. Log counts and equality only. An unavailable shadow leaves Supabase serving requests. |
| FF_NEON_WRITE | Read and write editor projects on Neon. A primary failure returns an error. Mirror committed revisions into Supabase for CLI, queue, publication and marketplace references. |
| FF_NEON_RESEARCH | Enable GET and POST on `/api/osiris/research-projects`. Use the existing research dispatcher inside one database transaction. Client-supplied run attestations are refused. |
| FF_NEON_RECEIPTS | Use the separate Neon execution stream at `/api/osiris/execution-receipts`. Accept unsigned, non-hardware records only. |
| NEXT_PUBLIC_FF_EVIDENCE_V3 | Build the browser workbench with versioned 1Q and 2Q depolarization and readout channels. Rebuild to switch back. |

All flags default off. V2 readers and original preimages remain supported. A valid hash proves integrity of the encoded values only. External entry hashes are references. The server research audit chain binds project, run, actor, source receipt, sequence and prior digest. A database owner can still change DDL. Independent external checkpoints are required to detect privileged rewrites.

## Verification before promotion

Use Node 24 and the repository's pinned pnpm. Start with an isolated checkout without production environment files. Run from the root.

```bash
pnpm install --frozen-lockfile
python3 -m pip install -r worker/requirements-signatures.txt
pnpm test
pnpm test:worker
pnpm exec tsc --noEmit
pnpm lint
pnpm build
```

The local rehearsal requires PostgreSQL 15+ including `pgcrypto`, client tools and OpenSSL. Use a non-root account. It creates its own cluster on loopback, executes both migrations, tests RLS and concurrency, exercises the actual Next routes with synthetic Supabase identity and projection, then tests a 101-project import, repeat and rollback. It removes only its own temporary cluster.

```bash
export PATH="$(pg_config --bindir):$PATH"
bash scripts/check-neon-local.sh
```

For the hosted gate, authenticate the official Neon CLI (`neonctl` 9.23) using the appropriate operator account. Select the project and explicit parent by ID. Keep login material out of terminal history. The runner creates a schema-only child named `qal-check-<random>` with a four-hour expiry, checks the parent, endpoint and expiry, then creates a new `qal_test_*` database and a one-hour non-owner application login. It supplies the direct URL only to the migrator. Child processes get a pooled TLS connection. The runner never changes the parent. Verify the child is listed for expiry in the console. Branch creation consumes project resources.

```bash
NEON_PROJECT_ID='<project-id>' NEON_PARENT_BRANCH_ID='<br-id>' pnpm test:neon
```

The expected output includes 11 database groups and 34 HTTP requests across disabled flags, a failed shadow, an unavailable primary and enabled routes. The HTTP fixture uses synthetic Supabase identities even on Neon. In an isolated Vercel **preview** with a separate Supabase test project, repeat sign-in by cookie and bearer token with two tenants, a read-only viewer and membership removal. Check save, edit, reload, duplicate request, stale revision, archive, DOI visibility, run, receipt export, independent Python verification and no private response caching. Exercise projection failure and retry. Verify no provider dispatch. Run Playwright against both production builds, setting `NEXT_PUBLIC_FF_EVIDENCE_V3` identically at build and test time. The two live HORUS tests require a real local model and service.

## Target migration and operational controls

1. Confirm the intended Neon project, region, retention, PITR and backups. Use a dedicated database and a direct TLS migrator connection. Check migration history. For a new database apply `db/migrations/001_neon_research_projects.sql` followed by `002_neon_workspace.sql` once using `psql -X -v ON_ERROR_STOP=1`. On existing schemas audit for inconsistent organization/lineage references before applying 002. Never run these migrations against the Supabase database.
2. Use a dedicated SQL-created runtime login with `NOINHERIT NOCREATEDB NOCREATEROLE NOBYPASSRLS` and grant only `qal_app`. Set its password using a protected provisioning process. Keep the owner, Neon API credentials and migration login out of Vercel. Set only `NEON_DATABASE_URL` to the pooled runtime connection in the intended environment. The server validates the TLS peer, verifies Supabase membership for each request, assumes `qal_app` and scopes tenant claims to a transaction. The application is trusted to establish these claims. A compromised application login could forge context. Never provide a general SQL interface with this role.
3. Freeze legacy project writes, including direct clients. Inventory all organizations and compare source counts, including archives. For each organization supply `QAL_IMPORT_ORG`, the exact direct Neon endpoint ID `QAL_IMPORT_ENDPOINT`, an ephemeral direct `QAL_IMPORT_DIRECT_URL` with only `qal_import` membership and a read-only `QAL_SOURCE_READ_URL` permitted to see every source project in scope. The source connection supports direct Supabase and its session pooler on 5432. Use the provider CA where required. Run `node scripts/neon-project-transfer.mjs --apply` and again with `--check`. The job uses a consistent source snapshot and a single target transaction per organization. Existing differing rows, missing sync marks, extra rows and oversized sources abort. Resolve discrepancies before proceeding. Revoke the import grant afterward.
4. Compare primary and shadow on preview. Recheck full counts under a write freeze. Activate only the features whose hosted tests passed. Keep legacy execution receipts authoritative for any organization with existing records until a verified history import, ledger-head reconciliation and trusted recorder are available. Do not switch the global execution flag for mixed populations. No signed or hardware history is migrated by this job.
5. Use a UUID `Idempotency-Key` for every create/edit and `expectedRevision` for edits. Retrying the same key and body replays the committed result and retries projection. `compatibilitySync: pending` means primary data is durable but dependent features may lag. Reconcile the latest revision as the original authorized user and verify any downstream publication before rollback. An application request and a Supabase projection are separate transactions.
6. Before reverting primary writes, freeze edits, enumerate pending rows with the scoped query below, drain them and check full parity including timestamps and publication metadata. Keep Neon primary if parity fails. Disable the affected flags, redeploy the last verified build and retest sign-in, listing, save and verify. Retain both histories. Never drop evidence as a rollback.

```sql
select p.org_id, p.id, p.revision, s.revision as synced
from qal.projects p
left join qal.project_sync s on s.org_id=p.org_id and s.project_id=p.id
where s.revision is distinct from p.revision;
```

Run this query with a tenant context or an authorized audit role. A role with no effective RLS access can produce a misleading empty result. Confirm the visible tenant count first.

References include [Neon branching](https://neon.com/docs/manage/branches), [PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) and [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785). The server uses `pg` (MIT). The Python signing dependency is dual-licensed under Apache-2.0 or BSD-3-Clause.

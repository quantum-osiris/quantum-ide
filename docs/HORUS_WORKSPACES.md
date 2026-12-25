# HORUS workspace access and revision storage

The Workbench uses managed Neon Auth and a private Neon database for project history. A verified login establishes the user UUID. The database supplies the role for each organization and workspace. Login never creates a membership. Email addresses, browser headers and roles on an identity profile cannot grant access.

## Configure an isolated branch

1. Enable managed Neon Auth on the intended branch and configure its trusted web origin. Set up email and password login with email verification. Use an independently verified Neon Auth user on that branch. Do not copy legacy sessions, join users by email, or point this service at a production database during rehearsal.
2. Review the PostgreSQL 15+ migrations in `db/migrations`. Apply `001_neon_research_projects.sql`, `002_neon_workspace.sql`, then `003_horus_workspaces.sql` once in order with a direct migration connection. For a migrated deployment apply `004_horus_import.sql` after 003 with managed Auth present. Skip migrations that already exist. Keep the migration role separate from the application. These files target Neon.
3. Grant the dedicated non-owner runtime login only `qal_app`. Follow [Neon rollout](NEON-ROLLOUT.md) for the pooled TLS connection and runtime role restrictions. Keep the importer and migration credentials out of the app.
4. Configure the server settings below. Assign a membership using the operator procedure. Check sign-in, role, history, save, reload and sign-out on the isolated branch before enabling additional users.

| Server setting | Purpose |
| --- | --- |
| `NEON_AUTH_BASE_URL` | Managed HTTPS branch endpoint under `neon.tech` including its database path and final `/auth`. |
| `NEON_DATABASE_URL` | Pooled TLS URL for the restricted runtime login on the same branch and database. |
| `HORUS_NEON_OTP` | Set to `1` after 004 and subject reconciliation to enable codes for approved imports. |
| `FF_NEON_HORUS_WORKSPACES` | Set to `1` to enable workspace history and writes. Disabled by default. |

Keep these values in the server secret store. The app never needs administrator connection details or the designated administrator's email as configuration.

The server calls managed Neon Auth for sign-in, session lookup and sign-out. It stores the provider's opaque session token in a host-only `__Host-horus-neon` cookie with Secure, HttpOnly and SameSite=Lax. Use HTTPS. No locally signed session cache or app cookie secret is required. Each protected request checks the current provider session with cookie caching and rolling refresh disabled. Sign in again when the session expires. Logout calls the provider and confirms session invalidation before clearing the cookie. A failed confirmation leaves the session available for retry.

## Migrate existing identities and project history

Match a verified source subject to an independently provisioned, unique managed Neon user ID. The restricted `qal_transition.subjects` mapping also binds the normalized address digest. Import existing authorized memberships only. An account without an assignment remains unassigned. Keep public table snapshots and provider envelopes private. Never import credentials for user sign-in, old sessions, or service roles. Verify table counts and digests at the cutover boundary.

Use **Sign in to Neon** at `/?account=neon` to request a six-digit email code. A generic response conceals whether the address is registered. The web app only forwards requests for mapped users. A verified session must match both the mapped subject and address. A staged membership remains unusable until verification. Removal, revocation, a changed address or a provider ban must deny access. Email delivery is user-initiated. Passwords from the previous service do not transfer.

Retain all editor rows in `qal.projects`, including blanks and archives. For an initial history import, stream only nonempty active projects with validated `neon_owner` mappings to `node scripts/convert-horus-projects.mjs` in a private process. Its output contains confidential project source. Import it once into the corresponding owner and workspace, check every entry digest, and do not fabricate run or receipt history. These independent snapshots do not track future changes in the old editor.

## Provision one workspace administrator

Run [the operator CLI](../scripts/provision-horus-admin.mjs) from a trusted operator machine with Node 24 and the project's dependencies installed. It runs outside the web app. The tool does not create users, verify email, reset credentials, modify Neon Auth, assign an owner role or grant PostgreSQL privileges.

Use the table owner that applied migration 003. It needs full read visibility into `neon_auth."user"` and the provisioning policy on `qal.horus_memberships`. The CLI assumes the managed Better Auth schema with UUID `id`, `email` and boolean `"emailVerified"`. A schema mismatch, partial Auth visibility, runtime role or missing permission stops the operation. Never grant the application role these operator permissions.

Confirm the intended branch, database and account in Neon. Verify the user UUID and address independently, then supply the following values through an ephemeral operator environment. Keep them out of shell history, command arguments, source control, application variables and build logs.

| Operator setting | Required value |
| --- | --- |
| `HORUS_ADMIN_DIRECT_URL` | Direct TLS connection URL for the migration role. |
| `HORUS_ADMIN_HOST` | Exact non-pooled endpoint hostname, independently confirmed for this branch. |
| `HORUS_ADMIN_DATABASE` | Exact database name. |
| `HORUS_ADMIN_USER_ID` | Lowercase UUID from the intended managed Neon Auth account. |
| `HORUS_ADMIN_EMAIL` | The same account's verified email address. |
| `HORUS_ADMIN_ORG_ID` | Explicit lowercase organization UUID. |
| `HORUS_ADMIN_WORKSPACE_ID` | Explicit lowercase workspace UUID within the organization. |

Review the proposal first. The default command is equivalent to `--check`. Both use a read-only database transaction.

```sh
node scripts/provision-horus-admin.mjs --check
```

Only a single verified, unbanned identity matching both ID and case-insensitive email qualifies. Ambiguous matches, unknown workspace IDs and mismatched organizations fail closed. A result of `WOULD_ADD_ADMIN` or `WOULD_PROMOTE_MEMBER` describes the pending change. `ALREADY_ADMIN` and `OWNER_RETAINED` require no change.

For a **new workspace with no memberships**, choose fresh explicit organization and workspace UUIDs or the intended existing organization UUID and a fresh workspace UUID. The first membership establishes the scope. Add `--initialize-workspace` to the check and apply commands only for this case. Never use initialization to work around a scope mismatch.

Once approved for the target, apply the single membership assignment and check the result again.

```sh
node scripts/provision-horus-admin.mjs --apply
node scripts/provision-horus-admin.mjs --check
```

The apply transaction rechecks the target. It can insert one `admin` row or promote an existing viewer, member or operator in that scope. It preserves owners and leaves all other scopes unchanged. Repeating the command is safe. Clear the temporary operator environment after use.

In Workbench, open **Workspace account**, sign in, and compare the displayed account, organization, workspace and verified role with the intended assignment. Requests without a scope use the earliest membership, with organization and workspace UUIDs breaking ties. Use `GET /api/horus/identity?orgId=<uuid>&workspaceId=<uuid>` in the authenticated app for a specific membership. A user without a membership can sign out. Administrator access does not expose another user's projects or authorize hardware jobs, spending or credential management. See [Backend checks](HORUS_BACKENDS.md) for the separate provider controls.

## Data and integrity

- `GET /api/horus/workspaces` lists private project heads. The same endpoint accepts `id` for a snapshot, `revision` for a specific revision, and `id` with `history=1` for history. Lists use `offset` and return `nextOffset`.
- Each POST supplies a UUID `Idempotency-Key`, exact owner and tenant scope, the current expected revision, a bounded multi-file Studio document and optionally a matching observation. A new project starts with expected revision zero. A stale revision or changed replay returns HTTP 409. Keep local changes, reopen history or save a copy.
- `qal.horus_workspace_revisions` is append-only. Owner-specific row security and membership checks also cover the security-invoker circuit and execution-trace views. Viewers cannot write. SQL checks the predecessor indices, source binding, counts and SHA-256 links. The server and browser use the same RFC 8785 envelopes. Trace links skip revisions without observations.
- Client observations can only be `[SIM]`, `[ASSERTED]` or `[FIXTURE]`. These are unsigned. The route rejects `[QPU]`. A hash detects changes against a trusted digest. Independent checkpoints are needed to detect privileged replacement or truncation of a complete history.

To suspend access, remove or downgrade the exact membership through the migration operator. This preserves revision history. Deleting a membership prevents access until the corresponding membership is restored. To suspend the entire history API, disable `FF_NEON_HORUS_WORKSPACES`. Disable independent provider checks separately. Account sessions can still be signed out.

## Rehearse without hosted services

```sh
node scripts/run-tests.mjs tests/horus-workspaces.test.mjs
QAL_LOCAL_PG_BIN="$(pg_config --bindir)" node scripts/run-tests.mjs tests/horus-workspaces-postgres.mjs
pnpm exec playwright test tests/e2e/horus-account.spec.ts
```

The PostgreSQL test needs local PostgreSQL 15+ binaries with pgcrypto, a non-root user and permission to create a private socket in a temporary directory. It creates a fresh cluster without TCP listeners, uses synthetic identities and removes that cluster after testing. A missing `QAL_LOCAL_PG_BIN` skips that test. The browser test needs the app running at the configured Playwright base URL. These tests mock managed Auth and do not prove that any hosted branch or individual account is configured.

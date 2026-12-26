# Personal BlueQubit SQL review

**Status · local review only.** These files do not run automatically. No database has been migrated by this work. The hosted feature must remain disabled until database, worker, browser and authenticated provider checks pass independently.

## History decision

At Quantum Agent Lab revision `9db2589`, the linked project had 16 migration versions and the repository had 15. Thirteen version IDs matched. Version equality alone does not establish identical SQL.

| Versions | Evidence | Required treatment |
| --- | --- | --- |
| 20261205151314 and 20261219054936 | Linked project only until Dec 25, 2026. 20261219054936 is applied from `quantum-osiris/late-night-sage-private`, which shares this Supabase project; 20261205151314 is a `session_store_test` schema. | Recovered read-only from `supabase_migrations.schema_migrations` into `supabase/migrations/` with their original IDs and names, byte-identical to the applied statements (MD5 c696f21268080352390ee2773b32517f and 8430340119b917e414383fada63c4008). This is a deliberate exception to keeping unrelated bodies out, so that the Supabase Preview history check matches the linked project. Change them only in their owning projects. |
| 20261206000001 and 20261207021841 | Repository and linked project respectively. Both refer to the Google and BlueQubit provider migration. The live constraint includes both provider names. | The remote statement and local SQL match after excluding local header comments, CRs and outer delimiters. Both resolve to SHA-256 9afce78fa03ec49453662e92c42ca4261e1eb2aec59c550b39ae09c9a742a3cf. All 11 ordered provider names match the active constraint. The local file was renamed (content unchanged) to the applied version 20261207021841 on Dec 25, 2026. Do not replay or rewrite this migration. |
| 20261213000001 | Repository only. The linked database lacked both target tables, the reserve RPC and the membership function its policies reference. Moved out of `supabase/migrations/` to `reserve_bluequbit_quota_20261213000001.sql` here, because a fresh replay (the Supabase preview branch) stops at its first policy with `function public.is_workspace_member(uuid) does not exist`. | Do not mark this version applied. A fresh disposable reset can review the replacement below. Existing installations require a separate forward migration that restricts all prior grants and write policies. |

Do not run a blind push or use empty placeholders. Do not rewrite remote migration history to make a preview succeed. An authorized database owner must reconcile a full schema diff on an isolated branch and review privileges, dependencies and backup recovery before any remote change. An unrelated application appears to share the Supabase project. Restrict access and rollback plans accordingly.

## Disposable qualification

Use an isolated, empty local Supabase database with no external hooks. Inspect the installed tool's help before using options. Keep ON_ERROR_STOP enabled on the psql connection. No production connection string belongs in a command, file, browser or chat.

1. Inspect `bluequbit_preflight.sql` against the disposable schema. Start with the existing project schema through the preceding provider migration. For an upgrade rehearsal, also restore a sanitized schema-only snapshot from the reconciled environment. Do not copy credential or application data.
2. For the fresh reset only, set `qal.test_scope` to `disposable` in the isolated psql session. Substitute `legacy_quota_disposable.sql` for the unapplied quota step in that session. This file refuses existing legacy objects and leaves public users with no access to quota writes. It creates no permissive workspace helper. It must never be inserted into the tracked historical migration directory or used on the hosted project.
3. Inspect and execute `bluequbit_personal.sql` on the isolated empty schema. The candidate creates a new private schema and fails if it already exists. The surrounding transaction must succeed as one unit. No historical provider keys are imported. The legacy tables are not a prerequisite for the personal CPU path.
4. Repeat the preflight. The service role must be the only API role able to execute the public queue RPC. There must be no browser writes to either legacy quota object, no elevated queue functions, and RLS must be enabled on each private table. Keep `qal_bq` outside exposed schemas.
5. Run `tests/bluequbit_roles.sql` on a disposable instance under a role that can switch to the actual API roles. The script requires the disposable-session setting and an empty queue. It checks membership, project ownership, idempotency, holds, expiry, cancel, result integrity, rotation, revoke and role permissions. It also rejects unknown IR fields, simulates a short ledger during expiry, and exercises expired, retried and acknowledged cancel commands in isolated subtransactions. It rolls back all fixtures. A local PostgreSQL transaction test cannot prove an SDK call or a real browser request.
6. In a separate isolated multi-session run, race two approvals with one ID, two different approvals against the last available shots, and two worker claims. Check exactly one debit per accepted job, no negative remaining allowance, and at most one lease per task. Terminate the worker before and after marking a job. Confirm re-lease only before the mark and a hold after it. Confirm readiness drops when claims stop.
7. Run database advisors and review all findings. Generate a new migration using the installed CLI against the tested local schema only. Compare clean and upgrade results before authorization to apply them. The candidate does not resolve the existing remote history mismatch by itself.

## Operational limits

Only the authenticated web server resolves the user's identity. Its service client rechecks membership on the database boundary. Never use a user-session client for the RPC. A queued worker receives a bounded lease through the authenticated worker endpoint, then requests the credential separately. The worker has no Supabase service secret. No plaintext user key enters SQL.

A connection test is valid for 24 hours. Claims provide a 90-second heartbeat. Leases last 120 seconds, previews expire after ten minutes, and no new submission may start in a later billing month using an old reservation. The web route should display the preview expiry before approval. Three transient retries use bounded delays. The digest marker is the irreversible boundary. A lost acknowledgement holds the job for manual provider reconciliation. No automatic resubmission or guessed refund is allowed.

The CPU path accepts only an explicit zero-dollar estimate, followed by the worker's fresh zero-cost check. The provider's enforcement of a zero-dollar spending ceiling still requires qualification. Unknown or nonzero completion costs cannot produce a completed result. An unresolved financial hold blocks new approvals in that workspace. A cancellation after dispatch conservatively retains its shot debit. A confirmed cancellation before dispatch releases the shot debit exactly once. The requests counter still records that approved request.

A missing or insufficient ledger row during a refund puts that job into `review` with `LEDGER_MISMATCH`. The original month and hold remain available for reconciliation. Other jobs can still be claimed. Check the organization ledger against the approved and marked jobs before authorizing corrections.

Claiming a cancellation lease does not assert delivery. A worker that acknowledges sending a cancellation and sees an active job switches to polling for its terminal result. An expired cancel lease or a transient failure during cancellation yields `CANCEL_UNCONFIRMED`. Check the provider job ID and actual status before reconciling. Neither the cancellation nor the original submission is repeated automatically.

Limits are 1–4,096 shots per job, eight outstanding checks or previews per member and workspace, 16,384 shots per user per workspace per UTC month and 49,152 shots per workspace per UTC month. The existing organization shot ledger adds its own ceiling. No member-facing API can increase these caps. Service-side writes use a short transaction-level advisory lock. The ledger update uses the same usage row as existing requests. No external call takes place inside a transaction. Load-test contention before increasing throughput.

## Rollback

Disable new submissions and drain already marked work under supervision. Preserve the ID and result of every accepted provider job and retain unresolved reservations for manual review. Roll back the web and worker release independently. Leave protected records in place. Restrict the service RPC if necessary under an approved database change. Any deletion or restoration of user data requires a separate reviewed operation. Review retention and access removal before rollout, including encrypted backup retention and the private history of frozen project revisions.

## HORUS Studio projects (`horus_studio_projects.sql`)

**Status · local review only.** Moved here from `supabase/migrations/` so it cannot be applied by a migration push before review. It creates `public.horus_studio_projects` (owner-only RLS, forced; `authenticated` may select/delete and insert or update only `project`; anonymous JWTs refused; a trigger bumps `revision`). It has not been run against any database. Qualify it on a disposable local Supabase instance with two accounts before generating a real migration, and reconcile the remote history mismatch above first.

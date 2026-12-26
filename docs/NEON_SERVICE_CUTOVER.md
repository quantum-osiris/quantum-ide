# Quantum Agent Lab service cutover

The web runtime uses one session authority per deployment. With `QAL_IDENTITY_BACKEND=neon`, the legacy auth routes redirect to `/?account=neon`, the proxy skips Supabase claims, and the legacy workspace client is disabled. A failing Neon request stays on Neon. No change to another application's Supabase access is necessary.

## Preflight

1. Check the current Git revision, protect any uncommitted files and take a restorable Neon branch or snapshot. Preserve the restricted source transfer snapshot. Never copy credentials into source control, deploy logs or a preview.
2. Reconcile only the approved QAL relation list. Compare row counts and SHA-256 digests of canonical, sorted JSONB rows between the source and the private archive. Verify the stored text digest for each snapshot. Check the mapped Neon Auth subject and normalized email digest, workspace grants and tenant roles. Stop for any unreviewed source drift, unmapped owner, new source table or live queue item. Leave other schemas, buckets, data and access unchanged.
3. Compare populated rows to their typed Neon equivalents under the approved subject map. Project revision counters and timestamps are managed by the destination. Existing project authorship is immutable. A new nullable CLI engine ID is absent from the old schema. The empty legacy execution_receipts_v2 source is served by the existing qal.execution_receipts ledger. Do not rerun the historical promotion or replace newer receipts.
4. Use an isolated Neon project with synthetic records for previews. Run the SQL files in order inside one transaction, removing only each file's outer BEGIN and COMMIT. Force a rollback, check absence of new objects, then apply once. The first ten migrations and Neon Auth are prerequisites. Review the role and function grants. An unsupported command, disabled account or unverified session must fail closed.

## Migration order and runtime

| Migration | Main changes |
| --- | --- |
| 011_mission.sql | Mission Control tasks, proposal leases, dispositions, developer grants, OAuth rotation and archive tables |
| 012_personal.sql | Owner-scoped captures, sealed personal keys, CPU accounting, simulator leases and evidence |
| 013_publication.sql | Independent verification, DOI records, proof publication, research memory and marketplace |
| 014_services.sql | Council runs, plugins, webhook deliveries, repository bindings, queue limits, presence and billing events |

Use a pooled runtime credential with only the qal_app group grant. Keep the four FF_NEON flags, Neon Auth base URL and HORUS_NEON_OTP enabled. Use the verified Neon UUID for OSIRIS_MCP_NEON_OWNER_ID. The old owner setting remains available to the legacy deployment. The MCP endpoint still requires its bearer. A repository must have an explicit administrator-reviewed entry in qal.github_project_bindings before its signed PR deliveries can use a tenant credential. Stripe requires its own signing secret, checkout credentials and price IDs. Neither a successful migration nor a configured key proves provider availability.

## Worker processes

Set QAL_IDENTITY_BACKEND=neon on each process and give it a distinct unprivileged login. Do not put worker passwords on a client. A web release does not start separately hosted workers.

| Process | Connection | Group |
| --- | --- | --- |
| osiris-queue-worker.mjs and local proposal bridge | NEON_WORKER_DATABASE_URL, pooled | qal_worker |
| osiris-oauth-refresh-worker.mjs | NEON_OAUTH_REFRESH_DATABASE_URL, pooled | qal_oauth_refresh |
| osiris-verifier-worker.mjs | QAL_VERIFIER_DIRECT_URL, direct | qal_verifier |
| Personal BlueQubit worker | NEON_BLUEQUBIT_WORKER_DATABASE_URL, pooled | qal_bq_worker |

Use the OSIRIS CLI worker token only in its private sandbox. The proposal bridge accepts one local proposal over a private subprocess pipe. See scripts/osiris-proposal-bridge.mjs for the contract. Keep cloud execution, paid inference and hardware submission disabled during checks. Never retry an unknown hardware outcome.

## Verification and rollback

Run `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm lint`, `bash scripts/check-neon-local.sh`, and `node scripts/check-neon-personal.mjs` on a disposable host with PostgreSQL and the simulator dependencies. Test the native build in Chromium with synthetic sessions. Recheck service readiness, guest isolation, membership, data equivalence and audit metadata before and after release. Production probes must be read-only.

For a web regression, roll back the Vercel deployment to the prior verified Neon release. Leave the additive schema and historical source intact. Pause worker consumers, preserve new writes and reconcile them before any database restore. Restore the protected branch to a separate recovery target first. Do not automatically switch to stale Supabase data or replay a billing event, approval or queue job.

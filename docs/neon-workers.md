# Quantum Agent Lab scheduled workers

These four Neon Functions use separate schedule triggers. The public URLs accept no user actions. The Neon proxy strips inbound `x-neon-*` headers. Each handler validates the platform invocation ID, exact trigger ID and name, branch ID and path before doing work. An inherited production function fails closed on other branches. Only allowlisted integer counters go into application logs.

| Function slug | Trigger name | UTC schedule | Work per delivery |
| --- | --- | --- | --- |
| qalcli | qal-cli | `* * * * *` | At most one tier 1 compile to OpenQASM 3, inspect or local simulation |
| qalverifier | qal-verifier | `*/2 * * * *` | Up to 50 eligible simulated runs since the explicit cutover timestamp |
| qalbluequbit | qal-bluequbit | `* * * * *` | Heartbeat and one personal CPU lease, if available |
| qaloauth | qal-oauth | `*/10 * * * *` | Due GitHub and Zenodo refreshes through the fixed Vercel vault route |

Frequent polling can keep the Postgres compute active. The BlueQubit status view treats a heartbeat older than 90 seconds as offline. Scale or adjust the worker and heartbeat requirements together.

## Build and configure

1. Run `pnpm install --frozen-lockfile`, `pnpm build:workers`, and `pnpm test` with Node 24 and Python 3. Each `build/neon/qal-<kind>.zip` contains one bundled index.mjs. Do not upload the repository or .env files. Rehearse SQL 015 and 016 after 001–014 on a test branch. Run `node scripts/check-neon-personal.mjs` with the local Postgres tools and simulator dependencies.
2. Use distinct NOINHERIT login roles with no administrative privileges or ownership. The only membership for each is the matching group below. The web session login stays separate. Use certificate-verified endpoints for quantum_lab. Never wire the automatically injected owner URL into any worker.
3. Create schedules disabled on `/cron`. Set `QAL_BRANCH_ID`, `QAL_TRIGGER_ID`, and `QAL_IDENTITY_BACKEND=neon` per function. Set the private variables below through secret storage. Confirm the active deployments before enabling schedules. A code-only update inherits previously configured variables. Leave preview callback workers disabled. Their target is production.
4. Confirm trigger deliveries and aggregate counters in Neon logs. Verify that a plain POST to /cron fails. Check the BlueQubit heartbeat in qal_bq.heartbeat. Check token expiry dates without retrieving or logging provider tokens. A successful idle tick does not prove that an external provider accepted a refresh. A failed authorization may require an account owner to reconnect.
5. To pause a worker, disable its trigger. Confirm that any in-flight invocation has finished. Preserve existing leases, receipts, and verifier keys. Review uncertain provider outcomes before retrying. Roll back the affected bundle and keep the new SQL additive. Do not run a standalone consumer in parallel with the corresponding schedule.

| Login | Only group | Connection secret | Location |
| --- | --- | --- | --- |
| qal_fn_cli | qal_worker | QAL_WORKER_URL, pooled | qalcli |
| qal_fn_verifier | qal_verifier | QAL_WORKER_URL, direct | qalverifier |
| qal_fn_bluequbit | qal_bq_worker | NEON_BLUEQUBIT_WORKER_DATABASE_URL, pooled | Vercel production |
| qal_fn_oauth | qal_oauth_refresh | NEON_OAUTH_REFRESH_DATABASE_URL, pooled | Vercel production |

The verifier needs an independent random OSIRIS_VERIFIER_HMAC_SECRET and OSIRIS_VERIFIER_NOT_BEFORE in UTC. Preserve this key across deployments. Signatures cover receipt parity only. The worker never attests physical execution. The CLI records BUILTIN_SERVER_SIMULATOR, checks input hashes and enforces quotas. The server refuses unsupported compile targets and excessively large simulations.

The OAuth schedule sends only an authenticated, empty POST to the fixed production route in app/api/horus/workers/oauth. Share a dedicated 64-hex QAL_OAUTH_WORKER_SECRET between that function and Vercel. Keep OSIRIS_VAULT_MASTER_KEY and the GitHub and Zenodo OAuth client credentials on Vercel. Do not replace a vault key without migrating its ciphertext.

BlueQubit needs a different QAL_BLUEQUBIT_WORKER_SECRET and QAL_BLUEQUBIT_ORIGIN=https://www.quantumagentlab.com on both sides. Vercel also needs QAL_BLUEQUBIT_ENABLED=1 and the separate QAL_BLUEQUBIT_VAULT_KEY for personal credentials. The worker cannot use the organization's provider key. The personal CPU flow requires a verified key, a zero quote and a matching approved lease. Its Cirq_OQ2 transport has its own receipt profile. Existing Python Qiskit receipts retain their original verifier. A marked submission with an uncertain outcome goes to review.

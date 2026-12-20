# Regression results

All runs on the audit cloud machine: Node v22.24.0 (TypeScript type-stripping), Python 3.13.18.
No `pnpm install` was run (installing the project's packages waits for the owner's yes), so tests that import
`zod` cannot load here. CI on the PR installs dependencies and is the authoritative run.

| Run | Commit | Command | Result |
|---|---|---|---|
| Baseline | 6bd627b5 | `node scripts/run-tests.mjs` | 474 tests: 463 pass, 10 fail, 1 skipped |
| After slice 1 | branch `audit/security-slice-1` | `node scripts/run-tests.mjs` | 481 tests: 470 pass, 10 fail, 1 skipped |
| After slice 1 | same | `node --test tests/audit-security-slice1.test.mjs` | 7 pass, 0 fail |
| Red check | baseline routes + new tests | same | tests 4 and 7 fail, as expected |
| After slice 1 | same | `python3 -B -m unittest discover -s osiris/tests` | 27 pass |
| After slice 1 | same | worker `test_phase2_conformance test_receipt_provenance_defaults` | 10 pass |

The 10 failures are the same files before and after, each `ERR_MODULE_NOT_FOUND: Cannot find package 'zod'`:
auto-router-and-twopass-radar, capability-diagnostics, council-runner, github-quantum-ci,
p1-compiler-vault-and-doi, research-execution-status, sprint1-cli-and-rls, sprint3-zenodo-pgvector-billing,
sprint4-enterprise-marketplace-benchmarks-verify, sprint5-webhooks-queue-plugins-sdk.
They are environment failures here, not passes, and not evidence about the code.

Not run here: `pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm build` (all need installed packages). See the PR's CI.

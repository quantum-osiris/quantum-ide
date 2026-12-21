# HORUS studies on Quantum Agent Lab

The [studies page](https://www.quantumagentlab.com/horus/studies) includes the 18-qubit Ising chain and 19-qubit logical-loop studies by Devin Phillip Davis, Agile Defense Systems LLC. The files come from the [Ising v2 preprint](https://doi.org/10.5281/zenodo.25505106) and [logical loops v2 preprint](https://doi.org/10.5281/zenodo.25505116), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The catalog retains original DNA 0.5 and OpenQASM 3 bytes. It removes account and job metadata from public count files. All bins are included. The original results were published with acknowledged AI assistance.

## What is live

The public page reads bundled data and downloads a planning document with no spending authority. Changing the study, changing shots and downloading a plan make no provider call. The 1,000-shot and 4,096-shot reference costs date to December 21, 2026. The five-trial amount is a projection of the one-pass price.

On the canonical HTTPS production origin, a signed-in member can ask for a personal estimate. The request requires a current workspace session, SSO eligibility and membership. The server uses a one-time personal key only for that estimate. Do not log request bodies, forward authorization headers, put credentials in URLs or enable body tracing. No API key or private quote belongs in the site repository. This operation does not save, test or rotate a persistent vault credential, inherit an organization key or change CPU settings.

The server constructs the complete request from an allowlist of studies and shot presets. Each Qiskit payload is pinned to the published input and serialized offline with QPY version 13. The only provider operation uses estimate_only=true. The response must return the exact circuits in order, widths, a price in whole USD cents and device class quantum. Unknown warnings or evidence of a submitted job stop the preview. A returned digest covers the estimate, including the checking time. Digests establish integrity relative to a referenced value. They provide no price guarantee or device attestation.

## Dispatch boundary

A price for the BlueQubit quantum device class cannot name a chip. Neither the web endpoint nor the downloaded plan can submit. There is no public route for paid authorization. The existing CPU runner remains restricted to simulation. The paid worker, approval library and database review candidate are isolated until all prerequisites below are demonstrated.

1. Obtain provider support for binding a named processor before submission with a verified account, enforceable price ceiling and authenticated readback of routing, depth and dynamical-decoupling data. A marketing label, user-supplied backend name or the opaque device class cannot satisfy this. Qualify third-party credential handling and redaction with the provider.
2. Reconcile the deployment's migration history. Qualify the personal credential service and separate paid budget schema in staging, including multi-session contention, worker isolation and revocation. The SQL under supabase/review is deliberately outside automatic deployment. Default budget access is closed.
3. Require a fresh provider-bound quote and verified personal credential, explicit operator review, one-use Tier 3 HMAC token, trusted Ed25519 signature, scoped workspace budget and independent trial schedule. Rebuild the approved context before reservation and each submission marker. The qualified protocol uses 4,096 or more shots and at least five independent trials per circuit.
4. Implement the provider's named-target adapter only when that contract exists. The worker records durable intent before any paid operation, rechecks cost and verifies the original serialized input on readback. Hold uncertain acknowledgments for manual reconciliation. Never automatically repeat a marked job. Keep all raw observations, including failed controls.
5. Predefine the matched baseline, trial-level bootstrap and permutation analysis. No historical shot batch may be split to manufacture independent trials. Public proof remains subject to the existing evidence and attestation rules. A zero-variance control can remain unqualified.

## Reproduction

Run from the repository root using Node 24. Python input generation uses CPython 3.12, BlueQubit 0.20.0b1, Qiskit 2.6.3 and qiskit-qasm3-import 0.6.0. The offline SQL test takes a local PGlite module path. No test needs a production credential.

~~~sh
node scripts/horus-qpu-replay.mjs
node scripts/run-tests.mjs tests/horus-catalog.test.mjs tests/horus-estimate.test.mjs tests/horus-approval.test.mjs tests/hardware-policy-parity.test.mjs
python -B -m unittest discover -s tests -p 'test_horus_qpu.py'
python -B -m unittest discover -s tests -p 'test_hardware_policy_parity.py'
PGLITE_MODULE=/path/to/node_modules/@electric-sql/pglite node tests/horus-qpu-ledger.mjs
~~~

The catalog builder verifies both original publication archives. Use scripts/horus-qpu-catalog.py --help for the campaign directory layout. Run scripts/build-horus-quotes.py after any reviewed catalog change and check both the signed-input policy and QPY tests. Reverting the site deployment disables this quote UI without changing external account state.

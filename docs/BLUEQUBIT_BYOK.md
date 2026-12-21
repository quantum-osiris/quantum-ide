# Personal BlueQubit CPU runs in Quantum Agent Lab

## Start in the editor

Open **BlueQubit CPU** beside the run controls. Sign in and choose your own workspace. A saved circuit must belong to you in that workspace. Use **Save personal key** only on a trusted HTTPS deployment. **Test connection** asks the provider for a narrowly scoped search and discards the returned list. Saving a key does not establish connectivity. Verification expires after 24 hours. Rotation invalidates pending work tied to the previous version.

**Preview cost** stores an immutable snapshot of the open editor, including unsaved changes, and sends the compiled circuit to BlueQubit for estimation. Check the selected account, source digest, CPU target, number of qubits, shots, budget and expiry. Only **Approve one run** authorizes submission. If the editor changes, preview the new revision. A zero estimate limits admission but cannot guarantee the provider's final price. No hardware, paid devices, probability or expectation modes, dynamic feed-forward, resets, barriers, timing or implicit readout permutations are supported.

Choose **Load 3-qubit example** for an asymmetric bit-order check. A fresh run targets 4,096 shots. The two allowed outcomes are 001 and 111 in classical high-to-low order. An ideal CPU draw should be near half of each. Only this example has the specific acceptance rule below. Arbitrary supported static programs are compiled independently.

**HORUS Capture** in the Circuits rail drafts from a pasted passage or selection. The code and research templates stay in the tab. **Open in IDE** hands only the compiled circuit to the browser simulator. The plain-text capture export contains the original passage. No background Android capture or device sync is implied.

## Trust boundaries

| Stage | Implementation | Rule |
| --- | --- | --- |
| Web | `components/workbench/bluequbit-panel.tsx` → `POST /api/bluequbit` | Authenticated browser session, strict JSON and exact HTTPS origin. Never put a token in a URL or receipt. |
| Identity | `lib/bluequbit/server.ts` and `gateway.ts` | Validate the session with Supabase Auth, check SSO, membership, organization and workspace. A separate service client calls the queue RPC. No browser-supplied user ID. |
| Compilation | `lib/bluequbit/circuit.ts` | Recompile the submitted source and compare its hash and the round-tripped OpenQASM 3 operation stream. Support a bounded subset of dna::}{::lang and flat OpenQASM 3. Limit 64 KiB, 1–12 qubits, 1–2,000 unitary operations, complete identity readout, 1–4,096 shots. |
| Queue | `supabase/review/bluequbit_personal.sql` | The manual schema candidate uses a private credential record, version and opaque UUID. A ten-minute preview, approval ID and locked shot reservation precede any submission. Default limits are 16,384 per user per workspace and 49,152 per workspace per UTC month, within the existing organization quota. |
| Worker | `worker/bluequbit_cloud/agent.py` → `POST /api/bluequbit/worker` | A separate supervised process claims a task, leases the exact personal key via HTTPS, reconstructs the circuit and estimates again. A durable submission marker protects uncertain acknowledgments. Poll only the bound ID. Never resubmit a marked job automatically. |
| Evidence | `lib/bluequbit/receipt.ts`, `/verify`, `worker/verify_bluequbit_receipt.py` | CPU execution is simulation. Receipts include frozen source, QASM, IR, submitted Qiskit serialization digest, compiler revision, job metadata, costs and full counts. An offline digest cannot authenticate provider origin. A worker fetch is distinct from a signed provider attestation. |

No organization keys are copied or used by this path. New BlueQubit saves through the old organization route are refused. Administrators retain legacy key revocation. Disconnect in the personal panel to stop new use of that credential. Disconnect cannot recall prior transfers, erase history or withdraw an in-flight provider request. Invalidate compromised tokens at the provider. Do not send anyone an API key, screenshot of the key, or unredacted diagnostic capture.

## Release configuration

Keep **QAL_BLUEQUBIT_ENABLED unset** until the isolated environment is qualified for testing. An absent flag or missing configuration leaves cloud actions disabled. A preview must have separate infrastructure and credentials. The example production origin is `https://www.quantumagentlab.com`. Use the exact canonical host with no slash. The worker refuses redirects. The web deployment alone cannot provide a running worker.

| Configuration names | Where to set them |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Existing browser and server workspace configuration for the same isolated project. |
| `SUPABASE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY` | Server only. Use the key for the same database as the authenticated session. |
| `QAL_BLUEQUBIT_VAULT_KEY` | Web server only. Separate random 32-byte key encoded as 64 hex characters. Plan key recovery before saving personal credentials. |
| `QAL_BLUEQUBIT_WORKER_SECRET` | Dedicated high-entropy worker and web server credential. Use a distinct value per environment. |
| `QAL_BLUEQUBIT_ORIGIN` | Same HTTPS origin on server and worker. |
| `QAL_BLUEQUBIT_ENABLED` | Web server only. Set to 1 only for an authorized isolated trial or approved rollout. |

Read [the database review](../supabase/review/README.md) and [the worker deployment guide](../worker/bluequbit_cloud/README.md). Check third-party hosted credential authorization with BlueQubit before public enablement. Confirm account entitlements, retention and deletion policy, disable sensitive body/trace collection, verify the software bill of materials and pin the tested image digest. The primary wheel pins alone do not freeze every dependency. The candidate SQL is outside automatic migrations. A provisioned preview must prove role isolation, concurrent reservation behavior, worker ingress and secret redaction before an operator supplies a fresh personal credential.

## Qualification

Use the repository's locked Node and Python environments. In a provisioned checkout run the following with cloud execution disabled and a local app on the Playwright base URL.

```bash
corepack pnpm lint
corepack pnpm exec tsc --noEmit
corepack pnpm test
corepack pnpm test:planner
corepack pnpm test:worker
corepack pnpm build
corepack pnpm audit
corepack pnpm exec playwright test tests/e2e/bluequbit-offline.spec.ts
```

The SIMULATED cross-language flow uses the real editor client, server handlers, compiler and Python worker control flow. Its auth, database and SDK boundaries are fixtures. Run the disposable role harness and SDK probe separately. Test two users and two organizations, stale keys, concurrent approvals, worker interruption before and after marking, and a cancelled job. Compare each returned ID, tag, device, shot count and any available provider circuit metadata against the frozen snapshot.

After both deployment approvals and separate authorization of the named zero-spend production CPU trial, a present operator may run the following **once** on a trusted desktop with the reviewed dependencies and Chromium installed. Never supply credentials on the command line. This utility will not click the approval button.

```bash
QAL_ACCEPTANCE_ORIGIN=https://www.quantumagentlab.com \
QAL_ACCEPTANCE_TRIAL=BLUEQUBIT-CPU-4096-ONCE \
node scripts/bluequbit-acceptance.mjs
```

Use a dedicated workspace with no previous CPU history. The operator signs in and uses the protected form. Confirm entitlement and free pricing before accepting the estimate. The test waits for the operator's one approval, checks the dashboard correlation manually, reloads the saved job, checks the exported JSON in TypeScript and Python, and alters a copy to confirm rejection. Preserve the private trial record even on disagreement. Never retry to obtain a favorable draw. This test reloads the application record. Provider readback happens in the worker's authenticated polling phase.

For the asymmetric starter require exactly 4,096 nonnegative integer counts, zero probability mass observed outside 001 and 111, and an absolute deviation of the 001 fraction from 0.5 no greater than `sqrt(log(2000) / 8192)`. This is a distribution check under independent ideal sampling. It cannot certify entanglement. The general offline comparison uses a separate statevector for at most 8 qubits and 512 operations. Larger inputs are inconclusive. A matching receipt can still contain a failed comparison. Python checks structure, frozen IR-to-QASM consistency and digests. Use the browser verifier for recompilation and independent agreement.

## Recovery

On unexpected spend, identity mismatch or uncertain acknowledgment, stop new submissions and preserve the job ID, opaque tag, held reservation and audit trail. Reconcile with the owning account before any further attempt. Disable the web flag and stop the worker if trust is in doubt. Deploy the previously known good web build only after authorization. A web rollback does not reverse provider work, database changes or credential exposure.

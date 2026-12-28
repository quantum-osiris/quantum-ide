# Open Quantum runs

In Workbench, open **Backends**. When an Open Quantum key is configured, its section can send the compiled circuit for a quote, show each price, submit one run after you confirm it, and fetch the result.

**Status.** Checked with synthetic provider replies, a local PostgreSQL 16 and a production build. No live Open Quantum call has been made with this code.

## Turn it on

1. Create an Open Quantum account, accept its terms and verify your email. Then create an SDK key in the [SDK Keys portal](https://www.openquantum.com/settings/keys). The secret is shown once.
2. Apply `db/migrations/018_open_quantum_runs.sql` with the migration owner, after 012. It adds one private table and one function. It changes no existing table.
3. Set the variables below on the server and redeploy.

| Variable | Purpose |
| --- | --- |
| `OPENQUANTUM_CLIENT_ID`, `OPENQUANTUM_CLIENT_SECRET`, `HORUS_OPENQUANTUM_OWNER_ID`, `HORUS_BACKEND_ORG_ID`, `HORUS_BACKEND_WORKSPACE_ID` | The key and its exact owner and workspace, as in [backend checks](HORUS_BACKENDS.md). |
| `OSIRIS_APPROVAL_HMAC_SECRET` | The existing approval signing secret, 24 characters or more. |
| `HORUS_OPENQUANTUM_RUNS` | `1` turns runs on. |
| `HORUS_OPENQUANTUM_MAX_CREDITS` | Most credits for one run. Unset means 0, so only runs quoted at no charge pass. |
| `HORUS_OPENQUANTUM_MONTHLY_CREDITS` | Most credits for the workspace in one UTC month. Unset means 0. |
| `HORUS_OPENQUANTUM_QPU` | `1` allows quantum hardware. Leave it unset to allow simulators only. |
| `OPENQUANTUM_ORGANIZATION_ID` | The Open Quantum organization that pays. Required only when the key can use more than one. |

Limits are in Open Quantum credits. Its documentation gives no fixed dollar value for a credit.

**Before you allow hardware.** The [dispatch boundary for studies](HORUS_QPU.md#dispatch-boundary) asks for at least 4,096 shots, five independent trials, an Ed25519 signer and routing data. This path has none of those. It is for exploratory runs, and its records can't meet the repository's hardware release requirements.

## What happens in a run

1. **Quote.** The server compiles the source again, checks it (1–12 qubits, static gates, one final measurement per qubit) and uploads OpenQASM 2 with `qelib1` gates only. Open Quantum returns plans and queue priorities. A quote without a price is refused. The SDK would read it as zero.
2. **Approve.** You choose one price. The server signs a single-use token for five minutes. It covers the exact device, circuit hashes, shots, settings, quote, plan, priority and total.
3. **Submit.** The server reads the quote and device again. A changed price, plan or device type voids the approval. The database then marks the run and consumes the token in one transaction, and only then is the job created, once.
4. **Follow.** Progress and results are read when you ask. The server stores bitstring counts, a hash of the output and the reported charge. It stores no circuit text, bearer token or download link.

The Python SDK's `submit_job` approves its own quote unless told not to. This code never calls an equivalent.

**If the answer is lost.** The run becomes *Unconfirmed* and blocks new approvals in the workspace. **Look for it at Open Quantum** searches the organization's jobs for the unique name `horus-<run id>`. A match is attached. After 15 minutes, a complete list without it closes the run and releases its reservation. A run is never sent twice.

**Remaining gap.** The job request has no maximum-price field. The quote is read again immediately before submission, and a higher reported charge is recorded as `COST_MISMATCH`. It can't be prevented from this side.

## Labels

| Provider's device type | Evidence class | Result label |
| --- | --- | --- |
| `Simulator` | `SIMULATED` | `SIMULATOR_MEASURED` |
| `QPU` | `HARDWARE_REPORTED` | `HARDWARE_MEASURED` |
| Anything else | Refused before upload | None |

Output that isn't a complete bitstring count table is labeled `UNAVAILABLE`. Nothing here is `HARDWARE_ATTESTED`. Open Quantum can return a signed job proof, and this code doesn't verify it.

Open Quantum doesn't document which end of a bitstring is `q[0]`. Records say `PROVIDER_ORDER_UNVERIFIED`. A first run with an X gate on `q[0]` alone shows the order for that device.

## Source and checks

Open Quantum publishes a Python SDK and no separate REST reference. Endpoints and fields come from the published `openquantum-sdk` 1.2.3 wheel (SHA-256 `acf0f8fd6d1670b43bd22459c4eb87143ee852072efe01ab8d33664ccfa40eac`), read without installing or running it.

~~~sh
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test tests/open-quantum-runs.test.mjs
# Non-root account, with PostgreSQL 15+ initdb and pg_ctl on PATH
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-open-quantum.mjs
~~~

Unset `HORUS_OPENQUANTUM_RUNS` to stop new quotes and submissions. That also hides the run list, so finish or cancel active runs first.

# Personal BlueQubit CPU worker

This worker is a separate, outbound-only Linux process. The existing CLI worker and capsule simulator remain local simulators. A successful historical CLI receipt does not qualify a provider run.

## Scope and release checks

Only the CPU simulator is enabled in this profile. One job has 1–12 qubits, 1–2,000 static unitary operations, all wires measured once in index order, and 1–4,096 shots. Unknown devices, dynamic gates, schedules and nonidentity readout are rejected. The operator must verify that the account and current CPU plan are free before enabling it. Both the preview and submission require a zero estimate with no warning. An estimate is not a price guarantee. A missing or nonzero reported cost triggers review.

The [BlueQubit SDK reference](https://app.bluequbit.io/sdk-docs/bluequbit.sdk.html) describes cloud initialization, the job search, tags, asynchronous IDs, cost estimation, cancellation, and the 131,072 outcome limit. This profile has at most 4,096 possible outcomes. Consult the [device table and limits](https://app.bluequbit.io/docs) before enabling. Personal credential custody and public third-party authorization still require operator confirmation.

The two primary hashes in requirements.txt correspond to [BlueQubit 0.20.0b1](https://pypi.org/project/bluequbit/0.20.0b1/) and [Qiskit 2.6.3](https://pypi.org/project/qiskit/2.6.3/) on CPython 3.12, Linux glibc amd64. BlueQubit is a prerelease. These are direct pins only. The image resolves transitive dependencies at build time, checks them and records /opt/worker/installed.txt. Freeze and review the complete dependency list and immutable image digest before rollout. An image built later can resolve different transitive package versions.

## Operator procedure

Run the stdlib-only simulations from the repository root. No credentials or network needed.

```bash
python3 -B -m unittest discover -s tests -p test_bluequbit_cloud.py -v
```

Build with an authorized isolated builder after dependency review. The Docker context is the worker directory only. BuildKit denies network access to the SDK probe. The probe tests real Qiskit readout and type-checks calls against an autospecced installed SDK. It cannot verify remote authentication, provider payloads or pricing.

```bash
docker build --platform linux/amd64 -t qal-bluequbit:review worker/bluequbit_cloud
docker run --rm --network none qal-bluequbit:review python -B sdk_probe.py
```

Install the reviewed SQL and matching server routes before allowing claims. Use a distinct worker per environment. Supply **only** these values through the worker secret store at runtime.

- `QAL_BLUEQUBIT_ORIGIN` is the exact HTTPS application origin on port 443 without a path. Use the canonical host. Redirects, interactive preview protection and cross-domain forwards are unsupported.
- `QAL_BLUEQUBIT_WORKER_SECRET` is a dedicated high-entropy bearer shared only with that environment’s worker endpoint. Rotate separately from provider credentials. No organization API key, user provider key, database administrator key or Vercel token belongs in the image or deployment configuration.

Run under a process supervisor with restarts, resource limits, an unprivileged user, read-only root filesystem and private temporary storage. Disable request-body capture, SDK tracing, core dumps and shell access. Restrict outbound network policy to the canonical application and approved BlueQubit endpoints. Do not enable a shared preview worker against the production database. The worker has no HTTP listener. Its claim heartbeat powers readiness. The worker endpoint is highly privileged because a lease can release the matching personal token. A compromise requires immediate worker shutdown, endpoint disablement, credential incident review and rotation.

## Operation and evidence

The supervisor sends a claim to /api/bluequbit/worker. Each nonempty lease gets a separate Python process. Only that process retrieves the validated key version. Its SDK output is suppressed and no provider response body is logged. Search uses a UTC lower bound and discards the returned list. The key never appears in task data or command arguments. The SDK receives only typed Qiskit gates with explicit terminal measurements, an opaque job UUID tag, CPU selection and sample count. Estimation transmits the circuit before submission. Personal keys and circuit data leave the IDE server for the isolated worker over HTTPS. No raw research passage or source code is sent to BlueQubit by this adapter.

The worker computes SHA-256 of the UTF-8 Qiskit OpenQASM 2 export of the actual circuit object. That representation supplements the source, IR and OpenQASM 3 hashes. The opaque ID is persisted immediately after asynchronous acceptance. A separate read fetches that ID, matches tag, CPU, shots and qubit count, and checks any materialized Qiskit circuit returned. If only proprietary metadata is returned, circuit identity depends on the tag and recorded representation. This is not provider attestation. The full integer count map must conserve shots. Probabilities, top-k summaries, truncated distributions and unknown statuses cannot become successful results. A cancellation request is confirmed by a subsequent provider read.

A lost response after the durable submission marker must remain in review. Never replay it automatically. A worker deadline, revocation or lost acknowledgement can prevent recording the provider ID. Reconcile that case against the owning account using the opaque UUID tag and dashboard metadata. Unexpected costs, malformed results and identity mismatches require review. For rollback, stop new approvals, keep readback available for bound jobs while safe, then stop the supervisor and rotate its secret. Preserve held jobs and evidence. Never relabel a local run as cloud completion.

# Backend checks and review files

The Workbench **Quantum backends** dialog uses a verified Neon Auth session and a workspace membership. Opening it fetches configuration status only. Provider access is separate from the existing [integrations page](https://www.quantumagentlab.com/ide-platform/integrations). That page remains available for IBM account and personal BlueQubit CPU enrollment. Legacy credentials and organization memberships never transfer automatically.

## Server setup

Keep the following variables in server-side secret storage. Never use `NEXT_PUBLIC_` names. The configuration supports one explicitly provisioned workspace and one owner per personal provider per deployment.

| Variable | Purpose |
| --- | --- |
| `HORUS_BACKEND_ORG_ID`, `HORUS_BACKEND_WORKSPACE_ID` | Lowercase UUIDs of the organization and workspace authorized to use these credentials. |
| `IBM_QUANTUM_CRN`, `IBM_QUANTUM_TOKEN` | IBM Quantum service instance CRN for `us-east` or `eu-de` and its IBM Cloud API key. |
| `HORUS_BLUEQUBIT_OWNER_ID`, `BLUEQUBIT_API_TOKEN` | Exact Neon user UUID of the personal credential owner and that owner's token. |
| `HORUS_OPENQUANTUM_OWNER_ID` | Exact Neon user UUID of the Open Quantum SDK key owner. |
| `OPENQUANTUM_CLIENT_ID`, `OPENQUANTUM_CLIENT_SECRET` | Both values from the [SDK Keys portal](https://www.openquantum.com/settings/keys). The client ID supports the compact 32-hex form and the hyphenated UUID form after `s_`. |
| `OPENQUANTUM_SDK_KEY_JSON` | Optional fallback when both split variables are absent. Store the JSON file contents with `client_id` and `client_secret`. The optional strings `created_at` and `warning` are ignored. File paths, other fields, duplicate keys and inputs over 8 KiB are rejected. |
| `HORUS_BACKEND_CHECKS` | Set to `1` to permit explicit connection checks. Unset to disable them. |

Only an owner or admin in the bound workspace can see credential presence or start a connection check. BlueQubit and Open Quantum also require the exact owner binding. Installation does not automatically validate a key.

* **IBM Quantum** uses the API-key authentication path in IBM Runtime 0.53.0. A read-only backend listing reports only names that match the Workbench catalog. An empty result means no matches. Catalog entries do not establish access or current queue availability.
* **BlueQubit** follows the 0.20.0b1 SDK's initial authenticated GET with a one-job limit. The browser receives no job details. Only the CPU simulator is available for review.
* **Open Quantum** implements the [SDK client credentials exchange](https://docs.openquantum.com/core-sdk/authentication/) at the platform identity service and a single [backend discovery request](https://docs.openquantum.com/core-sdk/backend-discovery/). Only counts from the first 20 backend classes reach the browser. The online count requires both online status and acceptance of jobs. The connector never contacts the scheduler, selects a billing organization, or persists a bearer token. A backend class is insufficient to identify a review target.

Checks use fixed HTTPS endpoints, reject redirects, and send no circuit, review, or shot data. They cannot estimate, enqueue, approve or dispatch work. Existing [hardware approval requirements](HORUS_QPU.md) still apply.

## Offline review

Owners, admins and operators can download a review without contacting any provider. It contains workspace and user IDs, the selected target and shot count, and hashes of the exact source and compiled OpenQASM. Treat the file as private. Run `horus backends --inspect backend-review.json` in the companion CLI to check its canonical digest and schema. Compare both file hashes against the original artifacts. This detects mismatches and confers no identity, approval, paid authority or execution evidence.

Run `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test tests/horus-backends.test.mjs` to exercise the handlers with fixture transports. No credentials or provider connections are required.

# Backend checks and review files

In Workbench, sign in under **Neon access** and open **Backends**. Opening the dialog checks configuration for the active Neon workspace only. Choose **Check** beside a provider to request live metadata. **Key configured** indicates local configuration. Only a successful check confirms that the provider responded.

Use **Set up provider access → View workspace IDs** to confirm the account, organization and workspace with your administrator. Changing accounts, workspaces or roles clears the dialog's previous results and review. The [legacy integrations page](https://www.quantumagentlab.com/ide-platform/integrations) cannot update these Neon bindings.

## Server setup

Start with a [provisioned Neon workspace](HORUS_WORKSPACES.md). Keep these variables in server-side secret storage. Never use `NEXT_PUBLIC_` names. One deployment binds one workspace and one owner per personal provider.

| Variable | Purpose |
| --- | --- |
| `HORUS_BACKEND_ORG_ID`, `HORUS_BACKEND_WORKSPACE_ID` | Lowercase UUIDs of the organization and workspace authorized to use these credentials. |
| `HORUS_VAULT_OWNER_ID`, `OSIRIS_VAULT_MASTER_KEY` | For migrated IBM and BlueQubit keys, set the exact Neon user UUID and the existing vault master key. |
| `IBM_QUANTUM_CRN` | Optional full IBM Quantum service instance CRN for `us-east` or `eu-de`. Omit the variable to discover a single eligible instance. |
| `HORUS_BLUEQUBIT_OWNER_ID` | Exact Neon user UUID of the personal BlueQubit credential owner. In vault mode it must equal `HORUS_VAULT_OWNER_ID`. |
| `HORUS_OPENQUANTUM_OWNER_ID` | Exact Neon user UUID of the Open Quantum SDK key owner. |
| `OPENQUANTUM_CLIENT_ID`, `OPENQUANTUM_CLIENT_SECRET` | Both values from the [SDK Keys portal](https://www.openquantum.com/settings/keys). The client ID supports the compact 32-hex form and the hyphenated UUID form after `s_`. |
| `OPENQUANTUM_SDK_KEY_JSON` | Optional fallback when both split variables are absent. Store the JSON file contents with `client_id` and `client_secret`. The optional strings `created_at` and `warning` are ignored. File paths, other fields, duplicate keys and inputs over 8 KiB are rejected. |
| `HORUS_BACKEND_CHECKS` | Set to `1` to permit explicit connection checks. Unset to disable them. |

Only an owner or admin in the bound workspace can see credential presence or start a connection check. BlueQubit and Open Quantum also require the exact owner binding.

**Migrated vault.** After migration [004](../db/migrations/004_horus_import.sql), the server requests encrypted records for the verified principal and exact workspace through `qal.horus_backend_credentials`. The function checks membership, account eligibility, expiration and revocation on each lookup. A defined `HORUS_VAULT_OWNER_ID` makes the vault authoritative for both IBM and BlueQubit. Leave the raw tokens unset. Missing, revoked or unreadable rows cannot fall back to server tokens.

**Direct server configuration.** For deployments without a migrated vault, leave `HORUS_VAULT_OWNER_ID` undefined. Supply an IBM Cloud API key via `IBM_QUANTUM_TOKEN` or the personal owner's token via `BLUEQUBIT_API_TOKEN`. An IBM key in this mode is shared with admins and owners of the bound workspace. No BlueQubit worker flag is required.

## What each check reads

* **IBM Quantum** uses IBM Runtime API-key authentication. A supplied CRN skips discovery. Otherwise, IBM IAM authenticates the key and [Resource Controller](https://cloud.ibm.com/apidocs/resource-controller/resource-controller) lists up to four pages of 25 active service instances. Discovery requires a complete result and exactly one supported Quantum instance. For ambiguous or incomplete discovery, configure the intended CRN. The backend listing reports only names matching the Workbench catalog. A match does not establish queue availability.
* **BlueQubit** follows the 0.20.0b1 SDK's initial authenticated GET with a one-job limit. The browser receives no job details. Only the CPU simulator is available for review.
* **Open Quantum** implements the [SDK client credentials exchange](https://docs.openquantum.com/core-sdk/authentication/) at the platform identity service and a single [backend discovery request](https://docs.openquantum.com/core-sdk/backend-discovery/). Only counts from the first 20 backend classes reach the browser. The online count requires both online status and acceptance of jobs. This check never contacts the scheduler, selects a billing organization, or persists a bearer token. A backend class is insufficient to identify a review target. Quotes and approved submissions use a separate endpoint that is off by default. See [Open Quantum runs](HORUS_OPEN_QUANTUM.md).

Checks use fixed HTTPS endpoints, reject redirects, and send no circuit, review, or shot data. They cannot estimate, enqueue, approve or dispatch work. Existing [hardware approval requirements](HORUS_QPU.md) still apply.

## Offline review

Owners, admins and operators can download a review without contacting any provider. It contains workspace and user IDs, the selected target and shot count, and hashes of the exact source and compiled OpenQASM. Treat the file as private. Run `horus backends --inspect backend-review.json` in the companion CLI to check its canonical digest and schema. Compare both file hashes against the original artifacts. This detects mismatches and confers no identity, approval, paid authority or execution evidence.

Run `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test tests/horus-backends.test.mjs` to exercise the handlers with fixture transports. No credentials or provider connections are required.

## Operator verification at release

The build skips `scripts/verify-horus-activation.mjs` unless an operator explicitly configures a production main build with backend checks enabled, a sensitive `HORUS_PREFLIGHT_URL` and a `HORUS_PREFLIGHT_UNTIL` timestamp within the next hour (Unix milliseconds). This is independent of browser login. Never issue a session to run this check.

Use a dedicated expiring `qal_preflight` login without application or importer membership on the same pooled endpoint. Grant only usage of its private schema and read access to `qal_preflight.credentials`, a temporary operator-managed view limited to the approved owner, organization, workspace, current admin membership and two unexpired, unrevoked encrypted records. Deny application access and expire both view visibility and login at the end of the window. The checker also verifies that a guest application transaction sees no memberships and cannot access the import archive. The logs contain only status codes and aggregate counts.

A storage or scope failure stops the build. A provider outage leaves local work available and reports the failed check. Inspect the build results, remove the temporary view, schema and login and clear the two settings promptly. Runtime checks continue to require actual membership and a verified managed session.

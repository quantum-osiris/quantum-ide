# HORUS workspace

The canonical route is `/`. The Workbench owns one editable buffer. HORUS commands and the project explorer share that buffer. A project can contain several files, a read-only original and notes. A local file import never requests a model, a provider or a simulation.

## Route and capability map

| Before | Current implementation | Protection |
| --- | --- | --- |
| Workbench at `/` and `/workbench` | Same `IdeWorkbench` component and compact site chrome | Existing project, template and research links stay valid |
| Studio at `/studio` or `/horus-capture.html` | Same-origin 307 into `/?studio=1`, with the original query | A transfer takes precedence. Duplicate or conflicting selectors are rejected. The modal hint is removed after use |
| Session transfers from old tabs | `lib/horus/studio-transfer.ts` consumes the original tab-scoped, two-minute key once | The URL contains no source. Unsupported large circuits stay editor-only |
| Capture, Convert, authoring and local history | `studio-project.tsx`, `use-studio-project.ts` and `lib/horus/studio-*` | Checkpoint the active file before switching, confirm before replacing edits and open legacy account/device records as copies |
| DNA-Lang and OpenQASM 3 | `osiris-ide-workbench.tsx`, `DnaCodeEditor`, `lib/quantum/engine.ts` | The same compiler supplies diagnostics, gate mapping, lowering, comparison and simulation. No standalone Studio build or compiler worker |
| Research text, Markdown, Python and JSON | Plain-text buffer with local search, line references, notes and selection conversion | No circuit controls or evaluation for documents. `source.txt` stays read-only |
| Circuit, counts, terminal, matrix and evidence | Existing Workbench renderers and worker, with filename, source, seed, shots and noise freshness checks | Opening a file invalidates prior outputs and in-flight results. A receipt hash checks integrity only |
| Conversation | HORUS pane and shared commands in the command palette and composer | Same mounted tree at phone, foldable and desktop widths. Switching tools or collapsing the pane preserves the draft. Chat stays in memory. Project notes persist when saved |
| `/horus` | Existing operator sessions with the local CLI | Independent local service authentication. No browser access to operator credentials |
| Other site routes | Existing project management, billing, verification, research and operator surfaces | Existing APIs and approvals remain in force |

The separate operating-system HORUS client can still capture offline. Its review command verifies the digest of a Workbench review without submitting it. See [backend controls](HORUS_BACKENDS.md).

## Commands and evidence

Use Ctrl/Cmd+K, the slash menu, or a button. The command surface exposes `/compile`, `/run`, `/circuit`, `/matrix`, `/terminal`, `/evidence`, `/lens`, `/cli`, `/capture`, `/import`, `/convert`, `/notes`, `/export`, `/save`, `/history`, `/account`, `/backends`, `/github`, `/zenodo`, `/radar`, `/drive` and `/vercel` when applicable. An unknown slash command stays local. Actions are user-initiated. An AI response cannot grant permissions or register executable code.

A trusted module registers a unique name, label, permission, strict input schema and handler with `createToolRegistry` in `lib/horus/tools.ts`. The registry checks grants and parses arguments before dispatch. Register new editor actions through `workspaceCommands`. Use server-side handlers for privileged operations, check membership on each request, and keep response schemas and target URLs bounded. These are application integrations. Connected ChatGPT plugins do not supply the web app with credentials.

| Label | Interpretation |
| --- | --- |
| `[ASSERTED]` | Model prose, user input, draft or unauthenticated analysis. No measured result is implied |
| `[SIM]` | Simulator output. A saved browser trace is client-reported. The server checks source binding and counts but does not attest a rerun |
| `[FIXTURE]` | Pinned offline examples and local reference data |
| `[QPU]` | Reserved for independently verified hardware evidence. No new interface issues this tier. Claims inside imported text confer no evidence |

## Integration configuration

The existing public GitHub allowlist and Zenodo search remain read-only. A GitHub export can carry a proposed branch, commit, PR body, files and provenance digests. Review the redacted bundle before using it. No tool pushes a branch or opens a PR.

The following server variables configure one explicitly authorized Neon workspace principal in `/api/horus/integrations`. All three identities must match. Only an owner or administrator can use these connections.

| Names | Purpose |
| --- | --- |
| `HORUS_INTEGRATION_OWNER_ID`, `HORUS_INTEGRATION_ORG_ID`, `HORUS_INTEGRATION_WORKSPACE_ID` | Verified user, organization and workspace UUIDs |
| `HORUS_VERCEL_TEAM_ID`, `HORUS_VERCEL_PROJECT_ID`, `HORUS_VERCEL_TOKEN` | Project-specific deployment list, read-only. The first 12 entries display state, target, time and commit if available |
| `HORUS_DRIVE_FOLDER_ID`, `HORUS_DRIVE_ACCESS_TOKEN` | OAuth access token for the operator's app and dedicated Drive folder. Use the smallest working scope such as drive.file. Refresh expired tokens outside the app |
| `HORUS_DRIVE_UPLOAD` | Set to `1` to permit a separately reviewed, append-only file upload. Leave unset for reads only |

Drive sync is manual. It shows the latest 20 app-created snapshots for that folder and workspace. The active file alone is uploaded. A read checks folder, application scope and digest before offering a new local project. No background sync, deletion, arbitrary external URL, file replacement or deployment is available. Detector patterns are best effort. Review file contents and destination sharing before upload.

## Neon rollout boundary

Use [workspace setup](HORUS_WORKSPACES.md) and [provider settings](HORUS_BACKENDS.md). Migration 003 is a review artifact until a database operator applies it. The new workspace endpoints have no Supabase fallback. The new login has a distinct host-only session and never inherits legacy roles by email.

**Production cutover remains unconfirmed.** The legacy application still uses Supabase through `lib/osiris-hosted-workspace`, `lib/neon/identity.ts`, the project mirror in `lib/neon/projects.ts`, old captures, realtime presence, tenant vaults, CLI queues, approvals, billing, audit, cloud Copilot and publications. The Neon account and legacy Lab sign-in remain separate during this transition. Disabling these services or removing the old schema now would strand existing work.

Before retiring any legacy service, reconcile verified identities and tenant memberships, replay revisions with digest comparison, validate both reader and writer permissions, and migrate provider vaults, queues, realtime and stored artifacts separately. Rehearse on a disposable database. Check for missing rows, mismatched digests, stale role access and legacy traffic before switching clients. Retain a restore point and rollback path. The new workspace feature can be disabled without deleting revisions.

## Audit follow-up

The supplied DevTools reports recorded different layout shifts. No new Lighthouse score is implied. The shared panel tree avoids remounting the Copilot and loading the mobile benchmark matrix when hidden. Backend and integration dialogs load on demand. The light default, stored theme preference and responsive controls are covered by Chromium tests. A separate CSP and cross-origin isolation review should include auth popups, workers, embedded content and analytics before changing enforcement.

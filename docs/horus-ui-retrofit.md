# HORUS + OSIRIS IDE enhancement — phase 1

## Scope and authority

Primary owner: Quantum Agent Lab / quantum-ide (the supplied Next.js snapshot).
No native Android project, HORUS CLI source, live Node Alpha/Beta device, configured
bridge or authenticated repo checkout was included. No new server API, dependency,
public listener, model provider, credential, deployment, hardware run or execution
authority was introduced. This is a reversible, propose-only source change.

## Integration contract

| Feature | Owning module | Input | Output / authority |
|---|---|---|---|
| HORUS review | `lib/horus/component-review.ts` | Paired export v1, strict local JSON | Untrusted numerical screen and JCS hash; never admission |
| Reviewer UI | `app/horus/page.tsx`, `components/horus/review-workspace.tsx` | Operator-selected local file | In-memory review; clear removes it; no upload or persistence |
| OSIRIS task graph snapshot | Existing `lib/osiris/task-graph.ts` and GET `/api/osiris/workbench/task-graph` | Existing local authenticated server route | Reported state, explicit unavailable/empty; no mutations |
| Android browser UX | Existing Workbench and TopNav | Current responsive width, explicit pane action | Accessible mobile dock, foldable drawer, visible command access |
| Scientific evidence UX | Existing simulator result/executor | Actual result of last local simulation | Distinguishes Web Worker / UI-thread; no unconditional ready assertion |

The task graph response is not HORUS workforce state, and the reported chain flag
is not an independent verification. No OSIRIS authority is granted because a
HORUS review file exists.

## Qualification plan for this retrofit itself

The following is a proposed comparison, not measured improvement. Freeze the
original archive digest and the candidate patch digest; compare from separate
worktrees on the same browser/device, with the same task order, local configuration,
and acceptance checks. Do not use cloud services as a substitute for unavailable
local endpoints.

- T01: At 360px and on Node Alpha cover screen, apply Code Focus then reopen
  Copilot. Pass only if the real Copilot pane is visible and usable.
- T02: At 768px and on the unfolded device, open the circuits drawer using the
  visible toggle and hardware keyboard Ctrl+B. Escape must close and restore
  focus. Re-fold while open; hidden drawer must not trap focus.
- T03: Open the command palette using touch alone. Navigate to HORUS review
  without requiring a physical keyboard.
- T04: Activate Android navigation gestures / keyboard with the dock visible;
  verify no inaccessible primary controls or trapped focus.
- T05: Import a matched evaluation, reject malformed/duplicate receipts and
  report unresolved acceptance/guardrail regressions. No file bytes leave the
  browser and no component admission occurs.
- T06: Disconnect the OSIRIS bridge, refresh task graphs, and verify explicit
  unavailable state rather than fabricated graphs. Repeat with a real local
  authenticated read-only route and compare reported graph IDs.

Use a minimum of 50 predeclared, independent matched tasks for a component claim.
Record assigned, independently passed, manual interventions, recurring failure
signatures, resource use, and security/integrity failures. Count all assigned
tasks, never only successes. Freeze the primary endpoint and threshold before
outcomes. Run the same verification under baseline and candidate; no unsafe
network changes or authorization bypass to make tests pass.

Measure viewport geometry at 360, 400, 768, 1024, 1440 and the actual Fold cover /
unfolded layouts. Record browser console errors, keyboard focus order, viewport
overflow, and baseline/candidate completion. Desktop resize behavior must remain
functional. Native Android APK/IME qualification belongs to osiris-android,
not this web workspace.

## Local verification and rollback

From the supplied source root, use the lockfile-qualified dependencies on Node Beta:

```bash
pnpm install --frozen-lockfile
node scripts/run-tests.mjs tests/horus-component-review.test.mjs
pnpm test
pnpm exec tsc --noEmit
pnpm build
pnpm dev --hostname 127.0.0.1 --port 3105
# Separate shell, after server startup:
pnpm exec playwright test tests/e2e/horus-review-mobile.spec.ts
```

Use a version of Node with TypeScript type stripping (Node 22.18+ official or
23.6+). Use the existing authorized transport to access the locally served web IDE
from Node Alpha; do not expose it on a wildcard listener. Native Android UI and
device behavior are a separate acceptance gate. The UI is experimental until
actual measured task completion and browser/device checks are available.

Rollback: if applied to a clean worktree with the supplied patch,
`git apply --reverse --check <patch>` then `git apply --reverse <patch>`.
If any affected files have subsequently changed, stop and review the diff rather
than resetting user changes. No Git commit, push, deployment or APK is authorized
by this artifact.

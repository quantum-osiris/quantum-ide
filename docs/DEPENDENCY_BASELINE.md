# Dependency baseline (Sprint 1.1, 2026-11-15)

## What changed

All 37 floating specs in `package.json` are now exact versions: 22 were `latest`, and 15 used `^` or `~` ranges. Each pin equals the version `pnpm-lock.yaml` already resolved, so the installed tree is the same as before.

The lockfile's `importers` specifiers were updated to match. Its `packages` and `snapshots` sections did not change, so `pnpm install --frozen-lockfile` resolves the same 921 packages. Every one of them has an `integrity` hash in the lock.

| | Value |
|---|---|
| Lockfile format | pnpm `lockfileVersion: '9.0'` |
| `pnpm-lock.yaml` sha256 (after) | `ec97ff7b330c78c8741fd33337a894db1892313ee5eaf2a149c40771b0f5a625` |
| `package.json` sha256 (after) | `32bf07a1e0d9999e73d918ea53ffbcf02cc5af12f06d4eccf80c9e1802441bd6` |
| Node required | `>=20.9.0` (from `next@16.0.10`) |

## Reproducing

```bash
corepack enable                          # or a pinned pnpm 9/10
pnpm install --frozen-lockfile --ignore-scripts
pnpm audit --prod
pnpm build
```

`--frozen-lockfile` fails if `package.json` and the lock disagree. `--ignore-scripts` keeps the 48 packages that request install or build steps from running them until those steps are reviewed.

## Not verified yet

Node is not installed on Node Beta, so nothing above has been run. The pins and the lock consistency were checked by parsing both files:
- Every spec is exact.
- Every spec equals its locked version.
- The `packages` and `snapshots` sections are byte-identical before and after.

## Open questions for review

- **`react-native`, `expo`, `expo-*` and `react-native-*` in a Next.js web app.** These account for most of the tree. Confirm they are used; if not, removing them shrinks the supply-chain surface the most.
- **`next@16.0.10` and `react@19.2.0`.** Run `pnpm audit` and check the Next.js security advisories before any deployment.
- **No `packageManager` field yet.** Add one once the pnpm version that wrote this lock is confirmed.

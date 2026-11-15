# Dependency baseline (Sprint 1.1, 2026-11-15)

## What changed

All 37 floating specs in `package.json` are now exact versions: 22 were `latest`, and 15 used `^` or `~` ranges. Each pin equals the version `pnpm-lock.yaml` already resolved, so the installed tree is the same as before.

The lockfile's `importers` specifiers were updated to match. Its `packages` and `snapshots` sections did not change, so `pnpm install --frozen-lockfile` resolves the same 921 packages. Every one of them has an `integrity` hash in the lock.

| | Value |
|---|---|
| Lockfile format | pnpm `lockfileVersion: '9.0'` |
| `pnpm-lock.yaml` sha256 (after) | `ec97ff7b330c78c8741fd33337a894db1892313ee5eaf2a149c40771b0f5a625` |
| `package.json` sha256 (after) | `e06b42a6dc58f1259f4548ce915349d16118a56f12a91575bba6e9efd207b942` |
| Node required | `>=20.9.0` (from `next@16.0.10`) |

## Reproducing

```bash
pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile   # pnpm 10.34.9, Node 24.22.3
pnpm audit
pnpm test            # node --test: plan-contract tests, no dependencies
pnpm build
```

`--frozen-lockfile` fails if `package.json` and the lock disagree. `--ignore-scripts` stops dependency lifecycle scripts from running.

## Verified build (Sprint 1.2, 2026-11-15)

**Toolchain**

| Tool | Version | Verification |
|---|---|---|
| Node.js | 24.22.3 LTS (`linux-x64`) | `SHASUMS256.txt` has a good GPG signature from Node release key `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`; tarball sha256 `4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb` |
| pnpm | 10.34.9 (now in `packageManager`) | npm registry tarball; `sha512-9JtajqD97bRLs8DB1ldQkqU8KVDZW3rRXfEfF5dId6LeOgHAfpNOmyjOcW5RwJqUlixzBtCb4uHksYqMh2L9Mg==` matches the registry's `dist.integrity` |

**Sandbox.** Every step ran under bubblewrap with a throwaway `HOME`, an empty environment, and a read-only system and toolchain. The sandbox could not see the host home directory, `gh` credentials, `/mnt/c` or any `.env` file.

| Step | Command | Result |
|---|---|---|
| Install | `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile` | exit 0; lockfile unchanged |
| Malicious-package check | OSV `querybatch` over all 921 locked versions | 0 `MAL-*` entries; 39 packages with advisories |
| Audit | `pnpm audit` | exit 1: 6 critical, 107 high, 65 moderate, 16 low |
| Build, no network | `pnpm build` | exit 1: `next/font/google` cannot fetch IBM Plex Sans and Mono |
| Build, network allowed | `pnpm build` | exit 0: 102 routes |

**Lockfile sources.** Every package resolves from the npm registry with an integrity hash. There are no git or tarball sources, no pnpmfile and no `.npmrc`.

## Findings from the build

- **Do not deploy or expose this dependency set.** `next@16.0.10` has four critical unauthenticated remote-code-execution advisories, fixed in 16.4.1 or later. Use the built app on loopback only until Next is upgraded and the audit is re-run.
- **The build is not hermetic.** `app/layout.tsx` downloads fonts from Google at build time.
  - One of three networked builds failed, when Google returned `/l/font?kit=…` URLs that Next 16.0.10 cannot parse.
  - Self-hosting the fonts (`next/font/local`) removes both the network dependency and the flakiness.
- **Types are not checked.** `next.config.mjs` sets `typescript.ignoreBuildErrors: true`. `tsc --noEmit` reports 36 errors in source files, none of them in the workbench or planner files.
  - The generated Next 16 route-validator error for `app/api/dnalang-quantum/status/[jobId]/route.ts` was fixed locally in `c755ab3`: the route now types and awaits `params` as a Promise. The 36 source errors remain; `ignoreBuildErrors` is still enabled.

## Sprint 1.3 revalidation (2026-11-15)

- Six networked build attempts were recorded for this integration work; one failed while resolving a Google Fonts response. The latest build at `ef675f6` succeeded on the first attempt and emitted 106 route lines (`test-runs/s14-final2-build-try1.log`).
- This does not make the build hermetic: `next/font/google` still requires network access, and the intermittent response-format failure remains. Self-hosting the fonts is still the recommended fix.
- No dependency or lockfile change was part of Sprint 1.3. The audit findings above remain open; do not deploy this dependency set until Next.js is upgraded and the audit is repeated.

## Open questions for review

- **`react-native`, `expo`, `expo-*` and `react-native-*` in a Next.js web app.** These account for most of the tree. Confirm they are used; if not, removing them shrinks the supply-chain surface the most.

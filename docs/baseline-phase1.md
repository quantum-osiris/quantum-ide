# Phase 1 Baseline (before any Phase 1 edit)

- Commit: `7c593bbb4d177065819d7fa0d609bf26de118a12` (`main`, checked out as `feat/workbench-pipeline`)
- Date: 2026-11-30
- Toolchain: Node `v22.23.5`, pnpm `10.34.9` (corepack shims installed to `~/.local/bin` because `/usr/bin` is read-only), `pnpm install --frozen-lockfile` (lockfile unchanged)
- Working tree at baseline: only the pre-existing unrelated `.gitignore` edit and untracked `.agents/`, `.claude/`, `skills-lock.json`, `docs/audit-phase0.md`. `.env.local` was not read, printed, or modified (Next.js loads it on its own during `next build`, as its banner shows).

## `pnpm lint`

```
> dna::}{::lang@0.1.0 lint /home/osiris/src/quantum-osiris/quantum-ide
> eslint .
...
✖ 163 problems (0 errors, 163 warnings)
lint exit=0
```

Warning counts by rule (pre-existing):

```
     60 @typescript-eslint/no-unused-vars
     30 react-hooks/set-state-in-effect
     25 @typescript-eslint/no-explicit-any
     18 react/no-unescaped-entities
     10 react-hooks/purity
      6 @typescript-eslint/no-unused-expressions
      5 react-hooks/refs
      3 react/jsx-no-comment-textnodes
      2 react-hooks/exhaustive-deps
      2 import/no-anonymous-default-export
      1 @typescript-eslint/ban-ts-comment
      1 @next/next/no-location-assign-relative-destination
```

## `pnpm exec tsc --noEmit`

```
tsc exit=0
```

(no output: zero type errors)

## `pnpm test` (before any build output existed)

```
# tests 356
# suites 0
# pass 355
# fail 0
# cancelled 0
# skipped 1
# todo 0
# duration_ms 644.536716
test exit=0
```

The skipped test: `a built client bundle, when present, contains no key material and no value from .env.local # SKIP no build output (.next/static); run \`next build\` first`.

## `pnpm test` (re-run after the baseline build, so the bundle check executes)

```
# tests 356
# pass 356
# fail 0
# skipped 0
exit=0
ok 103 - a built client bundle, when present, contains no key material and no value from .env.local
```

## `pnpm test:planner`

```
Ran 23 tests in 0.206s

OK
planner exit=0
```

## `pnpm build`

```
▲ Next.js 16.4.5 (Turbopack)
- Environments: .env.local
✓ Running next.config.mjs took 19ms
  Creating an optimized production build ...
✓ Compiled successfully in 7.8s
✓ Generating static pages using 23 workers (73/73) in 1072ms
  Finalizing page optimization ...
...
ƒ Proxy (Middleware)
○  (Static)   prerendered as static content
ƒ  (Dynamic)  server-rendered on demand
build exit=0
```

(The build needs network access for `next/font/google`; it was run with network allowed.)

## Not part of the baseline

- `python3 -m unittest discover -s worker` needs `dnalang-core` in the interpreter (`No module named 'dnalang'`). It is not part of `pnpm test` or CI and was not installed.
- Playwright was not installed at baseline (decision 2: added at the end of Phase 1).

**Summary: the baseline is green.** Any lint error, type error, test failure, or build failure after Phase 1 is caused by Phase 1. Lint warnings are compared by count (163 at baseline).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Quantum Agent Lab operating notes
- Site name **Quantum Agent Lab**; its engineering agent is **HORUS** (`/home/osiris/src/quantum-osiris/horus`, command `horus`). Legacy `OSIRIS`/`osiris-*` identifiers (routes `/api/osiris/*`, env `OSIRIS_*`, headers `X-OSIRIS-*`, receipt kinds, the `osiris-cli` tool) are kept for compatibility with stored data and signed evidence; do not rename them without a migration.
- Live HORUS sessions: `horus serve --repo <path>` then `pnpm dev`; open `/horus`. The IDE reaches it only through the server-side proxy `app/api/horus/sessions` (policy in `lib/horus/sessions.ts`). A hosted deployment reports HOSTED by design.
- Follow [QAL-MES-001](QAL-Project-Instructions.md). Run `pnpm test`, `pnpm exec tsc --noEmit` and `pnpm lint`. For focused checks, use `node scripts/run-tests.mjs tests/<name>.test.mjs` and `pnpm exec eslint <paths>`.
- Task list: `TASKS.md`. Do not commit `.env*`.

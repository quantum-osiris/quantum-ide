# Dependency inventory

From `package.json` / `pnpm-lock.yaml` at baseline `6bd627b5`: 74 runtime and 11 dev dependencies, pnpm 10.34.9.

| Area | Packages (pinned version in package.json) |
|---|---|
| Framework | next 16.4.5, react 19.2.0 |
| Auth / DB | @supabase/ssr 0.12.7, @supabase/supabase-js 2.119.0, @neondatabase/serverless 0.10.4 |
| AI | ai 6.0.97, @ai-sdk/anthropic ^3.0.143, @ai-sdk/openai ^3.0.144, @ai-sdk/react 3.0.99, @neon/ai-sdk-provider 1.10.0 |
| Validation | zod 3.25.76 |
| UI | Radix UI primitives, three / @react-three/fiber / drei, Tailwind |
| Python worker | stdlib for conformance tests; qiskit/Aer for `sim` (worker README) |

Not done in this slice: `pnpm audit` / advisory scan. It needs `pnpm install`, and installing the project's
packages waits for the owner's yes. Status: NOT_TESTED. CI installs with `--frozen-lockfile` and can run it.

Observations: several `^` ranges on AI SDK packages mean the lockfile, not package.json, fixes the deployed
version; Expo packages (`@expo/*`) are present in a web app's runtime dependencies (purpose not checked).

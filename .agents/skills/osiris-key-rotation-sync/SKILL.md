---
name: osiris-key-rotation-sync
description: Diagnose and synchronize rotated Supabase (sb_publishable_*, sb_secret_*) and Vercel environment variables across local .env.local files and multi-team Vercel scopes using masked SHA-256 fingerprints without exposing secret values. Use when login fails with "Unregistered API key" or "Legacy API keys are disabled", or after rotating Supabase/Vercel credentials.
---

# OSIRIS Masked Key Rotation & Vercel/Supabase Sync

Diagnose key drift across local `.env*` files, Supabase projects, and multiple Vercel teams without ever printing, echoing, or logging secret values.

## Steps

1. **Compute Masked Fingerprints Only (Zero Secret Output):**
   - Never run `cat`, `printenv`, or `grep` on `.env*` or credential dumps.
   - Parse `KEY=VALUE` pairs in Python/PowerShell and print only `(line_no, key_name, len(value), key_kind_prefix, sha256(value)[:10])`. Watch for duplicate keys in the same file (later lines vs. earlier stale lines) and typos (e.g., `VEWRCEL_*`, `SUPABASE_ACCCESS_*`).

2. **Verify Active Supabase Keys Against Live Gateway:**
   - Test candidate `sb_publishable_*` keys with `GET <SUPABASE_URL>/auth/v1/settings` (`apikey: <candidate>`) and print only the HTTP status code + `sha256[:10]`:
     - `HTTP 200` = active registered key.
     - `HTTP 401 "Unregistered API key"` = deleted/stale `sb_publishable_*` key.
     - `HTTP 401 "Legacy API keys are disabled"` = disabled legacy `anon`/`service_role` JWT (`eyJ...`); replace with `sb_publishable_*` (client/SSR) and `sb_secret_*` (server-only).

3. **Verify Exact Vercel Team Scope Before Inspecting or Updating Env Vars:**
   - Check all available Vercel tokens (`vercel whoami`, `vercel teams ls`, `vercel project ls`) before relying on `.vercel/project.json`:
     - `osirisdnalang-3344s-projects` (`prj_R2STKCjKlmAhszmnNAfdsDxBrAWq`) serves production `https://quantumagentlab.com` (`VERCEL_ACCESS_TOKEN`).
     - `osiris-ef51` (`prj_6oHRLX2sgJfM7rClEcLa38pKNe8T`) serves `quantum-ide-snowy.vercel.app` (`VERCEL_API_TOKEN`).
   - Export `VERCEL_TOKEN` in the environment (never pass `--token` on argv).

4. **Update All Prefixed Aliases & Redeploy Next.js Bundles:**
   - In `quantum-ide`, update **all** matching aliases across `production`, `preview`, and `development`:
     - Public/SSR publishable: `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_PUBLISHABLE_KEY`
     - URLs: `NEXT_PUBLIC_SUPABASE_URL`, `OSIRIS_WORKSPACE_SUPABASE_URL`, `SUPABASE_URL`
     - Server-only secrets (never `NEXT_PUBLIC_*`): `SUPABASE_SECRET_KEY`, `OSIRIS_MCP_SUPABASE_SECRET_KEY`
   - Because Next.js inlines `NEXT_PUBLIC_*` at build time, trigger a fresh deployment (preview by default; `--prod` only with explicit user approval) after updating env vars.

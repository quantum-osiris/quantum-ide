# Platform Inventory — Iteration A (read-only discovery)

Generated 2026-11-30. No writes were made to any repo, provider, or database.
Classification: VERIFIED = observed directly this session; BLOCKED = could not observe.

## Hub repository

| Item | Value | State |
|---|---|---|
| Path | `/home/osiris/src/quantum-osiris/quantum-ide` | VERIFIED |
| Remote | `github.com/quantum-osiris/quantum-ide` (PRIVATE, viewer ADMIN) | VERIFIED |
| Remote branches | `main` only | VERIFIED |
| `origin/main` | `7c593bb` (2026-11-22, PR #46) | VERIFIED |
| Local branch | `feat/workbench-pipeline`, **no upstream**, 2 commits ahead of `origin/main` | VERIFIED |
| Commits | `f712d05` Phase 1 (2026-11-30 07:06) → `45720b8` Phase 2 (2026-11-30 08:10) | VERIFIED |
| Working tree | `.gitignore` modified (`+.env*.local`); untracked `.agents/`, `.claude/`, `skills-lock.json` | VERIFIED |

**Correction to the pasted plan:** `45720b8` already implements RFC 8785 JCS (`lib/osiris/jcs.ts`),
evidence receipts, TS + Python verifiers (`worker/osiris_receipt_verifier.py`), evidence ledger, CLI capsule
bridge (`worker/osiris_capsule_handler.py`), governed Copilot tools, and 5 schemas under `schemas/`
(evidence-receipt, execution-capsule/event/request/result). 34 files, +9,117 lines. The plan lists these as
deferred — they exist locally but are **unpushed, unreviewed, and not re-tested in this session**.

## Ancestry reconciliation (Iteration B preview)

- `669109a9` (2026-11-20, PR #24) **is an ancestor** of `origin/main` and HEAD; 53 commits separate it from `origin/main`.
- Linear history: `669109a9 … 7c593bb (origin/main) → f712d05 → 45720b8`. No divergence to reconcile.
- `osiris-cli@77df3d41` from the older record is superseded: canonical osiris-cli is now `quantum-osiris/osiris-cli`
  (see repository-graph.md).

## Production (Vercel) — see account-binding-audit.md

- `quantumagentlab.com` (308 → `www.quantumagentlab.com`), `mcp.quantumosiris.com`, `quantum-ide.vercel.app`
  all bound to project `quantum-ide` (`prj_R2STKCjKlmAhszmnNAfdsDxBrAWq`, team `team_Cu8zq0Mzr8KWCHtkgs0HHbHW`).
- Current production deployment: `dpl_BtqYp5iUrFPxSbZTroagy3b8FCMx`, created 2026-11-24 19:23 EST,
  `source: redeploy`, **no git metadata**. Previous: `dpl_31a4iuiDq68EtmRjjbDa4aZnqw9Z` (2026-11-23), also no git metadata.
- Last git-attributed production deploy: `dpl_4K7UF62yanFNVP9kKVyQDvyaD1C7` → `main@7c593bb` (2026-11-22).
- **Provenance gap:** the live commit cannot be proven from Vercel metadata. If it is a redeploy of
  `dpl_4K7U…`, production = `7c593bb`; that must be confirmed (Vercel inspector) before any claim.

## Supabase

| Project | Ref | Region | Status |
|---|---|---|---|
| `osiris` | `eirdsaeutzkzepibnfxf` | us-east-1 | ACTIVE_HEALTHY, Postgres 17 |
| `supabase-apricot-feather` | `schggnwgkpjyxplujqeb` | us-east-1 | INACTIVE (created 2026-05-01) |

- Remote migration history on `osiris` **exactly matches** the 10 local files in `supabase/migrations/` (20261116145612 … 20261121000007). No drift.
- 31 public tables, **all RLS-enabled**. Existing tenant model: `organizations`, `organization_members`, `workspaces`,
  `projects`, `cli_runs` (35 rows), `cli_job_queue` (9), `tenant_provider_secrets` (3), `copilot_sessions`, etc.
- **Not present:** `devices`, `device_keys`, `device_pairings`, `capability_grants`, `execution_receipts`, `ledger_checkpoints`.

## Android / IME / Termux codebases (local)

| Repo | Path | Package | IME | Notes |
|---|---|---|---|---|
| `devinphillipdavis/osiris-android` | `src/devinphillipdavis/osiris-android` | `com.example.osirisandroid`, `org.osiris.android.keyboard`, `org.osiris.sovereign.demo` | `OsirisSmartKeyboardService` + `PrivacyInputFilter` | Multi-module Gradle (app, keyboard, sdk, runtime-bridge, dnalang-adapter, execution, evidence, governance). App requests `RECORD_AUDIO`. Has a keyboard unit-test result. |
| `devinphillipdavis/osiris-mobile-termux` | `src/devinphillipdavis/osiris-mobile-termux` | `ai.osiris.android` | `OsirisIME` + `ImeBridgeProtocol` | Python Termux runtime + Android app. Requests contacts R/W, mic + FGS-microphone, Bluetooth scan/connect. IME reads `getTextBeforeCursor(2048)` (passive context read) and logs input-lifecycle events. |
| `quantum-osiris/osiris-edge-bridge` | `src/quantum-osiris/osiris-edge-bridge` | `com.osiris.edge.bridge` | none | Ollama bridge app, FGS data-sync, media read; signing-key-preserving `build_apk.ps1`. |
| `quantum-osiris/osiris-node-alpha-snapshot` | `src/quantum-osiris/osiris-node-alpha-snapshot` | — | — | Snapshot of S26 Ultra Termux home + Node Beta WSL2 (2026-11-27). Reference only. |

Remote-only (READ access, not cloned): `osirisdnalang-spec/living-language-model` (pushed 2026-10-07),
`ENKI-420/devn-osd` (pushed 2025-12-11, stale).

## Google Drive (osiris.dnalang@gmail.com)

Read metadata only. ≥25 OSIRIS-related docs in My Drive root (`0AKCaylqQCXjtUk9PVA`), no dedicated
approved-docs folder found. Notable: *OSIRIS High-Level Architecture Summary*, *OSIRIS Hardware Provenance
Entropy Audit* (6 near-duplicate copies), *Osiris QEC v1.2.0 Validation Report*, *OSIRIS Technical Brief for
Quantinuum*. Recommend a single "Approved — OSIRIS" folder before any catalog work.

## Local secrets surface (names only)

`/home/osiris/.env.local`: `VERCEL_OIDC_TOKEN`, `IBM_QUANTUM_TOKEN` (pulled for Vercel env `development`).
An IBM token in a home-directory dotfile is in scope of any process run as `osiris`; see audit.

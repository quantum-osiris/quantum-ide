# Quantum Agent Lab (`quantum-ide`)

**Governed Quantum Research Workbench · `dna::}{::lang` & OpenQASM 3.0 Compiler · HORUS Copilot · Tamper-Evident RFC 8785 Provenance**

**Production:** [quantumagentlab.com](https://www.quantumagentlab.com)  
**Author & Operator:** Devin Phillip Davis — Agile Defense Systems LLC (Lexington, KY · CAGE `9HUP5`)

---

## Overview

`quantum-ide` powers **Quantum Agent Lab**, an independent web workbench and execution worker for authoring, compiling, verifying, and benchmarking parameterized quantum circuits and fault-tolerant quantum error-correction (QEC) protocols in **`dna::}{::lang`** and **OpenQASM 3.0**.

Across every UI surface, API route, and worker execution path, the platform enforces a strict authority boundary between probabilistic assistance and deterministic execution:

> **Core Invariant:** *Models propose; deterministic software authorizes, evaluates, measures, and records outcomes.*

* **No Implied Vendor Affiliation:** Quantum Agent Lab is an independent research workbench. References to IBM Quantum, BlueQubit, Open Quantum, or Quantinuum (H-Series / QCCD) identify compilation targets, published noise/topology models, or operator-configured BYOK adapters and imply no vendor endorsement or bundled hardware access.

---

## Key Capabilities

### 1. Unified HORUS Workbench (`/`, `/workbench`)
* **Dual-Language Source & Lowering:** Author `dna::}{::lang` (`organism` / `gene` / `genome`) or raw **OpenQASM 3.0** with real-time AST diagnostics, deterministic lowering, and 3-Way Lens diffing.
* **Three-Tier Execution Boundary:**
  * **Tier 1 (`Browser Sim`):** Zero-network TypeScript Web Worker statevector & seeded noisy trajectory simulation with deterministic shot sampling and sub-10ms feedback.
  * **Tier 2 (`ISA Dry-Run`):** Target-specific gate decomposition, coupling-map routing estimation, unitary/local-window equivalence proofs (`max |ΔU| < 1e-7`), and governed diff proposals.
  * **Tier 3 (`Hardware QPU`):** Fail-closed, administrator-gated dispatch to authenticated backends (**IBM Quantum Heron r2**, **BlueQubit**, **Open Quantum**) requiring explicit shot-budget reservation and signed approval tokens.
* **Unified Project Explorer & Capture (HORUS Studio):** Capture research passages, import `.dna` / `.qasm` / `.horus.json` snapshots, fork revisions, and inspect grouped revision history. Legacy `/studio` and `/horus-capture.html` routes redirect cleanly to `/?studio=1` while preserving one-time `?capture=` handoffs.

### 2. Interactive Circuit, Topology & QEC Inspection Suite
* **Circuit & Topology Maps:** Tactical parallel-wire and pass-optimized IR diagrams alongside side-by-side **IBM Heron r2 (Heavy-Hex)** vs. **QCCD Trapped-Ion (All-to-All)** coupling graphs highlighting active 2Q couplers and degree-3 bridge SWAP routing overhead.
* **State & QEC Analysis:** Per-qubit 3D-projected Bloch spheres (`<X>`, `<Y>`, `<Z>`, purity) and side-by-side **Syndrome Fault-Injection vs. Matched Control** comparison cards (e.g., 5Q repetition Toffoli recovery, Steane `[[7,1,3]]`, and Laflamme `[[5,1,3]]` 15-branch classical feed-forward).
* **Seeded Pass-Ordering Search & Equivalence Proofs:** Deterministic genetic pass search (`cancel-inverses`, `fuse-rotations`, `commute-schedule`) with certified local-window rewrite Merkle proofs.
* **Bi-Directional Cross-Highlighting:** Hovering or selecting any `gene` invocation, source line, circuit wire, topology node, or Bloch sphere synchronizes highlights across source, lowered gates, and physical couplers.
* **Multi-Backend Decision Matrix:** Side-by-side evaluation across Statevector, Heavy-Hex, and QCCD presets with explicit epistemic tags (`SIMULATOR_MEASURED`, `ANALYTIC_MODEL`, `HEURISTIC_ESTIMATE`, `UNAVAILABLE`) and interactive `p1`/`p2`/`pm` calibration scrubbing.

### 3. Embedded HORUS Copilot, Radar & Integrations
* **HORUS Auto-Router & Vaulted BYOK:** Task-aware model routing across AES-256-GCM vaulted BYOK providers and local runtimes without exposing raw secrets to client bundles or logs.
* **Governed Patch Proposals:** Copilot circuit syntheses and rewrites emit SHA-256 base-bound diff hunks labeled with equivalence status (`UNITARY_EQUIVALENT` vs. `UNVERIFIED-EQUIVALENCE`) requiring explicit operator confirmation before mutating the active buffer.
* **Research Radar & Public Provenance:** Read-only GitHub allowlist browsing, Zenodo metadata draft generation, and sanitized provenance bundle export (automatically stripping recognized credentials and unverified receipt links if source bytes drift).

### 4. Tamper-Evident Provenance & Evidence Ledger
* **Strict Simulation vs. Hardware Separation:** Simulated and dry-run paths never emit `HARDWARE_ATTESTED` or `hardware: true`. Every output carries fail-closed provenance metadata (`[QPU]`, `[SIM]`, `[FIXTURE]`, `[ASSERTED]`).
* **RFC 8785 Canonical Receipts:** Execution capsules, compiler outputs, and ledger entries are canonicalized via **RFC 8785 JCS** (`schemas/evidence-receipt.schema.json`), bound with SHA-256 Merkle chains and Ed25519 / post-quantum-ready signature envelopes, and verifiable offline under `/verify`.

---

## Repository Structure

```text
quantum-ide/
├── app/                  # Next.js 16 App Router pages, Workbench routes & fail-closed API endpoints
├── circuits/             # Starter & research program circuit library (.dna, .qasm)
├── components/           # Workbench UI, HORUS Copilot, Circuit/Topology SVGs, Bloch & QEC inspectors
├── contracts/            # Frozen IDE/runtime API contracts (osiris-ide-api-v1.json)
├── db/migrations/        # Neon Postgres schema, identity bridge, organization & revision migrations
├── docs/                 # Architecture, Neon validation, security & UI verification documentation
├── hooks/                # Client state, Web Worker compiler/simulator & cross-highlight hooks
├── lib/                  # DNA-Lang/OpenQASM 3 compiler, pass search, RFC 8785 JCS & backend adapters
├── public/               # Static assets, brand marks & offline fixtures
├── research/             # Reproducible quantum benchmark specifications & experiment manifests
├── schemas/              # JSON Schemas (evidence-receipt.schema.json, capsule contracts)
├── scripts/              # Migration runners, verification & maintenance utilities
├── sdk/                  # TypeScript SDK & CI integration helpers
├── tests/                # Unit, contract, Postgres & Playwright Chromium e2e suites
└── worker/               # Python execution worker & deterministic backend verification runner
```

---

## Local Development & Setup

### Prerequisites
* **Node.js** 22+ with `corepack` enabled (`pnpm`)
* **Python** 3.11+ (optional, required only for `worker/` and `osiris/` Python test suites)
* **PostgreSQL 16 / Neon Serverless Postgres** (optional for local Tier-1 browser simulation; required for authenticated workspace persistence, organization ledgers, and revision history)

### 1. Install Dependencies

```bash
corepack enable
corepack pnpm install
```

### 2. Configure Environment

Copy `.env.local.example` to `.env.local` (never commit `.env*` files) or run directly inside an isolated **Neon** branch environment without writing credentials to disk:

```bash
# Option A: Ephemeral Neon copy-on-write branch (recommended)
neon checkout pr-verify --create --no-env-pull
neon-env run -- corepack pnpm dev

# Option B: Local .env.local
cp .env.local.example .env.local
corepack pnpm dev
```

Open `http://localhost:3000` (or `/workbench`). Core environment variables (names only):
* `DATABASE_URL` / `NEON_DATABASE_URL` — Neon Postgres connection string for workspaces, auth identity bridge, and benchmark ledgers.
* `ADMIN_EMAILS` — Comma-separated operator email allowlist for administrator RBAC and hardware gate management.
* `OPENQUANTUM_CLIENT_ID`, `OPENQUANTUM_CLIENT_SECRET` ([setup](docs/HORUS_OPEN_QUANTUM.md)), `BLUEQUBIT_API_KEY`, `IBM_QUANTUM_TOKEN`, `IBM_QUANTUM_INSTANCE` — Optional server-side backend credentials (live job submission remains fail-closed behind administrator locks and per-job budget gates).

---

## Verification & Offline Test Suites

All automated test suites run deterministically offline without invoking live QPU hardware, spending cloud credits, or calling external LLM APIs:

```bash
# 1. TypeScript typecheck & linter
corepack pnpm lint
corepack pnpm exec tsc --noEmit

# 2. Unit, compiler, equivalence proof & contract test suite
corepack pnpm test

# 3. Production build check
corepack pnpm build

# 4. Playwright Chromium e2e & HORUS Studio/Workbench regression suite
PLAYWRIGHT_BASE_URL=http://localhost:3000 corepack pnpm exec playwright test

# 5. Python execution worker & governance contract checks
pytest worker/ osiris/tests/ -q
```

---

## Database & Persistence Architecture (Neon Postgres)

Workspace revisions, managed authentication bridges, organization benchmark ledgers, and vaulted session metadata run on **[Neon](https://neon.tech)** serverless PostgreSQL (`@neondatabase/serverless`):

* **Copy-on-Write Isolation:** Ephemeral Neon branches map 1:1 onto per-PR verification and per-experiment sandboxes without mutating production ledgers.
* **Local-First Provenance Truth:** Canonical receipts remain RFC 8785 JSON hash-chained artifacts verifiable offline; Postgres acts as the authenticated revision store, access-control layer, and query surface.

---

## Governance & Contributor Rules

Automated coding agents and contributors operating in this repository must adhere to `AGENTS.md`:
1. **Propose Only:** Leave uncommitted diffs or feature-branch PRs for human review; never push directly to `main`, rewrite history, or deploy to production without explicit operator approval.
2. **Zero Unapproved Spend:** Never submit live QPU jobs, run paid hosted inference, or mutate production database branches during development or CI.
3. **Secret Hygiene:** Never read, print, log, or commit `.env*`, keyrings, `apikey*.json`, or bearer tokens.

---

© 2026 Agile Defense Systems LLC. All rights reserved.

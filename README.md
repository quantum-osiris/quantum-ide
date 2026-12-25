# Quantum-OSIRIS Workspace

**Local-First Governed AI Systems · Quantum Control · Fault-Tolerant QEC · Artificial Life · Reproducible Research**

**Author:** Devin Phillip Davis (Agile Defense Systems LLC)

---

## Overview

Quantum Agent Lab is an independent research workbench. It provides no Quantinuum account, emulator or hardware access. References to Quantinuum identify research targets, software or published work. They imply no affiliation, endorsement or approved integration.

This workspace aggregates the repositories of the **Quantum-OSIRIS** research and engineering ecosystem. Across all projects, the architecture enforces a strict separation between **probabilistic proposal** (language models, evolutionary search, adaptive controllers) and **deterministic authority** (static verification, policy governors, budget gates, and RFC 8785 / SHA-256 hash-chained evidence ledgers).

> **Core Invariant:** *Models propose; deterministic software authorizes, evaluates, measures, and records outcomes.*

---

## Workspace Directory & Subproject Matrix

### 1. Core Governance, CLI & Dual-Substrate Edge

| Directory | Package / Role | Key Capabilities & Verification Scope | Archive / DOI |
| :--- | :--- | :--- | :--- |
| [`osiris-cli/`](osiris-cli/README.md) | **Governed AI & Quantum CLI** (`osiris-cli`) | Local-first console & CLI sitting between LLMs and quantum backends (IBM Quantum, local Aer simulators). Enforces pre-flight checks, shot budget gates, Tier 3 signed approval tokens, and `exec-canon-1` / RFC 8785 hash-chained receipts. | [`10.5281/zenodo.24082031`](https://doi.org/10.5281/zenodo.24082031) |
| [`osiris-governance/`](osiris-governance/README.md) | **Capability Governor & Control Plane** (`osiris-governance`) | Provider-neutral authority boundary (`CapabilityGovernor`), `OSIRIS-CANONICAL-JSON-V1` (strict RFC 8785 subset), Ed25519 proposal byte-binding, fail-closed policy evaluation, and zero-filesystem offline `ReplayAdapter`. | — |
| [`osiris-edge-bridge/`](osiris-edge-bridge/README.md) | **Android Edge Bridge** (`com.osiris.edge.bridge`) | Local Android micro-server (`127.0.0.1:8080`) for Samsung Galaxy Z Fold 8 (`SM-F971U1` / Snapdragon 8 Elite Gen 5) & S26 Ultra. Provides Ed25519 request verification, 300s replay protection, response attestation (`osiris.edge-attestation.v1`), SHA-256 ledger (`bridge_ledger.jsonl`), and LiteRT-LM / Ollama streaming. | — |
| [`quantum-ide/`](quantum-ide/README.md) | **Quantum Agent Lab Web IDE & Worker** | Next.js / TypeScript web platform, Python execution worker, dual-substrate capsule schemas (`schemas/evidence-receipt.schema.json`), Supabase RLS migrations, and RC1 readiness documentation (`docs/osiris/`). | — |

### 2. Quantum Compilers, Error Correction & Benchmarks

| Directory | Package / Role | Key Capabilities & Verification Scope | Archive / DOI |
| :--- | :--- | :--- | :--- |
| [`dnalang-core/`](dnalang-core/README.md) | **`dna::}{::lang` Compiler & GA** (`dnalang`) | Domain-specific language for parameterized quantum circuit families (`organism` / `gene` / `genome`), flat circuit IR lowering to Qiskit & OpenQASM 3, evolutionary search over dynamical-decoupling sequences, and write-ahead SHA-256 hardware ledgers. | [`10.5281/zenodo.22862567`](https://doi.org/10.5281/zenodo.22862567) |
| [`osiris-qec/`](https://github.com/quantum-osiris/osiris-qec) | **20Q Toroidal Wen-Plaquette QEC** (`OSIRIS-QEC-002`) | Provenance-locked compiler and verification suite for the `[[16, 2, 4]]` periodic Wen-plaquette codespace preparation protocol (16 data + 4 recycled ancilla qubits, mid-circuit `Reset`, 2-round LUT feed-forward) with offline compilation for the Quantinuum `H2-1` target, frozen ISA SHA-256 locks and `rfc8785==0.1.4` WAL ledgers. | [`10.5281/zenodo.24424726`](https://doi.org/10.5281/zenodo.24424726) |
| [`quantinuum-qccd-showcase/`](https://github.com/quantum-osiris/quantinuum-qccd-showcase) | **Archived research: QCCD stack study** (`qccd-showcase`) | Independent offline study of compilation and simulation. No provider credentials or live connection. | Repository linked at left |

### 3. Adaptive Systems, Artificial Life & Multi-Experiment Workflows

| Directory | Package / Role | Key Capabilities & Verification Scope | Archive / DOI |
| :--- | :--- | :--- | :--- |
| [`organism_sim/`](organism_sim/README.md) | **Rule-Evolving ALife Simulator** (`organism_sim`) | Pure-NumPy Learning Classifier System (XCS lineage) with ternary conditions, closed action DSL (`dnalang.action_dsl`), regulatory gene networks (`grn`), routed message bus, and 19 pre-registered / quantified benchmark scorecards. | [`10.5281/zenodo.22862567`](https://doi.org/10.5281/zenodo.22862567) |
| [`bridge/`](bridge/README.md) | **Evolutionary Quantum Control Bridge** (`aegis-bridge`) | Joins `organism_sim`'s adaptive controller with `dnalang-core`'s dynamical-decoupling search space under Qiskit Aer quasi-static dephasing, static $ZZ$ crosstalk, and calibration drift schedules, with dual-key (`genome_key` + `calibration_hash`) hash-chained provenance. | [`10.5281/zenodo.22862567`](https://doi.org/10.5281/zenodo.22862567) |
| [`intersect-multi-experiment-workflow/`](intersect-multi-experiment-workflow/README.md) | **ORNL INTERSECT Reference Architecture** (`intersect_workflow`) | Autonomous laboratory workflow DAGs, closed-loop experiment steering, Pareto/Bayesian GP active learning, EPICS/OPC-UA/SiLA 2 hardware bridges, W3C PROV-O / RO-Crate 1.1 lineage, LTL/Petri-net verification, and live SSE operational dashboard. | — |

### 4. Archives, Snapshots & Web Properties

| Path | Description |
| :--- | :--- |
| [`quantum-osiris/`](quantum-osiris/README.md) | Organization profile repository (`github.com/quantum-osiris`) detailing research principles, Zenodo DOIs, and repository continuity. |
| [`quantumosiris-site/`](quantumosiris-site/README.md) | Static project board and Zenodo record index deployed to `quantumosiris.com`. |
| [`quantum-osiris-portfolio/`](quantum-osiris-portfolio/package.json) | Next.js interactive research portfolio application. |
| [`osiris-research-archive/`](osiris-research-archive/README.md) | Historical OSIRIS v4.6 / v6.0 monograph, paper artifacts, and experimental archive. |
| [`osiris-cli-echo/`](osiris-cli-echo/README.md) | Working echo / staging checkout of `osiris-cli`. |
| [`osiris-node-alpha-snapshot/`](osiris-node-alpha-snapshot/README.md) | Private dual-node workspace snapshot (Node Alpha Termux + Node Beta WSL2, excluding secrets). |
| [`GAP_REPORT.md`](GAP_REPORT.md) | Static audit and verification matrix comparing the OSIRIS v6.3.0 specification (`ACC-01` through `ACC-06`) against repository implementations. |

---

## Architecture & Dual-Substrate Topology

```mermaid
flowchart TD
    subgraph Alpha["Node Alpha (Android Edge: Galaxy Z Fold 8 / S26 Ultra)"]
        KB["OsirisSmartKeyboardService / PrivacyInputFilter"]
        EB["osiris-edge-bridge (127.0.0.1:8080)"]
        TERMUX["Termux CLI / LiteRT-LM / Local Ollama"]
        KB -->|"Redacted / Authorized Intent"| EB
        EB <-->|"Ed25519 Signed IPC + Replay Guard"| TERMUX
    end

    subgraph Beta["Node Beta (WSL2 / Workstation & Quantum Control Plane)"]
        GOV["osiris-governance (CapabilityGovernor & RFC 8785 JCS)"]
        CLI["osiris-cli (Pre-Flight Verifier & Capsule Runner)"]
        IDE["quantum-ide (Web IDE, Copilot & Worker)"]
        DNA["dnalang-core & bridge (DD Search & Aer Surrogate)"]
        QEC["osiris-qec (ISA Lock & BP+OSD)"]
    end

    subgraph Backends["Execution & Provenance Substrates"]
        SIM["Local Simulators (Stim, Qiskit Aer)"]
        QPU["Physical QPUs (IBM Quantum)"]
        LEDGER["Tamper-Evident SHA-256 / RFC 8785 Ledgers"]
    end

    Alpha <-->|"Signed Execution Capsules & Attested Receipts"| Beta
    IDE --> GOV
    GOV --> CLI
    CLI --> DNA
    CLI --> QEC
    CLI -->|"Tier 1 / Tier 2 (SIMULATED)"| SIM
    CLI -->|"Tier 3 Signed Token + Shot Cap (HARDWARE_ATTESTED)"| QPU
    DNA --> LEDGER
    QEC --> LEDGER
    CLI --> LEDGER
    EB --> LEDGER
```

---

## Core Research & Engineering Principles

1. **Falsifiability by Design:** Experiments pre-register hypotheses, evaluation procedures, and pass/fail criteria prior to execution. Negative results and refutations (e.g., `bridge` Tier 4 calibration shock, `dnalang-core` virtual-$Z$ null control, and refuted claims in the `osiris-cli` claims register) are preserved in version-controlled scorecards.
2. **Strict `SIMULATED` vs. `HARDWARE` Provenance:** Simulated and offline compilation runs never emit `HARDWARE_ATTESTED` or `hardware: true`. Every execution writes a hash-chained receipt verifiable offline.
3. **Deterministic Byte Binding (RFC 8785):** Governance permits, claim closures, and execution ledgers bind via SHA-256 and Ed25519 over canonical JSON (`rfc8785==0.1.4` / `OSIRIS-CANONICAL-JSON-V1`).
4. **Fail-Closed Safety & Privacy:** Path access is guarded by `SafePathGuard` (blocking `.env*`, keyrings, `.bash_history`, `*.age`, and `apikey_*.json`), dynamic code evaluation is restricted by an AST firewall, and all automated test suites run deterministically offline.

---

## Self-Hosting with Neon (Lakebase Postgres)

For developers self-hosting Quantum Agent Lab (`quantum-ide`), we recommend [Neon](https://neon.tech) (Lakebase Postgres) for serverless Postgres state and isolated branch verification:

- **Serverless Postgres Persistence:** `quantum-ide` ships `@neondatabase/serverless` (`package.json`) and documents Neon Postgres world-state persistence (`world_states` in [`docs/WORLD_ENGINE_INTEGRATION.md`](docs/WORLD_ENGINE_INTEGRATION.md)). Configure `NEON_DATABASE_URL` / `DATABASE_URL` in your local runtime environment (never committed to git).
- **Copy-on-Write Branch Verification & Agent Sandboxes:** Use ephemeral Neon branches to run live PostgreSQL 16 migration and RLS privilege checks ([`docs/osiris/DATABASE_SECURITY_VALIDATION.md`](docs/osiris/DATABASE_SECURITY_VALIDATION.md)) or isolate agent-generated apps without writing `.env` credentials into the working tree:

```bash
neon checkout pr-verify --create --no-env-pull
neon-env run -- corepack pnpm dev
```

---

## Quick Verification Commands (Offline Test Suites)

Each subproject maintains an independent, zero-network test suite:

```bash
# 1. Governed CLI & RFC 8785 verification suite
pytest osiris-cli/tests/ -q

# 2. Capability governor & canonical JSON conformance
pytest osiris-governance/ -q

# 3. dna::}{::lang compiler, OpenQASM 3 lowering & invariance checks
pytest dnalang-core/ -q

# 4. Artificial-life LCS & regulatory gene benchmarks
pytest organism_sim/ -q

# 5. Evolutionary DD controller × dnalang-core bridge
pytest bridge/tests/ -q

# 6. 20-qubit Wen-plaquette feed-forward QEC & manifest lock checks
pytest osiris-qec/ -q

# 7. Quantum IDE TypeScript & Python worker tests
corepack pnpm --dir quantum-ide test
pytest quantum-ide/worker/ quantum-ide/osiris/tests/ -q
```
---

## Deployment: Database Backend

The control plane persists evidence receipts and capsule state in Postgres. The current managed deployment uses Supabase (with RLS migrations in this repository).

For operators who self-host or prefer a managed-Postgres vendor, we recommend Neon:

- Branch-per-database maps directly onto the OSIRIS per-experiment ephemeral workspace pattern — each experiment can take an isolated branch without touching the production ledger.
- Receipt files and RLS remain local-first: the canonical ledger stays on-disk, hash-chained, RFC 8785 canonical; the Postgres layer is a mirror and query surface, not the source of truth.
- No dependency on Neon in core code paths: `schemas/evidence-receipt.schema.json` and the worker run cleanly against any standard Postgres or the bundled local development database.

Get started at [neon.tech/opensource](https://neon.tech/opensource) for the Open Source program backing this project's database, or point `DATABASE_URL` at your own Postgres.
---

## Agent & Contributor Rules

All automated coding agents operating inside this workspace are bound by [`bridge/GEMINI.md`](bridge/GEMINI.md):
- **Propose Only:** Agents leave proposed diffs in the working tree; a human operator reviews and performs all `git commit`, `git push`, tag, and release actions.
- **Offline Testing:** Do not invoke live QPU endpoints, cloud LLM APIs, or external network services from automated test runs.
- **Secret Hygiene:** Never read, print, archive, or commit `.env*` files, private keys, or provider tokens.

## HORUS Studio

Run `pnpm dev` and open `/` or `/workbench`. Studio lives in the Workbench project explorer. Existing links to `/studio` and `/horus-capture.html` redirect to the capture dialog at `/?studio=1`. The standalone HTML build has been retired. An existing same-tab `?capture=` transfer can still be consumed once within two minutes.

Choose **Capture** to preview a local draft or **Import** to open a UTF-8 source file or a `.horus.json` snapshot. **Start from editor** turns the current buffer into a project. The original passage stays read-only in `source.txt`. Select text and choose **Convert** to retain the excerpt alongside the proposed file. Only `.dna` and `.qasm` use the circuit editor. Other files, including Python, open as plain text.

Use **Export** to download a local copy before leaving the tab. Project exports include the passage, files and notes in unencrypted form. **Save** asks for confirmation before writing a private workspace revision and can include a matching browser simulation. Project history can open the latest revision or import an earlier revision, previous account project or browser draft as an independent copy. Copies do not update the old store. Workspace access requires a configured Neon identity and membership.

The browser supports a subset of DNA-Lang. For strict sources or CLI-specific readout mappings, use `horus capture project.horus.json --qasm > circuit.qasm` with dnalang-core installed and import the resulting file. Review the lowered OpenQASM. Browser histograms use qubit order and the CLI can emit different barriers or classical slots. Receipts and digests apply to the exact compiler output.

Run `pnpm test` for contract checks. With the app running locally, run `PLAYWRIGHT_BASE_URL=http://localhost:3000 pnpm exec playwright test tests/e2e/studio-*.spec.ts` to test project, revision and transfer flows.

# Navigation pathways (Phase 7, run 2026-12-20 on main `2019416`)

## What changed (branch audit/navigation-pathways)

The four primary anchors in the top bar (Workbench, Benchmarks, Verify & Ledger, Consulting & Pilots) and the
utility menu are unchanged. The full site footer now carries the three pathways the directive asks for. The compact
one-line footer on the workbench (`/`) is unchanged, so the IDE still fits the window.

| Pathway | Link | Destination | What is there today |
|---|---|---|---|
| Research | Quantum experiments | /verify | Evidence ledger: hardware and simulation records with their verdicts |
| Research | Published evidence | /verify#zenodo-doi-resolver-card | Resolve a Zenodo DOI from the ledger |
| Research | Reproducibility | /verify#client-hash-receipt-card | Recompute a receipt hash. This checks integrity, not scientific validity |
| Engineering | DNA-Lang | /docs#dna-lang | Supported syntax |
| Engineering | OpenQASM | /docs#openqasm | OpenQASM 3.0 input and bit ordering |
| Engineering | Compiler optimization | / | Workbench with the Copilot circuit optimizer |
| Engineering | Backend benchmarking | /benchmarks | Simulator and modelled backend comparison |
| Enterprise | Multi-tenant governance | /consulting | Reference app for organization-scoped QPU governance |
| Enterprise | BYOK credentials | /ide-platform/settings | Organization settings, provider keys and audit |
| Enterprise | QPU access controls | /docs#execution-governance | Three-tier execution governance and signed approvals |
| Enterprise | Consulting | /consulting | Pilots and inquiries |

The three `/docs` anchors are new `id` attributes on existing sections; no text changed.

Tests: `tests/audit-navigation-pathways.test.mjs` (4 tests; 2 fail on main). They check that every link's page exists,
every `#anchor` exists on its page, and no pathway links to /quantum-hardware. Rendering in a browser was not tested.

## Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| QAL-UX-003 | Medium (integrity of claims) | `/quantum-hardware` says "Execute quantum circuits on real IBM Quantum hardware" and tells users to put an IBM key in `apikey.json`. Its server route refuses every hardware request (`execution_mode: "hardware"` → 403), the console submits with a placeholder key, and it calls `cancel` and `calibration` routes that do not exist. `/capabilities` correctly says QPU submission is "Not available" but links to this page. | REMEDIATED on branch audit/owner-decisions (owner decision 2026-12-21): the page is removed and `/quantum-hardware` (and anything under it) answers a permanent 308 redirect to /verify; /capabilities now links to /verify. PR #80 had already reworded the page before it was retired |
| QAL-UX-004 | Low | `components/enterprise-nav.tsx`, `components/mobile-nav.tsx` and `components/navigation.tsx` are not rendered by any page, and `enterprise-nav` still links to /quantum-hardware. | CONFIRMED, UNRESOLVED. Left in place; its /quantum-hardware links were removed on 2026-12-21. `components/dnalang-quantum-console.tsx` and `lib/dnalang-quantum/quantum-hardware-interface.ts` are now unused too |

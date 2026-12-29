# Quantum Agent Lab task list (owner · files · status · next step)

- DONE · Codex · lib/terminal-lab, components/workbench/terminal-lab.css, infra/terminal-lab/horus.*, docs/horus-terminal.md, terminal tests · verified built-in help, reviewed ASCII banner and context recovery.
- DONE · claude · lib/horus/sessions.ts, app/api/horus/sessions, components/horus/live-sessions.tsx · live HORUS sessions in the IDE (list/create/message/events/diff/cancel, offline + hosted states); verified against a live `horus serve`.
- DONE · claude · app/, components/ (.tsx visible text) · OSIRIS → Quantum Agent Lab / HORUS; tests updated (556 pass).

## Sprint 08

- DONE · Codex · Snapshot reconciliation. Commit [173e7f4](https://github.com/quantum-osiris/quantum-ide/commit/173e7f4f6758cf3a56ccdbf82d8da7a1df38b771) already merged the loopback guard, PCID staging, hardware drawer and public GitHub, ledger and research routes. Focused tests passed. The original attic copy was unavailable for byte comparison.
- DONE · Codex · Updated API copy, README and [syntax guide](docs/dna-lang-supported-syntax.md). Retained OSIRIS service and compatibility names. Added regression coverage for API naming and versioned circuit handling.
- REVIEW · Codex · [QAL-MES-001 v2.2 draft](QAL-Project-Instructions.md) reconstructs the standing instructions from the supplied audit. Compare against the original v2.1 text if recovered.
- BLOCKED · Codex · Retrieve the original `HORUS_Copilot_Kit.zip`, `HORUS_Integration.zip` and `HORUS-0.2.0-and-BlueQubit-studies.zip`. Record hashes and compare contents against the checked-in Copilot, HORUS and BlueQubit code before integrating any missing changes.
- VERIFICATION · Codex · Planner and worker suites ran. See the [Sprint 08 verification report](https://github.com/quantum-osiris/horus/blob/feat/sprint-08-qualification/reports/08_cross_repo_verification.md) for production build, desktop and mobile Chromium coverage, skips and follow-up.

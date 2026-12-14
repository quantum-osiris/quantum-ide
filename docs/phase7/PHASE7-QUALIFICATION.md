# PHASE 7 — Independent Scientific Qualification & Operational Integration

Repo: `quantum-osiris/quantum-ide` @ HEAD `261be42c3806783e7abe6f0af3bfe33a8d148513` (unmodified; all work is uncommitted working-tree changes).
Execution class of every run in this phase: **CLASSICAL_SIMULATOR**. No pushes, no publication, no QPU, no credentials touched.

## 1. Clean-room verification (independently reproduced)

- Isolated copy at `/tmp/phase7-cleanroom` (tar copy; `.env*` excluded — no secrets copied; original tree untouched).
- Recorded: HEAD `261be42…`, dirty entries 76, `source_tree_sha256=750927eb330361a47bdaff979bd6a3dbcaf5137156ea31e0603319df3a59eb00`, `pnpm-lock.yaml` sha256 `47f6cd09…`, `working_tree_patch_sha256=4f37ebe9…`, node v22.23.5 / python 3.14.4 / pnpm 10.34.9, Ubuntu 26.04.1 WSL2 x86_64, NVIDIA RTX 5070 Ti Laptop GPU.
- Reproduced the reported **574-test baseline**: node suite 514 (513 pass + 1 environment skip: `editor-model.test.mjs` skips without `.next` build output, excluded from the copy), python 60 (worker 10, planner 27, verifier 23). **0 failures.**
- All 3 evidence receipts re-verified in the cleanroom by both verifiers (TS + independent Python JCS): `INTEGRITY_VERIFIED`, `SIMULATION_ONLY`.
- Correlated-defect note: TS generator/verifier share `lib/osiris/jcs.ts`, so same-language self-consistency is not treated as independent; the cross-language Python verifier is the independent control (see `docs/phase7/EVIDENCE-PROVENANCE.md`).

## 2. Evidence provenance hardening — IMPLEMENTED_VERIFIED

- Digest preimages documented in `docs/phase7/EVIDENCE-PROVENANCE.md` (file sha, canonical receipt sha, input shas, source-tree sha, patch digest, extension sha, Ed25519 signature).
- Uncommitted source is now bound to receipts: `verification_extension.source_snapshot = {git_commit, dirty_patch_sha256 (sha256 of git diff --binary), dirty_file_count}` on every newly minted receipt and in the claims manifest; receipts regenerated and dual-verified.
- Unsigned-hash vs authenticated-signature boundary documented; current receipts are UNSIGNED / NOT_IN_LEDGER and say so.
- Empty placeholders quarantined to `evidence/placeholders/` (still rejected as MALFORMED_PAYLOAD); `verify_osiris_pr.py` now fails closed on malformed artifacts instead of crashing.

## 3. Independent mathematical verification — IMPLEMENTED_VERIFIED

`tests/phase7-independent-math.test.mjs` (7 tests) uses a from-scratch oracle (own complex statevector, partial trace, symplectic Pauli algebra, Born-rule instruments, Kraus trace-preservation), never the production transform as its own oracle:

- Bell state exact probabilities vs production sampler (8192 shots, within 4/√N).
- Reference U†U = I; state normalization; reduced density matrix of Bell = I/2 (exact).
- Measurement-conditioned feed-forward: exact branch probabilities vs production dynamic run (00/11 only); also established the DSL rule that `cleave q -> s[0]` (slot form) is required for `when` conditions to see the measured bit.
- Channel (not unitary) equivalence for dynamic recovery: CPTP verdict EQUIVALENT (max |ΔJ| = 3.3e-16) while unitary-only comparison correctly fails — instruments, not unitaries, are the right oracle for dynamic circuits.
- [[5,1,3]] stabilizers commute + independent (own GF(2) rank); 15 weight-1 faults → 15 distinct nonzero syndromes (perfect code); Laflamme suite 16/16.
- Steane [[7,1,3]] syndromes cross-checked against production `runQecSyndromeCheck` for all 7 weight-1 X faults; residuals commute with all stabilizers.

## 4. QEC qualification — IMPLEMENTED_VERIFIED (simulation only; no FT/threshold claims)

`docs/phase7/SCIENTIFIC-BENCHMARKS.json` records per-code: n/k/d, stabilizers, extraction circuit, decoder, fault model, measured LER + Wilson 95% CI. Findings: [[5,1,3]] corrects all 15 weight-1 Pauli faults (16/16 incl. control) in ideal simulation; a mid-syndrome ancilla X fault produces a **weight-2 hook error beyond the d=3 correction radius (t=1)** — recorded as a limitation, which is why fault tolerance is NOT claimed. Break-even sweep R=1..5 under the Heron-r2 regime: **NULL_RESULT** (no break-even), published as null.

## 5. Adaptive QEC comparative benchmark — IMPLEMENTED_VERIFIED

Strategies A (unencoded), B (static coherent), C (measurement-conditioned dynamic), D (adaptive + heavy-hex routing) with resource accounting (qubits, depth, 2Q/3Q gates, measurements, resets, conditionals, shots, Wilson CIs): unencoded logical failure 23/2048 [0.75%, 1.68%]; routed 2Q gates coherent 50 → dynamic 20 (−60%). Claim classes kept separate: optimization benefit ≠ logical error suppression ≠ quantum advantage. **Quantum advantage: NOT_CLAIMED** (claims firewall blocks it for simulator evidence).

## 6. Backend qualification matrix — IMPLEMENTED_VERIFIED

`docs/phase7/BACKEND-CAPABILITIES.json` + `lib/quantum/backend-capabilities.ts` (`negotiateBackend`, fail-closed, tested). Native TS simulator fully probed (mid-circuit measurement, conditionals, reset, dynamic execution, MAX_QUBITS=12 / MAX_SHOTS_EXACT=50000). Qiskit Aer/pytket/guppy/rfc8785 **not installed** → marked UNSUPPORTED with probe evidence (no installs authorized). BlueQubit/QPU → unavailable, fail-closed (no credentials; alias backend ids rejected).

## 7. OSIRIS / DNA-Lang integration — IMPLEMENTED_VERIFIED

Sibling revisions recorded in `REQUIREMENTS-TRACEABILITY.json`: osiris-cli `f93333ce`, dnalang-core `8e8b3e6`, osiris-governance `9141245`, osiris-edge-bridge `6e42967`, osiris-android `966ffdc`, bridge `d9e5a0e`, organism_sim `3444495`, osiris-qec `d180eed`. The execution path reuses the existing `osiris.execution-capsule.v1` contract (worker/osiris_capsule_handler.py, Ed25519-signed, nonce-replay protected, expiry-enforced) and the shared RFC 8785 receipt verifier — no parallel ledgers, brokers, or compilers introduced. SYS-024 claims firewall and SYS-025 (no eval/exec; AST-only parsing) verified by tests.

## 8. Dual-substrate — Beta VERIFIED / Alpha BLOCKED

Node Beta qualified by execution (all 591 tests). Node Alpha (Fold 8/Termux) **BLOCKED — device not present; no Alpha execution claimed**. See `DUAL-SUBSTRATE-STATUS.json`.

## 9–11. Workbench, security, publication

Workbench surfaces real receipts/results only (no fabricated telemetry added). 30 adversarial security tests fail closed (`SECURITY-QUALIFICATION.json`). Publication enforcement inspected + tested: mint-pr gate blocks unqualified hardware receipts, timing-safe token compare, explicit 503 without credentials; **no DOI minted, no external call made** (`RELEASE-GATE-REPORT.json`).

## 12. Engineering debt

`pnpm lint`: **0 errors, 183 warnings** (181 pre-existing + 2 in new files). Top rules: `no-unused-vars` 70, `no-explicit-any` 25, `no-unused-expressions` 6, react-hooks refs-during-render 4 (the security-relevant ones are the React hook warnings — prioritized for the next phase; no cosmetic refactoring performed).

## Verification totals (this phase, main tree)

- node `scripts/run-tests.mjs`: **531/531 pass, 0 fail** (514 baseline + 17 new phase-7 tests)
- python: worker **10/10**, planner **27/27**, verifier **23/23** → **60/60**
- `pnpm exec tsc --noEmit`: clean. `git diff --check`: clean.
- `scripts/ci/verify_osiris_pr.py`: 3/3 current capsules PASS, exit 0.

## Reproduce

```bash
cd ~/src/quantum-osiris/quantum-ide
node scripts/run-tests.mjs                                  # 531 pass
python3 -B -m unittest tests.test_verify_osiris_pr tests.test_phase56_receipts  # 23 OK
(cd worker && python3 -B -m unittest test_phase2_conformance test_receipt_provenance_defaults)  # 10 OK
python3 -B -m unittest discover -s osiris/tests              # 27 OK
node scripts/ship-advantage-claims.mjs                     # regenerate genuine receipts
node scripts/phase7-benchmark.mjs                         # SCIENTIFIC-BENCHMARKS.json
node scripts/phase7-backends.mjs                           # BACKEND-CAPABILITIES.json
node scripts/phase7-artifacts.mjs                          # manifest/security/gates/traceability JSON
python3 -B scripts/ci/verify_osiris_pr.py                   # 3/3 PASS
pnpm exec tsc --noEmit && pnpm lint                         # clean / 0 errors
```

## Dispositions summary

IMPLEMENTED_VERIFIED: clean-room reproduction, provenance hardening, independent math, QEC records (sim), A–D benchmark, backend matrix, integration path, security qualification, publication enforcement, lint inventory.
NULL_RESULT: QEC break-even R=1..5 under the named regime. QUARANTINED: PHYSICAL_QPU release qualification (G7). BLOCKED: Node Alpha qualification (device absent). NOT_CLAIMED: fault-tolerant computation, error-correction threshold, quantum advantage.

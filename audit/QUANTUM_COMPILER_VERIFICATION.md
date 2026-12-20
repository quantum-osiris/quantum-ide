# Quantum compiler verification (Phase 4, part 1)

- Compiler/simulator: `lib/quantum/engine.ts` (`dna-lang-ts-statevector/1.0`) at commit `6bd627b5`.
- Transformation passes found:
  - in `lib/quantum/engine.ts`: parse (DNA-Lang or OpenQASM 3) → `CompiledGate[]` → OpenQASM 3 emission
    (`formatQasmAngle`). The engine itself has no optimization pass.
  - in `lib/quantum/optimizer.ts` (used by the Copilot's `optimize_circuit` tool): `cancel-inverses`,
    `fuse-rotations`, `commute-schedule`, and `searchPassOrderings` over their orderings; patches are re-emitted by a
    second emitter, `emitOpenQasm3` in `lib/quantum/circuit-ops.ts`, which prints angles at full precision.
- Reference: an independent numpy statevector written for this audit from the OpenQASM 3 `stdgates` definitions
  (`audit/compiler-verification/reference_check.py`); it shares no code with the engine.
- Tolerance: `1e-10` maximum absolute amplitude difference after removing global phase. Float64 statevectors with
  fewer than 20 gates accumulate error near `1e-15`, so `1e-10` leaves five orders of margin while still catching
  any wrong matrix or wire order.
- Reproduce (numpy 2.5.3, Node 22.24), from `audit/compiler-verification`:
  `python3 make_specs.py specs.json`, then
  `node dump_engine.mjs "$(git rev-parse --show-toplevel)" specs.json out.json && python3 reference_check.py specs.json out.json report.json`, and
  `node dump_optimizer.mjs "$(git rev-parse --show-toplevel)" specs.json opt.json && python3 reference_check_optimizer.py specs.json opt.json report_optimizer.json`.

## Results: engine and lowering (run 2026-12-20, `report.json`: 27 PASS, 1 FAIL)

| Circuit | Check | Max abs diff | Status |
|---|---|---|---|
| bell, ghz4 | spec → OpenQASM 3 text → engine vs numpy | ≤ 1.1e-16 | PASS |
| clifford_t_mix (h s t sdg tdg sx y z cz swap) | same | 7.9e-17 | PASS |
| toffoli (ccx) | same | 1.1e-16 | PASS |
| opt_cancellable, opt_fusable, opt_commuting (optimizer targets) | same | ≤ 2e-16 | PASS |
| param_random_0..4 (rx ry rz p rzz cx h, seeded random angles) | same | ≤ 1.4e-16 | PASS |
| 8 built-in templates (bell, GHZ-4, joint-stabilizer, Steane-7, rep-d3 syndrome, bit-flip recovery, Shor-9, Ising Trotter) | engine gate application vs numpy on the compiled gate list | ≤ 8.9e-16 | PASS (8/8) |
| 7 templates | source → emitted OpenQASM 3 → recompile, equal up to global phase | 0 | PASS (7/7) |
| ising-trotter-4q | same | 1.6e-9 | **FAIL** |

Gate lists parsed from the generated QASM matched the specs exactly (op, wires, angles to 1e-12) in all 12 cases.

## Results: optimizer passes (`report_optimizer.json`: 60 PASS, 0 FAIL)

For each of the 12 specs, each single pass, the best `searchPassOrderings` result, and that result after
re-emission with `emitOpenQasm3` and recompilation were compared with the **original** spec as full unitaries
(all basis states, global phase removed) in the numpy reference.

| Circuit | Best ordering found | Gates before → after | Max abs diff |
|---|---|---|---|
| opt_cancellable | cancel-inverses | 10 → 2 | 2.2e-16 |
| opt_fusable | commute-schedule → fuse-rotations | 9 → 5 | 6.7e-16 |
| opt_commuting | commute-schedule → fuse-rotations | 9 → 8 | 1.6e-16 |
| clifford_t_mix, param_random_0, param_random_1 | fuse-rotations | 10 → 8, 12 → 10, 12 → 10 | ≤ 4.9e-16 |
| other 6 specs | identity or commute-schedule | unchanged count | ≤ 3.6e-16 |

All 60 comparisons pass. The Copilot also refuses a patch whose own check is anything other than
`UNITARY_EQUIVALENT` unless the user confirms (`validatePatchApplication`, read in code).

## Finding QAL-COMP-001 — Emitted OpenQASM rounds angles to 8 decimal places

- **Evidence:** `formatQasmAngle()` in `lib/quantum/engine.ts` returns `Number(rad.toFixed(8)).toString()`. For the
  Ising Trotter template, `rzz(1.0471975511965976)` is emitted as `rzz(1.04719755)`, and recompiling the emitted
  QASM gives a state that differs by 1.6e-9 in amplitude (infidelity ~1e-17).
- **Impact:** the circuit the browser simulates and the circuit that "Export QASM", capsules and their
  `qasmSha256` describe are not identical for non-terminating angles. Each rotation is off by at most 5e-9 rad.
  Numerically negligible for today's results; it matters for exact reproducibility claims and content-addressed
  hashes.
- **Proposed fix (not made):** emit `rad.toString()`, which round-trips a float64 exactly. That changes the emitted
  text and `qasmSha256` for every circuit with such angles, so existing receipts, fixtures and tests that pin QASM
  text or hashes would change. That's a decision for the owner, so it isn't in a PR yet.
- **Two emitters disagree:** the optimizer's emitter (`circuit-ops.ts`, `formatAngle`) already prints the shortest
  round-trip form, so the same circuit exported from the editor and from a Copilot patch can differ in text and hash.
- **Status:** CONFIRMED, UNRESOLVED.

## Not covered yet (NOT_TESTED)

- Dynamic circuits (mid-circuit measurement, reset, classical feed-forward): the harness skips any gate list with
  `reset` or a condition. Unitary equivalence is not sufficient there; it needs a channel/instrument comparison or
  per-branch distribution tests against a reference with feed-forward.
- Noisy simulation (depolarizing and readout channels) and shot sampling statistics.
- Backend lowering to hardware ISAs: the site does not transpile to device gate sets (that is in osiris-cli).
- Circuits above 3 qubits with random angles; the templates cover up to 9 qubits.
- The optimizer on circuits with measurements, resets or conditions (its local-window and CPTP checks were not
  independently re-derived).

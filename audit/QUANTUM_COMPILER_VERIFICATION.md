# Quantum compiler verification (Phase 4, parts 1 to 3)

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
- **Status:** REMEDIATED by PR #80 (`d3a016d`, 2026-12-21), which emits `rad.toString()`. Rerun on branch
  audit/owner-decisions: engine and lowering checks 28/28 PASS (was 27/28); dynamic-circuit A vs B difference 0.

## Part 3: dynamic circuits (run 2026-12-20 on main `2019416` plus this branch, `report_dynamic.json`)

**Method.** `reference_check_dynamic.py` shares no code with the engine. It has its own OpenQASM 3 reader for the
subset these circuits use (declarations, `gate`/`def` inlining, mid-circuit `measure`, `reset`, `if (a == v && ...)`,
compile-time `for` loops and `if (r < k)` guards, bit copies) and an exact branching statevector simulator: each
mid-circuit measurement splits the state by its Born probabilities, so every case gives an exact distribution, not a
sample. `dump_dynamic.mjs` records, per case, the engine's compile result, the OpenQASM 3 it emits, and its own
sampled counts (4096 shots, the engine's cap for dynamic circuits; seed 20261220; noise off).

Three comparisons per case:

- **A vs B (compiler):** reference run of the original source vs reference run of the engine's emitted OpenQASM 3.
  For DNA-Lang sources the reference can only read the emitted QASM, so B is the only compiler evidence there.
- **C (simulator):** engine samples vs the exact distribution of the engine's own count key. Every sampled outcome
  must have nonzero exact probability and total-variation distance must be at most 0.05.
- **Recovery:** for a correctable fault, the data qubits must return to |0...0> with probability 1 (tolerance 1e-9).

**Cases (78, plus 2 reset probes added 2026-12-21).**

| Family | Cases | Result |
|---|---|---|
| [[5,1,3]] Laflamme, OpenQASM source: no fault + X/Y/Z on each of 5 data qubits, 3 input states | 48 | 48 PASS |
| [[5,1,3]] Laflamme, DNA-Lang source via `buildLaflamme513DnaVariant` | 16 | 16 PASS |
| 3-qubit bit-flip code, one round of feed-forward: no fault, X on each qubit, Z on each qubit | 7 | 7 PASS |
| Same code, three rounds with ancilla reset | 7 | 7 PASS |

- Largest A vs B probability difference: 1.04e-9 on 2026-12-20, from the 8-decimal angle rounding in QAL-COMP-001;
  0 on the 2026-12-21 rerun after PR #80 removed the rounding.
- Largest total-variation distance between engine samples and the exact distribution: 0.0095.
- Z faults on the bit-flip code are negative controls. A bit-flip code cannot correct them, and the reference gives
  P(data restored) = 0.25 for each, as expected (`EXPECTED_NOT_CORRECTED`).
- The engine's own `runLaflamme513ValidationSuite` also reports 16/16.

What this supports: for these 78 noiseless circuits, the engine's compile, export and simulation of mid-circuit
measurement, reset and feed-forward agree with an independent reference, and the shipped [[5,1,3]] and bit-flip
programs correct the faults they claim to correct, in simulation. It says nothing about noise, hardware, or
circuits outside this subset.

## Finding QAL-COMP-002 — the count key is the last measurement per qubit, not the final state

- **What:** in the trajectory path of `simulateSource` (used for any circuit with mid-circuit measurement), each count
  key is built from `cbits[q]`, the result of qubit q's last measurement, with `0` for a qubit that was never
  measured. A qubit that is measured, reset and not measured again keeps its old result in the key.
- **Evidence:** in 32 of the 78 cases the exact count-key distribution differs from the final-state distribution.
  Example: [[5,1,3]] with an X fault on q[0]. The ancilla q[5] is reset to |0>, but its last syndrome bit was 1, so
  the engine reports `100000` for every shot. The reference agrees once it models the same key, so the sampler is
  consistent with its own definition.
- **Impact:** a reader can take `100000` to mean the ancilla ended in |1>. The key also does not match any declared
  classical register, which is what hardware returns. The data-qubit bits are right.
- **Owner decision (2026-12-21):** keep the histogram, add reset metadata beside it, and record `reset_count` in the
  simulation receipt.
- **Done on branch audit/owner-decisions:** `simulateSource` now returns `resetEvents`, one entry per reset op: qubit,
  step (index in the compiled gate list), source line, shots in which it ran, mean pre-reset P(|1>) and `postReset: 0`.
  The workbench shows them under the histogram with a line saying that each bit is that qubit's last measurement and
  that a reset qubit ends in |0>. The receipt carries `reset_count` when there is at least one reset. It is left out of
  the `receipt_sha256` preimage, because the legacy v1 hash is recomputed identically by the engine, the TypeScript
  verifier and the Python worker; the count is fixed by the circuit that `qasm_sha256` commits to. Counts,
  `output_sha256` and `receipt_sha256` are unchanged for every circuit.
- **Verified:** the reference now computes each reset's exact pre-reset P(|1>) and the probability that it ran. Over
  80 cases (73 with resets, including two new probes with a reset on a superposed qubit and a reset under a
  condition) the engine's values agree to within 1e-7, `firedShots` equals the shot count wherever the reset always
  runs, and `reset_count` matches the compiled circuit (`report_dynamic.json`, check `R`).
- **Not changed:** the decision text describes the histogram as classical-register counts. It is not: it is keyed by
  each qubit's last measurement (see above). Switching to declared classical registers would change `output_sha256`
  and was not part of the decision, so it waits for a separate yes.
- **Status:** REMEDIATED as decided (metadata added); the histogram semantics are UNRESOLVED.

## Finding QAL-COMP-003 — a branch on a copied classical bit never fired; the export dropped the copy

- **What:** `b[0] = a[0]` was recorded only as an extra target on the earlier measurement. The simulator wrote only the
  primary slot, so `if (b[0] == 1)` read a slot nobody wrote, and the emitted OpenQASM 3 omitted the copy, so the
  exported program had the same fault. In the multi-round bit-flip template this dropped the `syndrome_history`
  record from the export. No shipped template branches on a copied bit, so no shipped result changed.
- **Evidence:** before the fix, the program `x q[0]; a[0] = measure q[0]; b[0] = a[0]; if (b[0] == 1) { x q[1]; }
  m[0] = measure q[1];` gave `01` for all shots; the reference and the fixed engine give `11`.
- **Fix (this branch):** copied bits get their own classical slots, the simulator writes them when the measurement
  happens, and the emitter writes `c[dst] = c[src];` after the measurement. The emitted text is a fixed point under
  recompilation. The multi-round template's emitted QASM now contains its 6 history copies, so its `qasmSha256`
  changes; no other template's emitted text changes.
- **Tests:** `tests/audit-dynamic-circuits.test.mjs` (3 tests fail on the old engine and pass on the fix).
- **Status:** REMEDIATED (local tests; CI on the draft PR pending).

## Finding QAL-COMP-004 — measurement or bit copy inside `if (...)` ran unconditionally

- **What:** the QASM measurement handlers and the copy handler ignored the active condition, and DNA-Lang `cleave`
  inside `when` did the same. `if (a[0] == 1) { m[0] = measure q[1]; }` compiled with no diagnostic and measured
  every time.
- **Fix (this branch):** fail closed. The compiler now refuses a measurement or bit copy inside a classical condition
  with an error that says why. Supporting conditional measurement properly is a larger change and is not made.
- **Tests:** two tests in `tests/audit-dynamic-circuits.test.mjs` fail on the old engine and pass on the fix. Every
  shipped template still compiles and round-trips.
- **Status:** REMEDIATED (refusal only; conditional measurement itself is UNRESOLVED).

## Not covered yet (NOT_TESTED)

- Dynamic circuits with noise, conditional resets inside nested conditions, and `while` loops (not in the subset).
- Circuits that branch on a bit written by more than one measurement in the same shot beyond the multi-round template.
- Noisy simulation (depolarizing and readout channels) and shot sampling statistics.
- Backend lowering to hardware ISAs: the site does not transpile to device gate sets (that is in osiris-cli).
- Circuits above 3 qubits with random angles; the templates cover up to 9 qubits.
- The optimizer on circuits with measurements, resets or conditions (its local-window and CPTP checks were not
  independently re-derived).

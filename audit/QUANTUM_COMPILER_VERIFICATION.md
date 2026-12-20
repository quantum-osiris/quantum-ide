# Quantum compiler verification (Phase 4, part 1)

- Compiler/simulator: `lib/quantum/engine.ts` (`dna-lang-ts-statevector/1.0`) at commit `6bd627b5`.
- Transformation passes found: parse (DNA-Lang or OpenQASM 3) → `CompiledGate[]` → OpenQASM 3 emission. No
  optimization, cancellation or decomposition pass exists in the engine (searched), so "optimized vs original"
  equivalence reduces to "source vs lowered/emitted".
- Reference: an independent numpy statevector written for this audit from the OpenQASM 3 `stdgates` definitions
  (`audit/compiler-verification/reference_check.py`); it shares no code with the engine.
- Tolerance: `1e-10` maximum absolute amplitude difference after removing global phase. Float64 statevectors with
  fewer than 20 gates accumulate error near `1e-15`, so `1e-10` leaves five orders of margin while still catching
  any wrong matrix or wire order.
- Reproduce: `cd audit/compiler-verification && python3 make_specs.py specs.json && node dump_engine.mjs "$(git rev-parse --show-toplevel)" specs.json out.json && python3 reference_check.py specs.json out.json report.json` (numpy 2.5.3, Node 22.24).

## Results (run 2026-12-20, `report.json`)

| Circuit | Check | Max abs diff | Status |
|---|---|---|---|
| bell, ghz4 | spec → OpenQASM 3 text → engine vs numpy | ≤ 1.1e-16 | PASS |
| clifford_t_mix (h s t sdg tdg sx y z cz swap) | same | 7.9e-17 | PASS |
| toffoli (ccx) | same | 1.1e-16 | PASS |
| param_random_0..4 (rx ry rz p rzz cx h, seeded random angles) | same | ≤ 1.4e-16 | PASS |
| 8 built-in templates (bell, GHZ-4, joint-stabilizer, Steane-7, rep-d3 syndrome, bit-flip recovery, Shor-9, Ising Trotter) | engine gate application vs numpy on the compiled gate list | ≤ 8.9e-16 | PASS (8/8) |
| 7 templates | source → emitted OpenQASM 3 → recompile, equal up to global phase | 0 | PASS (7/7) |
| ising-trotter-4q | same | 1.6e-9 | **FAIL** |

Gate lists parsed from the generated QASM matched the specs exactly (op, wires, angles to 1e-12) in all 9 cases.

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
- **Status:** CONFIRMED, UNRESOLVED.

## Not covered yet (NOT_TESTED)

- Dynamic circuits (mid-circuit measurement, reset, classical feed-forward): the harness skips any gate list with
  `reset` or a condition. Unitary equivalence is not sufficient there; it needs a channel/instrument comparison or
  per-branch distribution tests against a reference with feed-forward.
- Noisy simulation (depolarizing and readout channels) and shot sampling statistics.
- Backend lowering to hardware ISAs: the site does not transpile to device gate sets (that is in osiris-cli).
- Circuits above 3 qubits with random angles; the templates cover up to 9 qubits.

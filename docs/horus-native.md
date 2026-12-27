# Compile and simulate from HORUS

Choose **Compiler** beside Source, or type a command in Workbench HORUS or Terminal → HORUS Copilot.

| Command | Action |
|---|---|
| `/assist compile` | Export the compiled program without taking shots. |
| `/assist simulate` | Compile and sample explicit measurements with the selected simulator. |
| `/assist verify` | Add checks for the observed outcomes, as described below. |

Review the chosen route, current editor source, shot count and seed. Confirm to run. Unsaved edits are included. Changing the source, file, scope or run settings invalidates the review. Cancel sends nothing. A write-enabled Neon session is required. No connected shell, browser model or inference key is required. The compiler receives only the submitted source and run settings. It never submits hardware jobs.

## How routing works

| Program | Export | Ideal simulator | Additional Verify checks |
|---|---|---|---|
| Supported Clifford gates with one-to-one final readout | Rust, LLVM 19, QIR 2.0 Base and Stim | Native Stim, up to 256 qubits | Independent stabilizer tableau checks whether each observed outcome is possible. |
| Static T, T†, rotations, RZZ or Toffoli | Rust, LLVM 19 and QIR 2.0 Base | Statevector, up to 12 qubits | Normalization, nonzero support and a same-seed replay. |
| Mid-circuit measurement, reset, conditional recovery, copied or reused readout slots | Ordered Workbench IR and OpenQASM 3 | Statevector trajectories, up to 12 qubits | Normalization and a same-seed replay of counts and per-operation firing totals. |
| Explicit phase gate `p` outside the installed QIR emitter | Workbench IR and OpenQASM 3 | Statevector, up to 12 qubits | As above, depending on whether the circuit has dynamic operations. |

The router uses gate types. Even a special Clifford angle in a rotation takes the statevector route. All routes emit `circuit.qasm`. The native route verifies the LLVM module and reparses its bitcode before returning `circuit.ll` and `circuit.bc`. The Workbench route preserves exact parameters and classical dependencies in `circuit.ir.json`. No branch is dropped to fit the static QIR profile. Unsupported timed programs and over-budget runs stop with an error. No implicit final measurements or hardware fallback are added.

## Try a measured recovery

Paste this into the Workbench and use `/assist verify`.

```qasm
OPENQASM 3.0;
include "stdgates.inc";
qubit[2] q;
bit[3] c;
h q[0];
cx q[0], q[1];
c[2] = measure q[0];
reset q[0];
if (c[2] == 1) x q[1];
c[1] = measure q[0];
c[0] = measure q[1];
```

The first measurement projects both entangled wires onto the same value. Reset clears the first wire and leaves the recorded syndrome intact. When that syndrome is one, X clears the other wire. Only `000` and `100` are allowed. The feed-forward firing count should equal the count of `100`. Removing the conditional X gives the control outcomes `000` and `101`.

The histogram shows the last value written to each measured classical slot, highest slot first. Copies preserve earlier syndromes when the original bit is reused. Unmeasured slots are omitted. Open `statevector.json` for zero-based gate indices and firing totals. The UI labels steps starting at one. The Verify checks establish replay consistency or allowed outcomes. They cannot establish hardware performance, entanglement, error-correction thresholds or arbitrary circuit equivalence.

## Limits and provenance

- Input is capped at 64 KiB, 8,192 operations, 256 measured slots and 1–4,096 shots with an unsigned 32-bit seed. The IR and response are each limited to 4 MiB. Dynamic work grows with gates, shots and state width. A separate work budget rejects expensive runs before quota reservation. Reduce the shots or circuit size if the budget is exceeded.
- `[SIM]` identifies simulator samples. `[DRY-RUN]` means there were no shots. The selected browser noise preset does not affect these ideal runs. A verified run reserves one set of requested shots against the organization quota. Cancellation may leave the reservation consumed. No model or hardware credentials are passed to the compiler.
- The browser recomputes the expected route from the reviewed source and verifies each artifact, including decoded bitcode, before enabling downloads. `manifest.json` carries the output map. `receipt.json` contains RFC 8785 canonical data and SHA-256 digests. The original Stim route retains `qal.native.v1`. Statevector samples and Workbench-only exports use `qal.native.v2`. Retain the exact source and receipt. Digests do not authenticate a signer, and replay can vary across sampler versions and platforms.

The [compiler guide](../tools/horus-compiler/README.md) covers rebuilding the pinned native executable.

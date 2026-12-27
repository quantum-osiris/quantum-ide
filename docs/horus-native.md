# Compile and simulate from HORUS

Choose **Compiler** beside Source, or type a command in Workbench HORUS or Terminal → HORUS Copilot.

| Command | Action |
|---|---|
| `/assist compile` | Export the compiled program without taking shots. |
| `/assist simulate` | Compile and sample explicit measurements with the selected simulator. |
| `/assist verify` | Add checks for the observed outcomes, as described below. |
| `/assist noisy stim` | Require native noisy Stim for the active static Clifford circuit. |
| `/assist distance` | Compare generated repetition memories at d = 3, 5, 7 and 9 without sending the editor. |
| `/assist sweep` | Sweep a measured logical bit over seven error settings with Wilson intervals. |
| `/assist adaptive qir` | Export a QIR 2.0 Adaptive Profile program with LLVM bitcode, no sampling. |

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

Select Ideal, paste this into the Workbench and use `/assist verify`.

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

## Noisy trajectories

**Heron r2** and **QCCD** use the Workbench's illustrative parameters. Select Noise in the editor before `/assist simulate` or `/assist verify`, or override it for a single review. Static Clifford programs with one-to-one final readout use native Stim up to 256 qubits. `/assist noisy stim` requires this route and offers Heron r2 if the editor is set to Ideal. The sampled `circuit.stim` includes gate and readout errors. The corresponding QIR stays ideal. Verify compares two seeded count maps. A noisy measurement can legitimately fall outside ideal support.

Other supported noisy circuits use seeded statevector trajectories. Verify compares counts, resets and conditional execution totals. The single-circuit sweep also uses statevector to preserve its before-readout observable.

| Preset | One-wire Pauli probability | Two-wire setting p | Measurement flip probability |
|---|---:|---:|---:|
| Heron r2 | 0.001 | 0.006 | 0.012 |
| QCCD | 0.0003 | 0.0015 | 0.003 |

After an executed multi-qubit gate, each participating wire independently draws a Pauli error with probability p/2. Each error is uniformly X, Y or Z. A measurement projects the quantum state, then its recorded classical bit may flip. All copies see the same recorded value. Later conditions use those recorded values. A reset projects and clears its wire without a readout error or any extra reset noise. Latency, idle decoherence, crosstalk and daily device calibration are outside this model.

## Logical error sweep

1. Use a circuit that decodes a known input into a measured output. Choose `/assist sweep` and a noise preset. Select the decoded bit and its ideal value. The measured recovery example above uses slot 0 and expected 0. The three-round repetition example uses `out[0]` (flat slot 5) and expected 0.
2. The sweep reruns the submitted circuit at seven logarithmically spaced two-wire settings p from 0.001 to 0.1. The ratio of each channel to p stays fixed for the selected model. Each point has its own deterministic seed. At 1,024 shots per point the total is 7,168 shots. A single quota check covers the entire sweep.
3. **Observed** reports the fraction of shots whose final recorded value in the selected slot differs from the specified bit. **Before final readout** compares the same shots immediately before that measurement's classical readout flip. Earlier noisy feed-forward still runs. Neither view adds a decoder. Include decoding gates in the circuit and avoid interpreting a random logical input or an uncorrected syndrome as a memory failure.
4. `sweep.csv` and `sweep.json` include failure totals, pointwise Wilson 95% intervals and the actual channel parameters. The reference line is pL = p. The reported comparison is above or below only if the entire observed interval clears the line. Both presets set readout error to 2p, which alone can dominate the final measurement. A single circuit and observable do not establish a code-family threshold. Compare multiple code distances, matched baselines and uncertainty before drawing conclusions.

## Compare code distances

Use `/assist distance`, `/assist multi-distance` or `/assist threshold d=3,5,7,9`. Choose Heron r2 or QCCD and the shots per point. The confirmation shows the charge against the workspace simulation quota. For example, 16 shots × 36 points uses 576 shots. The entire run must fit. The generated benchmark is independent of the editor. For your own decoder and a single measured bit use `/assist sweep`.

- **Experiment.** For each distance d, native Stim prepares d data qubits in the all-ones state. In each of d rounds it resets d − 1 ancillas, couples each to its two adjacent data qubits in two CX layers, then reads out the checks. The experiment ends with data readout in Z. This measures bit-flip memory failure over d rounds. It does not test protection of arbitrary phases.
- **Noise.** The two-wire setting p takes values 0.001, 0.003, 0.006, 0.01, 0.02, 0.03, 0.05, 0.075 and 0.1. Each CX operand has independent Pauli probability p/2. Readout flips with probability 2p. The preparation X uses p/6 on Heron or p/5 on QCCD rounded to the nearest millionth. Reset is ideal. The two presets differ only in their preparation channel in this experiment.
- **Decoding.** A space-time Viterbi decoder estimates the initial bit without seeing its prepared value. Each data-bit change, parity mismatch and final data mismatch costs one. Ties use final data majority. The score is the fraction of decoded zeros. This approximate decoder does not model correlations within a round. The table reports error rates or changes in percentage points against the preceding distance. Choose a curve to see its pointwise 95% Wilson intervals.
- **Crossings.** Each neighboring pair is tested for strict reversals in error-rate ordering. Equal rates alone never qualify. Linear interpolation in log p estimates the crossing within its bracket. Intervening exact ties use the geometric center of the tied range. The JSON flag `confirmed` means the two Wilson intervals are disjoint at both ends of the bracket. This descriptive screen has no multiple-comparison correction. More shots and additional distances are needed to investigate a candidate. A crossing does not establish an asymptotic threshold.
- **Replay.** Save `circuits.json` for all 36 programs and seeds, `distance.json` for rates, intervals and crossings, `distance.csv` for individual points, and the manifest and receipt for experiment identity.

## Adaptive QIR export

`/assist adaptive qir` requests the [Adaptive Profile](https://github.com/qir-alliance/qir-spec/blob/main/specification/profiles/Adaptive_Profile.md) explicitly. The Rust worker lowers the expanded circuit to fixed qubit handles, fresh measurement result handles, resets and forward branches. `manifest.json` records every measurement and maps final classical slots in descending order to their most recent handles. A copied syndrome can outlive reuse of the original slot. The archive contains LLVM text, bitcode, ordered gate IR and OpenQASM 3. Noise and sweep settings are simulator inputs and are excluded from this logical export.

LLVM validates the module before and after bitcode serialization. Nothing executes the bitcode. The exporter rejects timed schedules, explicit phase gate `p`, conditional measurements and reads before measurement. Backends must support the emitted quantum instructions. Ordinary `/assist compile` keeps its existing static QIR or Workbench IR behavior.

## Limits and provenance

- Input is capped at 64 KiB, 8,192 operations, 256 measured slots and 1–4,096 shots with an unsigned 32-bit seed. The IR and response are each limited to 4 MiB. Dynamic work grows with gates, shots and state width. A separate work budget rejects expensive runs before quota reservation. Reduce the shots or circuit size if the budget is exceeded.
- `[SIM]` identifies simulator samples. `[DRY-RUN]` means there were no shots. A verified run reserves one set of requested shots against the organization quota. Cancellation may leave the reservation consumed. No model or hardware credentials are passed to the compiler.
- The browser recomputes the expected route from the reviewed source and verifies each artifact, including decoded bitcode, before enabling downloads. `manifest.json` carries the output map. `receipt.json` contains RFC 8785 canonical data and SHA-256 digests. The original Stim route retains `qal.native.v1`. Ideal statevector and Workbench-only exports retain `qal.native.v2`. Noisy statevector runs, single-circuit sweeps and adaptive exports use `qal.native.v3`. Noisy Stim and generated distance sweeps use `qal.native.v4`. For sweeps, requestedShots is per point and shots is the total. Retain the exact source and receipt. Digests do not authenticate a signer, and replay can vary across sampler versions and platforms.

The [compiler guide](../tools/horus-compiler/README.md) covers rebuilding the pinned native executable.

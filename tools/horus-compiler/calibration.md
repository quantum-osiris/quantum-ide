# Calibration-aware placement and OpenPulse export

Run from the repository root with Node 24 and the compiler toolchain. Each output directory must be new.

```sh
node tools/horus-compiler/compile.mjs tools/horus-compiler/bell.dna /tmp/bell-replay --fixture --defcal
node --no-warnings --test tests/horus-calibration.test.mjs
```

`--fixture` replays the embedded `[FIXTURE]` at its recorded time. For a target snapshot, replace `--fixture` with `--calibration path/to/snapshot.json`. Supply only the calibrated subgraph relevant to the job. `placement.json` describes candidate timing alongside the logical program. `--defcal` also emits a separate `calibration.qasm`. These operations run offline and never submit a job.

## Example snapshot

This synthetic fixture exercises two disjoint CX links and a normalized eight-sample waveform. The old timestamp deliberately fails a current-clock check. Keep fixture and target inputs separate.

```json
{
  "schema": "horus.calibration.v1",
  "target": "synthetic-four",
  "measuredAt": "2026-01-01T00:00:00Z",
  "evidence": "[FIXTURE]",
  "qubits": [
    {"id":0,"t1Us":120,"t2Us":90,"singleQubitNs":8,"readoutNs":540},
    {"id":1,"t1Us":120,"t2Us":90,"singleQubitNs":8,"readoutNs":540},
    {"id":2,"t1Us":120,"t2Us":90,"singleQubitNs":8,"readoutNs":540},
    {"id":3,"t1Us":120,"t2Us":90,"singleQubitNs":8,"readoutNs":540}
  ],
  "links": [
    {"op":"cx","from":0,"to":1,"durationNs":240,"error":0.003},
    {"op":"cx","from":2,"to":3,"durationNs":280,"error":0.004}
  ],
  "crosstalk": [{"first":[0,1],"second":[2,3],"penalty":0.08}],
  "pulse": {
    "gate":"x","qubit":0,"port":"d0","frame":"drive0",
    "frequencyHz":5100000000,"phaseRad":0,"dtPs":1000,"granularity":4,
    "samples":[[0,0],[0.1,0.01],[0.4,0.02],[0.7,0],[0.7,0],[0.4,-0.02],[0.1,-0.01],[0,0]]
  }
}
```

Use `[ASSERTED]` for supplied target data. An operator must establish its provenance independently. `measuredAt` is UTC with whole seconds or three fractional digits. The default freshness limit is one hour. Repeated CLI invocations read the given file independently. For a running process, update one `CalibrationStore` per target and evidence tier whenever a complete snapshot arrives.

```ts
const store = new CalibrationStore()
store.update(initialSnapshot)
const before = store.place(compiledCircuit)
store.update(newerSnapshot)
const after = store.place(compiledCircuit)
```

The store rejects future, stale, mismatched or non-increasing updates. A rejected update keeps the prior snapshot. Each call to `place` or `defcal` rechecks freshness. Optional `{nowMs, maxAgeMs}` permits deterministic replay and explicit age limits.

## Timing and score

The planner considers all injective assignments of up to six logical wires to at most eight physical qubits, a maximum of 20,160 assignments. Gate count is limited to 96. `mapping[i]` is the physical ID for logical wire `i`. Two-qubit operations require explicit directed `cx`, `cz`, `rzz` or `swap` links. Lower multi-control gates before placement. Conditional gates, reset, reuse after measurement and existing scheduled barriers or delays are rejected.

Each candidate runs as soon as its inputs are ready, preserving operation order on each wire. When disjoint couplers overlap with a listed penalty, the planner also evaluates serializing those couplers in program order. The lower score wins. The search covers these two timing policies only. Unlisted crosstalk pairs carry no modeled penalty.

| Score component | Calculation |
| --- | --- |
| Coherence | Sum `−ln((3 + 2 exp(−t/T2) + exp(−t/T1))/6)` over mapped wires. Each lifetime starts at zero and ends at readout start or the schedule finish. Times are converted to microseconds. The independent amplitude and phase damping model requires positive `T2 ≤ 2 T1`. |
| Two-qubit error | Sum `−ln(1 − error)` once per native two-qubit operation. Use excess error beyond the modeled damping to avoid double counting. |
| Crosstalk | For each pair of overlapping pulses on the specified physical links, multiply `−ln(1 − penalty)` by overlap divided by the shorter duration. Link orientation is ignored for interference. |

All probabilities are in `[0,1)`. The sum is a ranking heuristic. It does not predict measured circuit fidelity. The example sends simultaneous CX operations to a 520 ns serialized schedule at penalty 0.08 and a 280 ns parallel schedule at penalty 0.000001. Separate one-qubit errors, routing SWAP insertion, readout errors, correlated noise beyond the listed pairs and device-specific controller limits are outside this model.

## Pulse binding

`pulse` is required only for `emitDefcal`. The target supplies an `x` or `sx` envelope, physical qubit, port identifier, frame name, frequency in Hz and phase in radians. Each sample is `[I,Q]` with magnitude at most one. The nonzero waveform must have 1–4,096 samples, a count divisible by `granularity`, and duration `samples.length × dtPs = singleQubitNs × 1,000`. The target's port defines the actual sample period. The exporter preserves supplied samples without interpolation.

The emitted OpenQASM 3.1 file uses `defcalgrammar "openpulse"`, declares the port and frame in a `cal` block, and defines a calibrated gate on the specified physical wire. The definition contains no gate invocation. A target operator must confirm port binding, sample grid, amplitude limits and actual gate calibration before any separate hardware workflow.

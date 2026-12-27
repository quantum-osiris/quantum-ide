# HORUS static QIR compiler

Run from `tools/horus-compiler` with Node 24, Rust stable and Python 3.12. The optional native sampler also needs CMake, Make and a C++20 compiler.

```sh
python3 -m venv /tmp/horus-qir-env
. /tmp/horus-qir-env/bin/activate
python3 -m pip install pyqir==0.12.9 stim==1.16.0 numpy==2.5.5
cargo fetch --locked
cargo test --locked --offline
node compile.mjs bell.dna /tmp/horus-bell
```

Use a **new output directory** for each compilation. The Node wrapper runs the Workbench's `compileSource`, checks the source and canonical OpenQASM digests, then pipes a JSON `CompileResult` to Rust. The direct CLI accepts that object on stdin via `cargo run --locked -- NEW_DIRECTORY`. Direct callers are responsible for binding the supplied digests to the original source. No backend credentials are needed.

## Lowering and outputs

* [src/lib.rs](src/lib.rs) validates wire bounds, arity, numeric parameters, terminal measurement order and unique result destinations. It emits both targets in one traversal. For Bell, `helix`, `bond` and `cleave` become H, CNOT and Z measurement.
* [src/base.ll.in](src/base.ll.in) implements the four-block [QIR 2 Base Profile](https://github.com/qir-alliance/qir-spec/blob/main/specification/profiles/Base_Profile.md) layout. Each result has a static ID and a tuple label `r0`, `r1`, … in measurement order. `manifest.json` maps these IDs to qubits and classical slots. No measurements are inserted.
* [src/verify.py](src/verify.py) uses PyQIR to assemble `circuit.ll` into `circuit.bc`, reparse the bytes, and check LLVM validity, entry-point counts and static resource flags. It never executes the bitcode. The Node wrapper also writes `circuit.qasm` and a SHA-256 receipt for the artifact set. These are compilation results, labeled `[DRY-RUN]`. A target must support the emitted QIS instructions before execution.

## Stim verification

The default CLI validates `circuit.stim` with the official Python Stim parser. Use the native Rust sampler with the following commands.

```sh
cargo test --locked --offline --features stim-rs
node compile.mjs bell.dna /tmp/horus-bell-native --stim-rs
```

The first native build compiles the bundled Stim C++ sources. `sample_stim` passes the generated text to `stim_rs::Circuit::from_text`, builds a seeded `Sampler` and samples 128 shots. These are `[SIM]` checks of the Clifford circuit. The Rust tests check Bell and 18-qubit GHZ correlations. A separate integration test compiles actual DNA-Lang, inspects LLVM bitcode operands, checks 512 Python Stim samples per circuit and verifies the all-X stabilizer. Fixed seeds do not guarantee identical streams between Stim versions or CPU architectures.

## Limits

Both outputs support H, X, Y, Z, S, S†, SX, CX, CZ, SWAP and final Z measurements. SX lowers to H–S–H. QIR also supports T, T†, finite numeric RX/RY/RZ, RZZ (CNOT–RZ–CNOT) and CCX. For those gates the manifest reports a Stim skip and the compiler omits the entire Stim file, including for rotations that happen to be Clifford angles. Scheduled or adaptive kernels, resets, repeated measurements, result copies, P and unknown gates fail validation. Limits are 256 qubits, 8,192 operations and 4 MiB of serialized compiler input.

## Replaying a calibrated example

Run `node compile.mjs bell.dna /tmp/horus-cal-example --fixture --defcal` for a [synthetic placement and OpenPulse export](calibration.md). The static QIR and Stim outputs describe the logical circuit. The separate placement file ranks physical schedules using the calibration snapshot. The example X pulse is a target definition, not a claim that the Bell circuit uses it.

For the larger correlation test, run `node compile.mjs ghz18.dna /tmp/horus-ghz --stim-rs` without a placement flag. The placement search deliberately supports smaller circuits than the simulators. The offline compiler requires the tools above and is independent of hosted terminal provisioning.

# HORUS QIR compiler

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

## Static CLI and Base Profile limits

Both outputs support H, X, Y, Z, S, S†, SX, CX, CZ, SWAP and final Z measurements. SX lowers to H–S–H. QIR also supports T, T†, finite numeric RX/RY/RZ, RZZ (CNOT–RZ–CNOT) and CCX. For those gates the manifest reports a Stim skip and the compiler omits the entire Stim file, including for rotations that happen to be Clifford angles. Scheduled or adaptive kernels, resets, repeated measurements, result copies, P and unknown gates fail validation. Limits are 256 qubits, 8,192 operations and 4 MiB of serialized compiler input.

## Replaying a calibrated example

Run `node compile.mjs bell.dna /tmp/horus-cal-example --fixture --defcal` for a [synthetic placement and OpenPulse export](calibration.md). The static QIR and Stim outputs describe the logical circuit. The separate placement file ranks physical schedules using the calibration snapshot. The example X pulse is a target definition, not a claim that the Bell circuit uses it.

For the larger correlation test, run `node compile.mjs ghz18.dna /tmp/horus-ghz --stim-rs` without a placement flag. The placement search deliberately supports smaller circuits than the simulators. The offline compiler requires the tools above and is independent of hosted terminal provisioning.

## Hosted worker

`horus-native` runs one Workbench compiler request per process on Linux x86-64. It uses the same Rust lowering as the offline CLI. It assembles QIR with LLVM 19 in memory, runs LLVM verification and checks the selected QIR profile, entry point, block count, version flags and static resource counts. It repeats those checks on the serialized bitcode. It never JITs or executes the bitcode. Where supported, the worker parses the paired Stim program with `stim-rs` and checks its measurement count before sampling. Compilation and sampling do not require Python at runtime.

For development, install the native build prerequisites above and Debian's `llvm-19-dev`, `zlib1g-dev` and `libzstd-dev`. Set `LLVM_CONFIG` if `llvm-config-19` is outside your PATH. Use a build host compatible with the target glibc. The following commands run from this directory. The full tests still require the offline CLI's Python environment.

```sh
export STIM_RS_SIMD_WIDTH=128
cargo test --locked --features stim-rs,native-llvm
cargo build --locked --release --features stim-rs,native-llvm --bin horus-native
node --input-type=module -e '
  import { readFileSync } from "node:fs"
  import { compileSource } from "../../lib/quantum/engine.ts"
  const ir = compileSource(readFileSync("bell.dna", "utf8"))
  process.stdout.write(JSON.stringify({ir, shots: 512, seed: 42}))
' | target/release/horus-native
```

The worker takes a JSON object with the Workbench `ir`, `shots` from 0 to 4096 and an unsigned 32-bit `seed`. The envelope must fit in 4 MiB. Direct callers must derive the IR and digests from the current source. Check for process failures and a JSON `error` before using the result. Success includes `manifest`, `llvmIr`, `bitcodeHex`, `stim` and `counts`. A null count map means no shots ran. This happens for zero shots, missing measurements or a gate outside the exact Stim subset. Bitstrings list measured classical slots only, highest slot first. A valid LLVM module does not establish circuit equivalence, hardware execution or device support.

### Native Stim experiments

Send `noise` set to `heron` or `qccd` with a measured static Clifford IR and 1–4096 shots to generate and sample noisy Stim. The optional `replay: true` repeats the seeded sampling and rejects differing counts. The worker emits `replayed` alongside its outputs. The logical LLVM module excludes simulation noise.

A separate request such as `{"distance":"heron","shots":16,"seed":42}` selects the [fixed repetition memory family](src/bin/horus-native/distance.rs) without IR. The worker accepts only these three keys, the two named models, 1–4096 shots per point and a u32 seed. It returns 36 ordered points, each with distance, physical setting, derived seed, generated Stim program and decoded failure count. The server checks the exact programs and derives rates, intervals, comparisons and crossing brackets with the shared browser contract. See [the experiment definition](../../docs/horus-native.md#compare-code-distances).

### Adaptive refinement batches

The [adaptive threshold sweep](../../docs/horus-native.md#adaptive-threshold-sweep) uses one fixed pilot request and three sequential confirmation requests. Each confirmation contains `refinement` (`heron` or `qccd`), `shots` (1–16,384) and exactly 12 `settings`. Each setting carries `distance`, `pMicro` (even millionths from 1,000 through 100,000) and a distinct u32 `seed`. The worker accepts six ascending settings, each with the same adjacent pair of distances in ascending order. These requests are internal. The public endpoint accepts a preset, a supported shot count, a seed, an empty source and mode `refine`. It derives the grids and all seeds itself.

The client rebuilds the selection, sample programs, statistical decisions and digests. The example observations in `lib/horus/native-example-counts.ts` come from full-sized native runs with seed 42. `pnpm test tests/assist-refinement.test.mjs` checks both against new native results. Recheck those fixtures and receipts whenever the sampler or statistical contract changes.

### Adaptive QIR export

The hosted worker also accepts `{ir, shots: 0, seed, adaptive: true}`. The Rust [adaptive pass](src/adaptive.rs) targets the [QIR 2 Adaptive Profile](https://github.com/qir-alliance/qir-spec/blob/main/specification/profiles/Adaptive_Profile.md). It emits LLVM text and bitcode for the logical circuit. This is a `[DRY-RUN]` export with no native samples. Workbench noise settings do not alter the QIR. Omit `adaptive` for the original static lowering.

* Every measurement has its own static Result handle. A classical bit copy aliases the measured result until the slot is overwritten. A reset leaves recorded measurements intact.
* Each condition checks the current results using `__quantum__rt__read_result` and forward `br i1` instructions. All predicates must pass. Loops must already be unrolled by the frontend. Backends need the QIS operations emitted for the particular circuit, including separate Z measurement and reset where used.
* In `manifest.json`, `results` lists each measurement with its zero-based step, qubit and destination slots. `outputs` maps the final measured slots to their most recent handles in descending slot order. The output tuple can be wider or narrower than `required_num_results`. Each output has a label such as `c15` for slot 15.
* `branches` counts guarded gates. A conjunction generates one branch instruction per check. Adaptive export rejects measurements inside conditions, reads before measurement, timing schedules and explicit phase `p`. It enforces the static input bounds plus 256 measured slots, slot indices 0–65,535, 8,192 total predicate checks and 2 MiB of LLVM text. The service also bounds the complete response.

### Workbench packaging

See [Workbench usage](../../docs/horus-native.md). Next.js traces only the unpacked Linux worker into the compiler function. The repository includes a compressed x86-64 build so deployments, offline tests and cold starts require no external binary downloads. Dependency notices are in `linux-x64/NOTICES.txt.gz`. The build checks a pinned executable SHA-256 and a digest of the Rust sources, template, build script, manifest and lockfile before atomic installation. These hashes detect a stale or changed build. Review the source and executable together.

To update the package, run in Debian 12 x86-64 with Rust 1.101.0, GCC 12, CMake, Make, LLVM 19.1.7 development libraries, libzstd-dev and zlib1g-dev. Use the root of this repository. Build with SSE2 as the baseline and confirm the highest required glibc version is at most 2.34 for Amazon Linux 2023. Newer build hosts may produce incompatible symbols. The output digest can vary across toolchains.

```sh
export STIM_RS_SIMD_WIDTH=128 CARGO_PROFILE_RELEASE_STRIP=symbols CARGO_PROFILE_RELEASE_OPT_LEVEL=2
export CARGO_TARGET_DIR="$PWD/build/native-target"
cargo fetch --locked --manifest-path tools/horus-compiler/Cargo.toml
cargo build --locked --offline --release --manifest-path tools/horus-compiler/Cargo.toml --features stim-rs,native-llvm --bin horus-native
objdump -T "$CARGO_TARGET_DIR/release/horus-native" | grep GLIBC_
node scripts/prepare-horus-native.mjs --package "$CARGO_TARGET_DIR/release/horus-native"
pnpm test tests/native-*.test.mjs
```

Refresh the notices if any dependency changes. The worker is for glibc Linux x86-64. Other local platforms can still run frontend tests. Production builds targeting unsupported platforms stop during packaging.

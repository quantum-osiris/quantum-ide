# Workbench native compiler

Open a circuit and choose **QIR + Stim** beside Source, or type one of these commands in Workbench HORUS or Terminal → HORUS Copilot.

| Command | Result |
|---|---|
| `/assist compile` | Lower to QIR 2.0 Base Profile, verify the LLVM module and reparse its bitcode, without taking shots. |
| `/assist simulate` | Compile and sample eligible circuits with native Stim. |
| `/assist verify` | Compile and sample, then check every distinct observation against the Workbench stabilizer tableau. |

The review shows the exact Workbench buffer, including unsaved edits. The active shell file, chat thread and model picker have no effect. Select the action in the review to confirm. Cancel sends nothing. Changing buffers, scope or run settings invalidates the review. The session must have write access to its Neon workspace. A connected Linux shell and a model key are both optional. No provider, shell execution, generated patch, hardware job or model request is involved.

Start with **Bell State 2Q** and `/assist verify`. For an ideal entangled pair only 00 and 11 should appear. Frequencies vary. The tableau tests whether outcomes are possible, without testing frequency agreement, certifying entanglement from Z samples, or proving that arbitrary transformations preserve a unitary.

## Outputs and limits

- The server parses the supplied DNA-Lang or OpenQASM in the same frontend as the Workbench, with the 256-wire simulator ceiling. It passes only the computed IR to a fixed native executable. Compilations are limited to 64 KiB of source, 8,192 operations and 4 MiB of request IR. Responses are limited to 4 MiB.
- Rust lowers the validated IR to LLVM text and a sibling Stim circuit. LLVM 19 verifies the module, entry point and resources before and after bitcode serialization. No JIT runs. Native Stim requires a supported Clifford circuit and explicit terminal measurements. It uses ideal noise-free sampling with 1–4,096 shots and an unsigned 32-bit seed. Sampler versions and machine architectures can change the random stream.
- [DRY-RUN] applies when no sampling occurred. Non-Clifford gates such as T, rotations and CCX can produce valid QIR with an explicit Stim skip. For those circuits the existing Workbench statevector engine is available within its size limit. Reset, mid-circuit measurement, conditional or scheduled programs require a different profile and are rejected. [SIM] identifies actual Stim output. No implicit measurements, hardware fallback or approximations are added.
- The artifact panel includes `circuit.qasm`, `circuit.ll`, `circuit.bc`, `manifest.json`, `receipt.json` and when available `circuit.stim` and `counts.json`. The manifest maps QIR result indices to qubits and classical slots. Read measurement strings left to right in descending order of the measured classical slots, skipping unmeasured slots.
- The browser checks the SHA-256 of the exact submitted source and each artifact, including decoded bitcode. It reconstructs the RFC 8785 receipt and checks the request, counters and slot order before enabling downloads. Digests detect changes against a trusted receipt. They do not authenticate its issuer. Retain the unmodified input and receipt for replay.
- The same-origin POST route `/api/horus/compiler` accepts only source, mode, shots and seed. It validates workspace membership, reserves eligible simulator shots against the existing organization usage ledger, enforces local concurrency and process timeouts, and uses a restricted child environment. It has no third-party inference, device or billing credentials. Aborting an in-flight request may still consume reserved workspace quota. Results are returned with private no-store headers and do not automatically change a project.

Build instructions and gate support are in [the compiler guide](../tools/horus-compiler/README.md).

# Phase 2 Benchmark Results (`2Q`, `5Q`, `8Q`, `10Q`, `12Q`)

- **Harness:** `scripts/phase2-benchmarks.mjs`
- **Command:** `node scripts/phase2-benchmarks.mjs`
- **Runtime:** Node `v22.23.5` on Linux (`x86_64`), TypeScript Statevector & Trajectory Engine (`dna-lang-ts-statevector/1.0`, PRNG `mulberry32-v1`, `seed = 42`)
- **Execution Mode:** `Web Worker (TypeScript)` in browser / dedicated worker thread (with UI-thread fallback)

---

## 1. End-to-End Simulation, Receipt & Decision Matrix Benchmark Table

| Qubits ($n$) | State Dim ($2^n$) | Statevector Footprint | Ideal `1,024` Shots (`p50` / `p95`) | Ideal Throughput (shots/sec) | Noisy Trajectory (`p50` / `p95`) | RFC 8785 Receipt Build + Verify (`p50` / `p95`) | Offline Decision Matrix (`p50` / `p95`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **2Q** | `4` | `0.06 KiB` | `0.365 ms` / `5.317 ms` | `2,805,479 /s` | `0.854 ms` / `1.308 ms` (`512` shots) | `0.158 ms` / `1.938 ms` | `1.387 ms` / `6.333 ms` |
| **5Q** | `32` | `0.50 KiB` | `0.202 ms` / `0.529 ms` | `5,069,307 /s` | `0.627 ms` / `2.485 ms` (`512` shots) | `0.116 ms` / `0.199 ms` | `2.283 ms` / `4.426 ms` |
| **8Q** | `256` | `4.00 KiB` | `0.293 ms` / `0.426 ms` | `3,494,881 /s` | `3.507 ms` / `3.675 ms` (`512` shots) | `0.106 ms` / `0.201 ms` | `14.550 ms` / `15.462 ms` |
| **10Q** | `1,024` | `16.00 KiB` | `0.199 ms` / `0.294 ms` | `5,145,729 /s` | `8.333 ms` / `8.657 ms` (`256` shots) | `0.129 ms` / `0.238 ms` | `64.160 ms` / `65.126 ms` |
| **12Q** | `4,096` | `64.00 KiB` | `0.361 ms` / `0.459 ms` | `2,836,565 /s` | `38.146 ms` / `39.136 ms` (`256` shots) | `0.161 ms` / `0.345 ms` | `303.201 ms` / `309.666 ms` |

---

## 2. Deterministic Receipt Digests per Qubit Count (`seed = 42`, `timestamp = 2026-11-30T00:00:00.000Z`)

| Qubits ($n$) | Circuit Family | `receipt_sha256` (`osiris.evidence-receipt.v2`) |
| --- | --- | --- |
| **2Q** | `bench-ghz-2q` | `0636c2862c2c552c560845ff09642d7c36ff1cab034a13f729878251869ae048` |
| **5Q** | `bench-ghz-5q` | `4b55315198dc49ea3ca260e59887d6e5dd05a9c32b32440bb30e5ff8fd214f11` |
| **8Q** | `bench-ghz-8q` | `4f95df9131b04848acfb30175a036e712c1d48fee03ffd662e8f4e210e194cf6` |
| **10Q** | `bench-ghz-10q` | `da33ea50fcbcab0801b74ba02792d13a482bd37bdae511ed077f4778b5069cc9` |
| **12Q** | `bench-ghz-12q` | `1f18f1e0733f61c95768f3c4fdfeb619531240a0a28cfafce869a3f432acc37e` |

---

## 3. Architectural Conclusion on Browser Simulation Substrate

- Even at the 12-qubit browser cap ($2^{12} = 4,096$ complex amplitudes = `64 KiB` for `Float64Array` real + imaginary buffers), ideal statevector evolution + 1,024-shot sampling completes in **`0.361 ms` (`p50`)**, noisy 256-shot Monte Carlo trajectories complete in **`38.15 ms` (`p50`)**, and full 3-column offline Decision Matrix evaluation (including both Heron r2 and QCCD noisy trajectory sweeps) completes in **`303.2 ms` (`p50`)** inside the dedicated `Web Worker (TypeScript)` without blocking the main UI thread.
- Consequently, retaining the **TypeScript Web Worker** (`Web Worker (TypeScript)`) for $n \le 12$ and routing $n > 12$ to `osiris-cli` execution capsules satisfies all interactive latency targets without introducing a `.wasm` build artifact in Phase 2.

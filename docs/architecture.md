# Quantum Agent Lab — Phase 2 System Architecture & Trust Boundaries

## 1. Execution & Control Planes

Quantum Agent Lab (`quantumagentlab.com`) separates interactive browser authoring from cryptographic verification, ledger accounting, and external CLI execution across five explicit planes:

```mermaid
flowchart TD
  subgraph P1["1. Browser Workbench Plane (Untrusted Client)"]
    ED["DNA-Lang & OpenQASM 3.0 Editor"]
    DIFF["Side-by-Side AST / Line-Map Diff View"]
    DM["Offline Decision Matrix (Statevector / Heron r2 / QCCD)"]
    COP["Governed Local Copilot Tool Loop"]
    RTAB["Evidence Receipt Tab (RFC 8785 JCS)"]
    CMOD["Run in osiris-cli Capsule Modal"]
  end

  subgraph P2["2. Browser Simulation Plane (Isolated Thread)"]
    WW["Dedicated Web Worker (TypeScript Engine <= 12Q)"]
    UIFB["UI-Thread Fallback (TypeScript Engine <= 12Q)"]
  end

  subgraph P3["3. Verification & Evidence Plane (Dual-Language TS + Python)"]
    JCS["RFC 8785 (JCS) Canonicalizer + Strict I-JSON Parser"]
    RCPT["EvidenceReceipt v2 + Legacy v1 Verifier"]
    PYVER["worker/osiris_receipt_verifier.py"]
  end

  subgraph P4["4. Append-Only Evidence Ledger Plane"]
    SLED["Browser Session EvidenceLedger (Hash-Chained JCS)"]
    RLED["Server Run Ledger & /api/pqa/verify Chain Lookup"]
  end

  subgraph P5["5. Local OSIRIS CLI & Reference Bridge Plane"]
    CAP["worker/osiris_capsule_handler.py (CLI Capsule Runner)"]
    LOOP["Hardened Loopback Bridge (127.0.0.1:8788)"]
  end

  ED --> WW
  WW -.->|Fallback on Worker unavailable| UIFB
  WW --> RCPT
  RCPT --> RTAB
  RTAB --> SLED
  RTAB -->|Download .bundle.json| PYVER
  COP -->|parse_ast / optimize_circuit / verify_equivalence| ED
  ED -->|">12Q / Deep QEC / hardware=true"| CMOD
  CMOD -->|Offline Capsule JSON| CAP
  CMOD -.->|Explicit Pairing Token + Host/Origin Gate| LOOP
  CAP --> PYVER
```

---

## 2. Plane Responsibilities & Trust Boundaries

| Plane | Implementation Modules | Trust Level | Capabilities & Constraints |
| --- | --- | --- | --- |
| **1. Browser Workbench Plane** | `components/workbench/osiris-ide-workbench.tsx`, `dna-qasm-diff-view.tsx`, `decision-matrix.tsx`, `evidence-receipt-tab.tsx`, `run-in-cli-modal.tsx` | **Untrusted Client** | Zero embedded signing keys or vendor secrets. Evaluates compilation, pass search, and Decision Matrix offline. Marks displayed results **STALE** immediately when editor code or parameters change. |
| **2. Browser Simulation Plane** | `lib/quantum/engine.ts`, `lib/quantum/sim.worker.ts`, `lib/quantum/sim-client.ts` | **Sandboxed Browser Compute** | Runs exact $2^n$ complex statevector evolution + Mulberry32 (`mulberry32-v1`) shot sampling or Monte Carlo quantum trajectories inside a dedicated `Web Worker (TypeScript)` for $n \le 12$ qubits (`MAX_QUBITS = 12`). Supports deterministic cancellation (`cancelSimulationJobs`) and automatic worker respawn. |
| **3. Verification & Evidence Plane** | `lib/osiris/jcs.ts`, `lib/quantum/evidence-receipt.ts`, `worker/osiris_receipt_verifier.py` | **Cryptographic Verifier** | Strictly parses JSON (rejecting duplicate keys at any depth, unpaired UTF-16 surrogates, and non-finite numbers), canonicalizes preimages under RFC 8785 (UTF-16 code unit key ordering + ECMAScript IEEE-754 number formatting), and evaluates 6 independent verification dimensions. |
| **4. Evidence Ledger Plane** | `lib/osiris/evidence-ledger.ts`, `lib/osiris/run-ledger.ts`, `lib/osiris/pqa-verify.ts` | **Append-Only Audit Log** | Records `EXECUTION_INTENT` before execution, `AUTH_DISPOSITION`, `EXECUTION_START`, terminal `RESULT_*`, and `RECEIPT_INCLUDED`. Enforces idempotency (`RESERVED` / `REPLAY` / `CONFLICT`) and hash-chain + checkpoint truncation verification. |
| **5. Local CLI & Loopback Bridge Plane** | `lib/osiris/capsule.ts`, `worker/osiris_capsule_handler.py` | **Authenticated Local Executor** | Verifies content-addressed `osiris.execution-capsule.v1` bundles. Browser capsules default to `UNSIGNED` (`local:sim-only`). Privileged or `hardware=true` capsules require a valid `Ed25519` signature from an explicitly trusted public key. Loopback bridge (`127.0.0.1:8788`) enforces `Host`, `Origin`, and pairing-code Bearer authentication. |

---

## 3. Data & Verification Lifecycle

1. **Authoring & Lowering:** The user edits `.dna` or OpenQASM 3.0 in the workbench. `compileSource` validates up to `MAX_COMPILE_QUBITS = 64` and lowers DNA-Lang organisms to canonical OpenQASM 3.0 with exact source-to-QASM line mappings.
2. **Tier Routing:**
   - Circuits with $n \le 12$ qubits (`hardware=false`) execute locally in the browser `Web Worker (TypeScript)`.
   - Circuits with $n > 12$ qubits, deeper QEC decoding, or `hardware=true` open the **Run in osiris-cli** capsule modal (`osiris.execution-capsule.v1`).
3. **Receipt Minting:** Every completed simulation produces an `EvidenceReceiptBundleV2` (`osiris.evidence-bundle.v2`) containing the RFC 8785 (JCS) `EvidenceReceiptV2` (`osiris.evidence-receipt.v2`) and backward-compatible v1 digests.
4. **Independent Offline Verification:** The exported `.bundle.json` file is verified offline by `python3 worker/osiris_receipt_verifier.py <bundle.json>` without any network or server dependency.

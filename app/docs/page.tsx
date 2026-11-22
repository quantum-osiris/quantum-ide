import type { Metadata } from "next"
import Link from "next/link"
import { ArrowRight, BookOpen, Code2, ShieldCheck, Terminal } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

export const metadata: Metadata = {
  title: "Documentation",
  description:
    "DNA-Lang v0.4 and OpenQASM 3.0 syntax reference, deterministic simulation model, three-tier governance, and osiris-cli usage.",
}

const DNALANG_BELL_SNIPPET = `// DNA-Lang v0.4 — Bell pair (accepted by the live editor compiler)
organism Bell {
  meta { author: "Quantum Agent Lab", purpose: "Bell pair smoke test" }

  gene bell_pair() on a, b {
    helix a;          // Hadamard (H)
    bond a, b;        // CNOT (CX)
    cleave a -> ca;   // Measure qubit a into classical bit ca
    cleave b -> cb;   // Measure qubit b into classical bit cb
  }

  genome {
    bell_pair() @ [0, 1];
  }
}`

const OPENQASM_QEC_SNIPPET = `// OpenQASM 3.0 — 5-qubit bit-flip repetition syndrome check (all-to-all)
OPENQASM 3.0;
include "stdgates.inc";
qubit[5] q;
bit[5] c;

h q[0];
cx q[0], q[1];
cx q[0], q[2];
x q[1];          // Inject bit-flip on data qubit q[1]
cx q[0], q[3];   // Parity check q[0] ^ q[1] -> ancilla q[3]
cx q[1], q[3];
cx q[1], q[4];   // Parity check q[1] ^ q[2] -> ancilla q[4]
cx q[2], q[4];
measure q -> c;  // Bitstrings printed in little-endian order q[n-1]...q[0]`

export default function DocsPage() {
  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100 py-10 px-4 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-8">
        <header className="space-y-3 border-b border-border pb-6">
          <Badge variant="outline" className="border-cyan-500/40 text-cyan-300 font-mono text-xs">
            <BookOpen className="h-3.5 w-3.5 mr-1.5" />
            Documentation · DNA-Lang v0.4 &amp; OpenQASM 3.0
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">Quantum Agent Lab Documentation</h1>
          <p className="text-sm text-slate-300 leading-relaxed max-w-2xl">
            Reference for the supported DNA-Lang v0.4 syntax, OpenQASM 3.0 lowering, local browser simulation,
            three-tier execution governance, and the <code className="font-mono text-cyan-300">osiris-cli</code>{" "}
            command line.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Link href="/">
              <Button size="sm" className="gap-1.5 bg-cyan-500 text-slate-950 hover:bg-cyan-400">
                <Code2 className="h-3.5 w-3.5" />
                Open Workbench
              </Button>
            </Link>
            <Link href="/ide-platform/editor">
              <Button size="sm" variant="outline" className="gap-1.5 bg-transparent">
                Open Genome Editor
              </Button>
            </Link>
            <Link href="/verify">
              <Button size="sm" variant="outline" className="gap-1.5 bg-transparent">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                Published Evidence Ledger
              </Button>
            </Link>
          </div>
        </header>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold">1. Supported DNA-Lang v0.4 Syntax</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            The current compiler accepts lowercase block declarations (<code className="font-mono">organism</code>,{" "}
            <code className="font-mono">meta</code>, <code className="font-mono">gene</code>,{" "}
            <code className="font-mono">genome</code>) with C-style comments (<code className="font-mono">{"//"}</code>{" "}
            and <code className="font-mono">{"/* */"}</code>). Gate aliases map directly to standard unitary
            operations: <code className="font-mono">helix</code> (H), <code className="font-mono">bond</code> (CX),{" "}
            <code className="font-mono">twist(θ)</code> (RZ), <code className="font-mono">fold(θ)</code> (RY),{" "}
            <code className="font-mono">splice(θ)</code> (RX), and <code className="font-mono">cleave</code> (measure),
            alongside standard OpenQASM gate names (<code className="font-mono">h x y z s t sx rx ry rz cx cz swap</code>).
          </p>
          <pre className="rounded-lg border border-border bg-zinc-950 p-4 font-mono text-xs text-zinc-200 overflow-x-auto leading-relaxed">
            {DNALANG_BELL_SNIPPET}
          </pre>
          <p className="text-xs text-slate-400">
            Note: Legacy uppercase blocks (<code className="font-mono">ORGANISM</code>,{" "}
            <code className="font-mono">CHROMOSOME</code>, <code className="font-mono">EVOLUTION</code>,{" "}
            <code className="font-mono">PHENOTYPE</code>) and Python statements are rejected by the compiler and are
            not part of DNA-Lang v0.4.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold">2. OpenQASM 3.0 &amp; Bitstring Ordering</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            The workbench and <code className="font-mono">osiris-cli</code> also accept OpenQASM 3.0 directly, and
            lower circuits to OpenQASM 2.0 (preserving mid-circuit <code className="font-mono">measure</code>,{" "}
            <code className="font-mono">reset</code>, and classical <code className="font-mono">if (...)</code>{" "}
            statements) for QCCD trapped-ion syntax checkers and emulators. All simulator histograms print bitstrings
            in little-endian order <code className="font-mono">q[n-1]…q[0]</code>.
          </p>
          <pre className="rounded-lg border border-border bg-zinc-950 p-4 font-mono text-xs text-zinc-200 overflow-x-auto leading-relaxed">
            {OPENQASM_QEC_SNIPPET}
          </pre>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold">3. Three-Tier Execution Governance</h2>
          <div className="grid sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-lg border border-cyan-500/30 bg-[#0b1320] p-4 space-y-1.5">
              <div className="font-mono font-semibold text-cyan-300">Tier 1 · Free Pre-Flight</div>
              <p className="text-slate-300">
                Local statevector / noise simulation and zero-HQC syntax checks. Always labeled{" "}
                <code className="font-mono">SIMULATED</code> (<code className="font-mono">hardware=false</code>).
              </p>
            </div>
            <div className="rounded-lg border border-amber-500/30 bg-[#15120a] p-4 space-y-1.5">
              <div className="font-mono font-semibold text-amber-300">Tier 2 · Cloud Emulation</div>
              <p className="text-slate-300">
                Org-authenticated cloud noise emulators gated by mandatory syntax pre-flight and per-job shot/HQC caps.
                Still <code className="font-mono">SIMULATED</code> (<code className="font-mono">hardware=false</code>).
              </p>
            </div>
            <div className="rounded-lg border border-emerald-500/30 bg-[#0a1612] p-4 space-y-1.5">
              <div className="font-mono font-semibold text-emerald-300">Tier 3 · Live QPU Hardware</div>
              <p className="text-slate-300">
                Requires owner/admin/operator role, mandatory pre-flight, budget caps, and a single-use HMAC-SHA256
                approval token bound to the circuit SHA-256.
              </p>
            </div>
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <Terminal className="h-5 w-5 text-cyan-400" />
            4. Local CLI Usage (<code className="font-mono text-base">osiris-cli</code>)
          </h2>
          <pre className="rounded-lg border border-border bg-zinc-950 p-4 font-mono text-xs text-zinc-200 overflow-x-auto leading-relaxed">
{`# Compile & syntax-check locally (Tier 1, 0 HQC)
osiris verify examples/quantinuum/bitflip_qec.qasm --target H2-1SC --dry-run

# Cross-architecture static projection (QCCD vs Heavy-Hex)
osiris bench examples/quantinuum/bitflip_qec.qasm --compare quantinuum_h2_1,quantinuum_helios,ibm_fez

# Offline SHA-256 verification of a saved receipt
osiris ledger verify receipt.json`}
          </pre>
          <div className="flex flex-wrap gap-3 pt-2 text-xs">
            <Link href="/verify" className="text-cyan-400 hover:underline inline-flex items-center gap-1">
              Verify a receipt &amp; inspect claims register <ArrowRight className="h-3 w-3" />
            </Link>
            <Link href="/privacy" className="text-slate-400 hover:text-slate-200 hover:underline">
              Privacy &amp; Credential Policy
            </Link>
            <Link href="/terms" className="text-slate-400 hover:text-slate-200 hover:underline">
              Terms of Service
            </Link>
          </div>
        </section>
      </div>
    </div>
  )
}

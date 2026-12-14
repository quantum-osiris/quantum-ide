import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Multi-QPU Benchmarks & Backend Comparison",
  description:
    "Public deterministic Multi-QPU Decision Matrix comparing Statevector, IBM Heron r2 heavy-hex, and QCCD all-to-all architectures with static HQC and shot cost calculators.",
}

export default function BenchmarksLayout({ children }: { children: React.ReactNode }) {
  return children
}

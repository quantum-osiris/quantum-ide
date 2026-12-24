import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Multi-QPU Benchmarks & Backend Comparison",
  description:
    "Compare statevector, IBM Heron r2 and QCCD models locally with illustrative routing and cost estimates.",
}

export default function BenchmarksLayout({ children }: { children: React.ReactNode }) {
  return children
}

import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "QCCD Governance & Pre-Flight Console (for Quantinuum Nexus)",
  description:
    "Monitor H2-1, H2-2, and Helios target tiers, enforce org shot and HQC caps, run free H2-1SC pre-flight checks, and audit receipts.",
}

export default function QuantinuumLayout({ children }: { children: React.ReactNode }) {
  return children
}

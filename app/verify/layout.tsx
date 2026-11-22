import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Verify & Published Evidence Ledger",
  description:
    "Verify SHA-256 receipts, inspect QEC-001 ibm_fez per-cycle scaling and HP-004 hardware datasets, and review null/refuted claims.",
}

export default function VerifyLayout({ children }: { children: React.ReactNode }) {
  return children
}

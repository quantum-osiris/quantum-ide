import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Starter Templates",
  description: "Pre-built DNA-Lang and OpenQASM 3.0 starter circuits for entanglement, QEC, and VQE experiments.",
}

export default function TemplatesLayout({ children }: { children: React.ReactNode }) {
  return children
}

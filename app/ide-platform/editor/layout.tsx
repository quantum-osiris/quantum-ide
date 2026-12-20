import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "DNA-Lang Genome Editor",
  description:
    "Full-screen DNA-Lang v0.4 and OpenQASM 3.0 editor with syntax highlighting, Quantum Agent Lab Copilot, target selector, and SHA-256 receipts.",
}

export default function EditorLayout({ children }: { children: React.ReactNode }) {
  return children
}

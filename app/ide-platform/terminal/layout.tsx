import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Terminal & Backend Comparison",
  description:
    "Compare classical simulator noise presets, static QPU HQC/cost estimates, and dispatch authenticated osiris-cli runs.",
}

export default function TerminalLayout({ children }: { children: React.ReactNode }) {
  return children
}

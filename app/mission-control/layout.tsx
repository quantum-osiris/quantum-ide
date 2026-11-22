import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Mission Control",
  description:
    "Project governance, disposition review, task graphs, and hosted workspace controls for Quantum Agent Lab.",
}

export default function MissionControlLayout({ children }: { children: React.ReactNode }) {
  return children
}

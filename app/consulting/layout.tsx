import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Consulting & Contact — Devin Phillip Davis",
  description:
    "Quantum software engineering, QPU governance architecture, published IBM Heron r2 hardware records, and direct contact.",
}

export default function ConsultingLayout({ children }: { children: React.ReactNode }) {
  return children
}

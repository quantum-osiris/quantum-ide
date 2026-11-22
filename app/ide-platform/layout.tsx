import type React from "react"
import type { Metadata } from "next"
import { IDESidebar } from "@/components/ide-sidebar"

export const metadata: Metadata = {
  title: {
    default: "Platform Hub",
    template: "%s — Quantum Agent Lab",
  },
  description:
    "Multi-tenant DNA-Lang and OpenQASM 3.0 workbench, deterministic simulator, QPU governance vault, and cryptographic verification ledger.",
}

export default function IDEPlatformLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-screen">
      <IDESidebar />
      <div className="flex-1 min-w-0 md:ml-14 lg:ml-56 transition-all duration-300 pb-20 md:pb-0">
        {children}
      </div>
    </div>
  )
}

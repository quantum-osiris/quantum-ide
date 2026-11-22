import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Circuit Templates & Registry",
  description:
    "Browse built-in DNA-Lang and OpenQASM 3.0 circuit templates and org-scoped packages verified in the local simulator.",
}

export default function MarketplaceLayout({ children }: { children: React.ReactNode }) {
  return children
}

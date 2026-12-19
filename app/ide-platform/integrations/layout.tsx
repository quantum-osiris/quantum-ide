import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Integrations & Encrypted QPU Vault",
  description:
    "Connect GitHub and Zenodo OAuth or store AES-256-GCM encrypted BYOK credentials for IBM Quantum, IonQ, AWS Braket, and BlueQubit.",
}

export default function IntegrationsLayout({ children }: { children: React.ReactNode }) {
  return children
}

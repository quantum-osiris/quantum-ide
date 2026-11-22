import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Organization Settings & Audit",
  description:
    "Configure organization RBAC, SAML 2.0 SSO enforcement, audit log retention policies, and signed CSV/JSON audit exports.",
}

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return children
}

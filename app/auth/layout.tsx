import type React from "react"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Sign In & Sign Up",
  description:
    "Sign in or register for Quantum Agent Lab with GitHub, Google, Email Magic Link/OTP, or Enterprise SAML 2.0 SSO.",
}

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return children
}

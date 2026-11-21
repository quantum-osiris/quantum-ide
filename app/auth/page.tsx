"use client"

import { Suspense, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassCard } from "@/components/ui/glass-card"
import { Input } from "@/components/ui/input"
import { QuantumButton } from "@/components/ui/quantum-button"
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Dna,
  Github,
  KeyRound,
  Mail,
  ShieldCheck,
} from "lucide-react"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { extractEmailDomain, sanitizeNextPath } from "@/lib/osiris/onboarding"

const AUTH_ERROR_TEXT: Record<string, string> = {
  callback_failed: "Authentication callback could not be verified. Please try signing in again.",
  session_missing: "No active session was found after redirect. Please sign in again.",
  workspace_unconfigured: "Hosted authentication is not configured on this deployment.",
}

function AuthPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const safeNext = sanitizeNextPath(searchParams.get("next"), "/")
  const errorParam = searchParams.get("error") ?? ""

  const [email, setEmail] = useState("")
  const [otpCode, setOtpCode] = useState("")
  const [stage, setStage] = useState<"email" | "sent" | "sso">("email")
  const [ssoDomain, setSsoDomain] = useState<string | null>(null)
  const [busy, setBusy] = useState<"github" | "google" | "email" | "otp" | "sso" | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(
    AUTH_ERROR_TEXT[errorParam] ?? null,
  )

  useEffect(() => {
    let active = true
    const client = getOsirisRealtimeClient()
    if (!client) return
    void client.auth
      .getUser()
      .then(({ data }) => {
        if (active && data.user) {
          router.replace(safeNext)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [router, safeNext])

  const getCallbackUrl = () => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://www.quantumagentlab.com"
    return `${origin}/auth/callback?next=${encodeURIComponent(safeNext)}`
  }

  const checkEnterpriseSso = async (candidateEmail: string): Promise<string | null> => {
    const domain = extractEmailDomain(candidateEmail)
    if (!domain) {
      setSsoDomain(null)
      return null
    }
    try {
      const res = await fetch("/api/osiris/auth/sso-lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ email: candidateEmail.trim() }),
      })
      const data = (await res.json().catch(() => null)) as {
        ssoEnforced?: boolean
        domain?: string
      } | null
      if (res.ok && data?.ssoEnforced && data.domain) {
        setSsoDomain(data.domain)
        return data.domain
      }
    } catch {
      /* ignore transient lookup error */
    }
    setSsoDomain(null)
    return null
  }

  const handleOAuth = async (provider: "github" | "google") => {
    setErrorMessage(null)
    setStatusMessage(null)
    const client = getOsirisRealtimeClient()
    if (!client) {
      setErrorMessage("Supabase Auth is not configured on this deployment.")
      return
    }
    setBusy(provider)
    try {
      const { error } = await client.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: getCallbackUrl(),
        },
      })
      if (error) {
        setErrorMessage(error.message)
      }
    } finally {
      setBusy(null)
    }
  }

  const startEnterpriseSso = async (domain: string) => {
    setErrorMessage(null)
    const client = getOsirisRealtimeClient()
    if (!client) {
      setErrorMessage("Supabase Auth is not configured on this deployment.")
      return
    }
    setBusy("sso")
    try {
      const { data, error } = await client.auth.signInWithSSO({
        domain,
        options: { redirectTo: getCallbackUrl() },
      })
      if (error) {
        setErrorMessage(`Enterprise SAML SSO failed for ${domain}: ${error.message}`)
        return
      }
      if (data?.url && typeof window !== "undefined") {
        window.location.assign(data.url)
      }
    } finally {
      setBusy(null)
    }
  }

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)
    setStatusMessage(null)

    const trimmed = email.trim()
    if (!extractEmailDomain(trimmed)) {
      setErrorMessage("Enter a valid work or personal email address.")
      return
    }

    const client = getOsirisRealtimeClient()
    if (!client) {
      setErrorMessage("Supabase Auth is not configured on this deployment.")
      return
    }

    setBusy("email")
    try {
      const enforcedDomain = await checkEnterpriseSso(trimmed)
      if (enforcedDomain) {
        setStage("sso")
        setStatusMessage(
          `Your organization (${enforcedDomain}) enforces SAML 2.0 SSO. Redirecting to your identity provider…`,
        )
        await startEnterpriseSso(enforcedDomain)
        return
      }

      const { error } = await client.auth.signInWithOtp({
        email: trimmed,
        options: {
          emailRedirectTo: getCallbackUrl(),
        },
      })
      if (error) {
        setErrorMessage(error.message)
        return
      }
      setStage("sent")
      setStatusMessage(
        `We sent a sign-in magic link and verification code to ${trimmed}. Click the link or paste the 6-digit code below.`,
      )
    } finally {
      setBusy(null)
    }
  }

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)
    const client = getOsirisRealtimeClient()
    if (!client) {
      setErrorMessage("Supabase Auth is not configured on this deployment.")
      return
    }
    setBusy("otp")
    try {
      const { error } = await client.auth.verifyOtp({
        email: email.trim(),
        token: otpCode.trim(),
        type: "email",
      })
      if (error) {
        setErrorMessage(error.message)
        return
      }
      await fetch("/api/osiris/onboarding", { method: "POST", cache: "no-store" }).catch(() => {})
      router.replace(safeNext)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-background flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <Badge className="bg-cyan-500/15 text-cyan-300 border-cyan-500/30">
            <Dna className="h-3 w-3 mr-1" />
            Quantum Agent Lab · OSIRIS
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">Sign Up or Sign In</h1>
          <p className="text-sm text-muted-foreground">
            Create your free multi-tenant quantum workspace in under 60 seconds—with starter Bell,
            GHZ, and Quantinuum QEC circuits pre-loaded.
          </p>
        </div>

        <GlassCard depth={2} className="space-y-5">
          {errorMessage && (
            <div
              role="alert"
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-start gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {statusMessage && (
            <div
              role="status"
              className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 flex items-start gap-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
              <span>{statusMessage}</span>
            </div>
          )}

          {/* OAuth Providers */}
          <div className="grid grid-cols-2 gap-2.5">
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void handleOAuth("github")}
              className="w-full gap-2"
            >
              <Github className="h-4 w-4" />
              {busy === "github" ? "Redirecting…" : "GitHub"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void handleOAuth("google")}
              className="w-full gap-2"
            >
              <KeyRound className="h-4 w-4 text-cyan-400" />
              {busy === "google" ? "Redirecting…" : "Google"}
            </Button>
          </div>

          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t border-border" />
            </div>
            <div className="relative flex justify-center text-[11px] uppercase">
              <span className="bg-card px-2 text-muted-foreground font-mono">
                Or continue with Email / Enterprise SSO
              </span>
            </div>
          </div>

          {/* Email Magic Link / OTP + Enterprise SSO Detection */}
          <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-3">
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">Work or Personal Email</span>
              <Input
                type="email"
                autoComplete="email"
                required
                placeholder="you@organization.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => {
                  if (email.includes("@")) void checkEnterpriseSso(email)
                }}
                className="h-9"
              />
            </label>

            {ssoDomain && (
              <div className="rounded-md border border-cyan-500/40 bg-cyan-500/10 p-2.5 text-xs flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-cyan-200">
                  <Building2 className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                  Enterprise SAML SSO enabled for <strong>{ssoDomain}</strong>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-7 text-xs"
                  disabled={busy !== null}
                  onClick={() => void startEnterpriseSso(ssoDomain)}
                >
                  Continue with SSO
                </Button>
              </div>
            )}

            <QuantumButton type="submit" variant="compliance" className="w-full" disabled={busy !== null}>
              <Mail className="h-4 w-4 mr-2" />
              {busy === "email"
                ? "Checking & sending…"
                : ssoDomain
                  ? `Sign In with ${ssoDomain} SAML SSO`
                  : "Send Magic Link / OTP"}
              <ArrowRight className="h-4 w-4 ml-2" />
            </QuantumButton>
          </form>

          {stage === "sent" && (
            <form onSubmit={(e) => void handleVerifyOtp(e)} className="space-y-2.5 pt-2 border-t border-border">
              <label className="block space-y-1 text-xs">
                <span className="text-muted-foreground">Or enter your 6-digit email OTP code</span>
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  className="h-9 font-mono"
                />
              </label>
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                className="w-full"
                disabled={busy !== null || otpCode.trim().length < 6}
              >
                {busy === "otp" ? "Verifying…" : "Verify Code & Provision Workspace"}
              </Button>
            </form>
          )}

          {stage === "sso" && ssoDomain && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={busy !== null}
              onClick={() => void startEnterpriseSso(ssoDomain)}
            >
              <Building2 className="h-4 w-4 mr-2" />
              Launch {ssoDomain} SAML 2.0 Login
            </Button>
          )}
        </GlassCard>

        <div className="text-center space-y-2 text-xs text-muted-foreground">
          <div className="inline-flex items-center gap-1.5 text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>RLS-isolated workspaces · AES-256-GCM QPU vault · Fail-closed Tier 3 governance</span>
          </div>
          <div>
            Want to explore without an account first?{" "}
            <Link href="/" className="text-cyan-400 hover:underline">
              Open Tier 1 Workbench
            </Link>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function AuthPage() {
  return (
    <Suspense fallback={null}>
      <AuthPageContent />
    </Suspense>
  )
}

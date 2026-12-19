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
  Lock,
  Mail,
  ShieldCheck,
} from "lucide-react"
import { describeAuthError, isInvalidApiKeyError } from "@/lib/osiris-hosted-workspace/auth-errors"
import { getOsirisRealtimeClient } from "@/lib/osiris-hosted-workspace/realtime-client"
import { extractEmailDomain, sanitizeNextPath } from "@/lib/osiris/onboarding"

const AUTH_ERROR_TEXT: Record<string, string> = {
  callback_failed: "Authentication callback could not be verified. Please try signing in again.",
  session_missing: "No active session was found after redirect. Please sign in again.",
  workspace_unconfigured: "Hosted authentication is not configured on this deployment.",
}

type AuthMode = "signin" | "signup" | "magic"

function AuthPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const safeNext = sanitizeNextPath(searchParams.get("next"), "/")
  const errorParam = searchParams.get("error") ?? ""

  const [mode, setMode] = useState<AuthMode>("signin")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [otpCode, setOtpCode] = useState("")
  const [stage, setStage] = useState<"form" | "sent" | "sso">("form")
  const [ssoDomain, setSsoDomain] = useState<string | null>(null)
  const [oauthEnabled, setOauthEnabled] = useState<{ github: boolean; google: boolean }>({
    github: false,
    google: false,
  })
  const [busy, setBusy] = useState<"github" | "google" | "submit" | "otp" | "sso" | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(
    AUTH_ERROR_TEXT[errorParam] ?? null,
  )

  useEffect(() => {
    let active = true
    const client = getOsirisRealtimeClient()
    if (client) {
      void client.auth
        .getUser()
        .then(({ data }) => {
          if (active && data.user) {
            router.replace(safeNext)
          }
        })
        .catch(() => {})
    }

    void fetch("/api/osiris/auth/providers", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { github?: boolean; google?: boolean }) => {
        if (active) {
          setOauthEnabled({ github: Boolean(d?.github), google: Boolean(d?.google) })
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
        setErrorMessage(describeAuthError(error))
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
        setErrorMessage(
          isInvalidApiKeyError(error)
            ? describeAuthError(error)
            : `Enterprise SAML SSO failed for ${domain}: ${error.message}`,
        )
        return
      }
      if (data?.url && typeof window !== "undefined") {
        window.location.assign(data.url)
      }
    } finally {
      setBusy(null)
    }
  }

  const finalizeProvisionAndRedirect = async () => {
    await fetch("/api/osiris/onboarding", { method: "POST", cache: "no-store" }).catch(() => {})
    router.replace(safeNext)
    router.refresh()
  }

  const handleFormSubmit = async (e: React.FormEvent) => {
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

    setBusy("submit")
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

      if (mode === "signin") {
        if (password.length < 6) {
          setErrorMessage("Enter your password (or switch to Magic Link / OTP if you signed up without a password).")
          return
        }
        const { error } = await client.auth.signInWithPassword({
          email: trimmed,
          password,
        })
        if (error) {
          setErrorMessage(describeAuthError(error))
          return
        }
        await finalizeProvisionAndRedirect()
        return
      }

      if (mode === "signup") {
        if (password.length < 8) {
          setErrorMessage("Choose a password of at least 8 characters.")
          return
        }
        const { data, error } = await client.auth.signUp({
          email: trimmed,
          password,
          options: {
            emailRedirectTo: getCallbackUrl(),
          },
        })
        if (error) {
          setErrorMessage(describeAuthError(error))
          return
        }
        if (data.session) {
          await finalizeProvisionAndRedirect()
          return
        }
        setStage("sent")
        setStatusMessage(
          `Account created for ${trimmed}. Check your inbox for the confirmation link or enter the 6-digit verification code below.`,
        )
        return
      }

      // mode === "magic"
      const { error } = await client.auth.signInWithOtp({
        email: trimmed,
        options: {
          emailRedirectTo: getCallbackUrl(),
        },
      })
      if (error) {
        setErrorMessage(describeAuthError(error))
        return
      }
      setStage("sent")
      setStatusMessage(
        `Sent a magic link and 6-digit code to ${trimmed}. Click the email link or enter the code below.`,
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
        type: mode === "signup" ? "signup" : "email",
      })
      if (error) {
        // Fallback to standard email OTP type if signup token was an email OTP
        const retry = await client.auth.verifyOtp({
          email: email.trim(),
          token: otpCode.trim(),
          type: "email",
        })
        if (retry.error) {
          setErrorMessage(describeAuthError(retry.error))
          return
        }
      }
      await finalizeProvisionAndRedirect()
    } finally {
      setBusy(null)
    }
  }

  const hasAnyOauth = oauthEnabled.github || oauthEnabled.google

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-background flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center space-y-2">
          <Badge className="bg-cyan-500/15 text-cyan-300 border-cyan-500/30">
            <Dna className="h-3 w-3 mr-1" />
            Quantum Agent Lab · Quantum Agent Lab
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight">Sign In or Create Workspace</h1>
          <p className="text-sm text-muted-foreground">
            Your workspace auto-provisions starter DNA-Lang &amp; OpenQASM 3.0 circuits, Quantum Agent Lab AI Copilot, and cloud{" "}
            <code className="font-mono text-xs text-cyan-300">osiris-cli</code> audit history.
          </p>
        </div>

        <GlassCard depth={2} className="space-y-4">
          {/* Mode Tabs */}
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/40 p-1 text-xs">
            {(
              [
                ["signin", "Sign In"],
                ["signup", "Create Account"],
                ["magic", "Magic Link / OTP"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setMode(key)
                  setStage("form")
                  setErrorMessage(null)
                  setStatusMessage(null)
                }}
                className={`rounded-md py-1.5 font-medium transition ${
                  mode === key
                    ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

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

          {hasAnyOauth && (
            <>
              <div className="grid grid-cols-2 gap-2.5">
                {oauthEnabled.github && (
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
                )}
                {oauthEnabled.google && (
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
                )}
              </div>

              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t border-border" />
                </div>
                <div className="relative flex justify-center text-[11px] uppercase">
                  <span className="bg-card px-2 text-muted-foreground font-mono">Or continue with Email</span>
                </div>
              </div>
            </>
          )}

          <form onSubmit={(e) => void handleFormSubmit(e)} className="space-y-3">
            <label className="block space-y-1.5 text-xs">
              <span className="text-muted-foreground">Email Address</span>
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

            {mode !== "magic" && !ssoDomain && (
              <label className="block space-y-1.5 text-xs">
                <span className="text-muted-foreground">
                  {mode === "signup" ? "Create Password (min 8 characters)" : "Password"}
                </span>
                <Input
                  type="password"
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  required
                  minLength={mode === "signup" ? 8 : 6}
                  placeholder={mode === "signup" ? "At least 8 characters" : "Enter your password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="h-9"
                />
              </label>
            )}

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
              {mode === "magic" ? <Mail className="h-4 w-4 mr-2" /> : <Lock className="h-4 w-4 mr-2" />}
              {busy === "submit"
                ? "Authenticating…"
                : ssoDomain
                  ? `Sign In with ${ssoDomain} SAML SSO`
                  : mode === "signin"
                    ? "Sign In to Workspace"
                    : mode === "signup"
                      ? "Create Free Workspace"
                      : "Send Magic Link & 6-Digit Code"}
              <ArrowRight className="h-4 w-4 ml-2" />
            </QuantumButton>
          </form>

          {stage === "sent" && (
            <form onSubmit={(e) => void handleVerifyOtp(e)} className="space-y-2.5 pt-2 border-t border-border">
              <label className="block space-y-1 text-xs">
                <span className="text-muted-foreground">Enter 6-digit email verification code</span>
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
                {busy === "otp" ? "Verifying…" : "Verify Code & Open IDE"}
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

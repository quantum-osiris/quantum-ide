"use client"

import Image from "next/image"
import Link from "next/link"
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { createPortal } from "react-dom"
import { LogOut, RefreshCw, ShieldCheck, UserRound, X } from "lucide-react"
import type { HorusIdentity } from "@/lib/neon/horus-access"
import { useNativeNeon } from "@/components/neon-mode"
import { neonAccountPages } from "@/lib/osiris-hosted-workspace/config"

type Identity = Omit<HorusIdentity, "actor">
type Status = "checking" | "signed-out" | "active" | "unassigned" | "unavailable"
type Account = { status: Status, identity: Identity | null, emailOtp?: boolean, unconfigured?: boolean }
type Action =
  | { action: "sign-in", email: string, password: string }
  | { action: "sign-out" }
  | { action: "send-otp", email: string }
  | { action: "verify-otp", email: string, otp: string }
const roles = { owner: "Owner", admin: "Administrator", operator: "Operator", member: "Member", viewer: "Viewer" }
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-input bg-card px-3 text-sm font-medium hover:bg-muted disabled:opacity-50"
const input = "mt-1.5 block h-11 w-full rounded-md border border-input bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-primary"
const local = "You can keep editing and export a local copy."
const options = { credentials: "same-origin", redirect: "error", cache: "no-store" } as const

async function readAccount(signal: AbortSignal): Promise<Account> {
  const response = await fetch("/api/horus/identity", { ...options, signal })
  if (response.status === 401) {
    const data = await response.json().catch(() => null)
    return { status: "signed-out", identity: null, emailOtp: data?.emailOtp === true }
  }
  if (response.status === 403 && (await response.json()).error === "FORBIDDEN") {
    return { status: "unassigned", identity: null }
  }
  if (!response.ok) throw Error()
  const data = await response.json()
  if (data.configured === false) return { status: "unavailable", identity: null, unconfigured: true }
  const { owner, orgId, workspaceId, role } = data
  if (![owner, orgId, workspaceId].every(id => typeof id === "string" && uuid.test(id))
      || typeof role !== "string" || !Object.hasOwn(roles, role)) throw Error()
  return { status: "active", identity: { owner, orgId, workspaceId, role: role as Identity["role"] } }
}

export function useHorusAccount() {
  const [account, setAccount] = useState<Account>({ status: "checking", identity: null })
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const pending = useRef<AbortController | null>(null)
  const writing = useRef(false)
  const channel = useRef<BroadcastChannel | null>(null)

  const refresh = useCallback(async () => {
    if (writing.current) return
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    const next = await readAccount(controller.signal).catch((): Account => ({ status: "unavailable", identity: null }))
    if (controller.signal.aborted) return
    setAccount(next)
    const url = new URL(window.location.href)
    if (next.status !== "unavailable" && url.searchParams.getAll("account").length === 1
        && url.searchParams.get("account") === "neon") {
      url.searchParams.delete("account")
      window.history.replaceState(null, "", url.pathname + url.search + url.hash)
      setOpen(true)
    }
    return next
  }, [])

  useEffect(() => {
    const check = () => { void refresh() }
    check()
    window.addEventListener("focus", check)
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("horus-session")
      channel.current.onmessage = check
    }
    return () => {
      pending.current?.abort()
      channel.current?.close()
      channel.current = null
      window.removeEventListener("focus", check)
    }
  }, [refresh])

  const openAccount = useCallback(() => {
    setNotice("")
    setOpen(true)
    void refresh()
  }, [refresh])

  async function update(payload: Action) {
    if (writing.current) return
    writing.current = true
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setNotice("")
    const login = payload.action === "sign-in" || payload.action === "verify-otp"
    const failed = {
      "sign-in": "Sign-in failed. Check your email and password.",
      "send-otp": "Could not request a sign-in code. Please retry.",
      "verify-otp": "The code is invalid or expired. Check your code or request another.",
      "sign-out": "Sign-out failed. Please retry.",
    }[payload.action]
    try {
      const response = await fetch("/api/horus/auth", {
        ...options, method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (!response.ok || (await response.json()).ok !== true) {
        setNotice(response.status === 429 ? "Too many attempts. Try again later." : failed)
        return
      }
      if (payload.action === "send-otp") return true
      // The POST has finished. The next identity check must not cancel its
      // controller, or this form will remain busy after a successful login.
      pending.current = null
      writing.current = false
      channel.current?.postMessage("refresh")
      setAccount({ status: "checking", identity: null })
      const next = await refresh()
      if (login && next?.status === "signed-out") setNotice("Verify your email before signing in again.")
    } catch {
      if (!controller.signal.aborted) setNotice(failed)
    } finally {
      writing.current = false
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  // Render the shortcut from the same account state as the editor, without a
  // second session probe or a navigation that could discard unsaved changes.
  const nav = account.status !== "checking" && account.status !== "unavailable"
    ? document.getElementById("horus-nav-account") : null
  const signIn = account.status === "signed-out"
  return {
    identity: account.identity,
    openAccount,
    dialog: <>
      {nav && createPortal(
        <button type="button" aria-haspopup="dialog" onClick={openAccount}
          aria-label={signIn ? "Sign in to Neon" : "Neon account"}
          className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md bg-primary px-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3 xl:min-h-8">
          <UserRound size={14} aria-hidden className="hidden sm:block" />
          <span className="hidden sm:inline">{signIn ? "Sign in to Neon" : "Neon account"}</span>
          <span className="sm:hidden">Neon</span>
        </button>, nav)}
      {open && <AccountDialog {...account} busy={busy} notice={notice}
        onClose={() => setOpen(false)} onSubmit={update} clearNotice={() => setNotice("")}
        onRefresh={() => { setNotice(""); void refresh() }} />}
    </>,
  }
}

type DialogProps = Account & {
  busy: boolean, notice: string, onClose: () => void, onSubmit: (payload: Action) => Promise<boolean | undefined>,
  onRefresh: () => void, clearNotice: () => void,
}

function SignInForm({ busy, emailOtp, onSubmit, clearNotice }: Pick<DialogProps, "busy" | "emailOtp" | "onSubmit" | "clearNotice">) {
  const [method, setMethod] = useState<"password" | "request" | "verify">(emailOtp ? "request" : "password")
  const [address, setAddress] = useState("")
  const [cooldown, setCooldown] = useState(false)
  const code = useRef<HTMLInputElement>(null)
  const step = emailOtp ? method : "password"
  useEffect(() => {
    if (step === "verify") code.current?.focus()
  }, [step])
  useEffect(() => {
    if (!cooldown) return
    const timer = window.setTimeout(() => setCooldown(false), 60_000)
    return () => window.clearTimeout(timer)
  }, [cooldown])
  function choose(next: "password" | "request") {
    clearNotice()
    setMethod(next)
  }
  async function requestCode(email: string) {
    if (await onSubmit({ action: "send-otp", email })) {
      if (code.current) code.current.value = ""
      setAddress(email)
      setMethod("verify")
      setCooldown(true)
    }
  }
  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const email = String(fields.get("email")).trim()
    if (step === "request") return void requestCode(email)
    event.currentTarget.reset()
    if (step === "verify") void onSubmit({ action: "verify-otp", email: address, otp: String(fields.get("otp")) })
    else void onSubmit({ action: "sign-in", email, password: String(fields.get("password")) })
  }
  return <form method="post" onSubmit={signIn} className="space-y-4">
    {step === "verify" ? <>
      <p className="break-words text-muted-foreground" role="status">If {address} is eligible, a sign-in code will arrive by email.</p>
      <label className="block font-medium">Sign-in code
        <input key="otp" ref={code} className={input + " font-mono tracking-widest"} type="text" inputMode="numeric" name="otp"
          autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} disabled={busy} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button className={button} type="button" disabled={busy || cooldown} onClick={() => requestCode(address)}>
          {cooldown ? "Resend in one minute" : "Resend code"}
        </button>
        <button className={button} type="button" disabled={busy} onClick={() => choose("request")}>Change email</button>
      </div>
    </> : <>
      <p className="text-muted-foreground">{step === "request"
        ? "Sign in to Neon with a six-digit email code for your existing workspace account."
        : "Sign in with your Neon account to save project revisions and open history."}</p>
      <label className="block font-medium">Email
        <input className={input} type="email" name="email" autoComplete="username" required maxLength={320} disabled={busy} />
      </label>
      {step === "password" && <label className="block font-medium">Password
        <input className={input} type="password" name="password" autoComplete="current-password" required maxLength={1024} disabled={busy} />
      </label>}
    </>}
    <button type="submit" disabled={busy} className="min-h-11 w-full rounded-md bg-primary font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-60">
      {busy ? "Please wait…" : step === "request" ? "Send code" : step === "verify" ? "Verify code" : "Sign in"}
    </button>
    {emailOtp && <button type="button" className={button + " w-full"} disabled={busy}
      onClick={() => choose(step === "password" ? "request" : "password")}>
      {step === "password" ? "Use an email code" : "Use a password"}
    </button>}
  </form>
}

function AccountDialog({ identity, status, unconfigured, emailOtp, busy, notice, onClose, onSubmit, onRefresh, clearNotice }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const native = useNativeNeon()
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog ref={dialog} aria-labelledby="horus-account-title" onCancel={event => { event.preventDefault(); onClose() }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[min(94vw,28rem)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/50">
      <header className="flex items-center gap-2 border-b border-border p-4">
        <UserRound size={19} className="text-primary" aria-hidden />
        <h2 id="horus-account-title" className="grow text-base font-semibold">Workspace account</h2>
        <button type="button" className={button} aria-label="Refresh account" disabled={busy} onClick={onRefresh}>
          <RefreshCw size={16} aria-hidden />
        </button>
        <button type="button" className={button} aria-label="Close account" onClick={onClose}><X size={18} aria-hidden /></button>
      </header>
      <div className="space-y-4 p-5 text-sm leading-5" aria-busy={busy}>
        {status === "checking" && <p role="status">Checking workspace access…</p>}
        {status === "unavailable" && <p role="status">{unconfigured ? "Neon sign-in is not configured for this deployment." : "Account access is unavailable. Try refreshing."} {local}</p>}
        {status === "unassigned" && <p role="status">Signed in. Ask your administrator to assign a workspace. {local}</p>}
        {status === "signed-out" && <SignInForm busy={busy} emailOtp={emailOtp} onSubmit={onSubmit} clearNotice={clearNotice} />}
        {identity && <>
          <div className="flex items-center gap-2">
            <ShieldCheck size={20} className="text-primary" aria-hidden />
            <p role="status" className="font-semibold">{roles[identity.role]} · Verified workspace role</p>
          </div>
          <dl className="space-y-3">
            {[["Account ID", identity.owner], ["Organization ID", identity.orgId], ["Workspace ID", identity.workspaceId]].map(([name, id]) =>
              <div key={name}><dt className="text-muted-foreground">{name}</dt>
                <dd className="break-all font-mono text-xs">{id}</dd></div>)}
          </dl>
          {identity.role === "viewer" && <p className="text-muted-foreground">Your role provides read-only access.</p>}
          {native && <nav aria-label="Workspace management" className="flex flex-wrap gap-2">
            {neonAccountPages.map(page =>
              <Link key={page.href} href={page.href} prefetch={false} target="_blank" rel="noopener noreferrer"
                className={button}>{page.label}<span className="sr-only"> (opens a new tab)</span></Link>)}
          </nav>}
        </>}
        {notice && <p role="alert" className="text-destructive">{notice}</p>}
        {(identity || status === "unassigned") &&
          <button type="button" className={button} disabled={busy} onClick={() => onSubmit({ action: "sign-out" })}>
            <LogOut size={16} aria-hidden /> Sign out
          </button>}
        {!native && status !== "checking" &&
          <Link href="/auth" prefetch={false} target="_blank" rel="noopener noreferrer"
            className="block text-center text-primary underline underline-offset-4">Sign in to your previous account</Link>}
      </div>
      <footer className="flex items-center justify-center gap-1 border-t border-border py-2 text-xs text-muted-foreground">
        Powered by
        <Image src="/neon/neon-logo-light-color-safe-area.svg" alt="Neon" width={96} height={33} className="dark:hidden" unoptimized />
        <Image src="/neon/neon-logo-dark-color-safe-area.svg" alt="Neon" width={96} height={33} className="hidden dark:block" unoptimized />
      </footer>
    </dialog>
  )
}

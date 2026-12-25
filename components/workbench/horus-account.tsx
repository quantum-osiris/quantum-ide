"use client"

import Image from "next/image"
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { LogOut, RefreshCw, ShieldCheck, UserRound, X } from "lucide-react"
import type { HorusIdentity } from "@/lib/neon/horus-access"

type Identity = Omit<HorusIdentity, "actor">
type Status = "checking" | "signed-out" | "active" | "unassigned" | "unavailable"
type Account = { status: Status, identity: Identity | null }
type Action = { action: "sign-in", email: string, password: string } | { action: "sign-out" }
const roles = { owner: "Owner", admin: "Administrator", operator: "Operator", member: "Member", viewer: "Viewer" }
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-input bg-card px-3 text-sm font-medium hover:bg-muted disabled:opacity-50"
const input = "mt-1.5 block h-11 w-full rounded-md border border-input bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-primary"
const local = "You can keep editing and export a local copy."
const options = { credentials: "same-origin", redirect: "error", cache: "no-store" } as const

async function readAccount(signal: AbortSignal): Promise<Account> {
  const response = await fetch("/api/horus/identity", { ...options, signal })
  if (response.status === 401) return { status: "signed-out", identity: null }
  if (response.status === 403 && (await response.json()).error === "FORBIDDEN") {
    return { status: "unassigned", identity: null }
  }
  if (!response.ok) throw Error()
  const data = await response.json()
  if (data.configured === false) return { status: "unavailable", identity: null }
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
    const login = payload.action === "sign-in"
    const failed = login ? "Sign-in failed. Check your email and password." : "Sign-out failed. Please retry."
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
      // The POST has finished. The next identity check must not cancel its
      // controller, or this form will remain busy after a successful login.
      pending.current = null
      writing.current = false
      channel.current?.postMessage("refresh")
      setAccount({ status: login ? "checking" : "signed-out", identity: null })
      if (login) {
        const next = await refresh()
        if (next?.status === "signed-out") setNotice("Verify your email before signing in again.")
      }
    } catch {
      if (!controller.signal.aborted) setNotice(failed)
    } finally {
      writing.current = false
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return {
    identity: account.identity,
    openAccount,
    dialog: open ? <AccountDialog {...account} busy={busy} notice={notice}
      onClose={() => setOpen(false)} onSubmit={update}
      onRefresh={() => { setNotice(""); void refresh() }} /> : null,
  }
}

type DialogProps = Account & {
  busy: boolean, notice: string, onClose: () => void, onSubmit: (payload: Action) => void, onRefresh: () => void,
}

function AccountDialog({ identity, status, busy, notice, onClose, onSubmit, onRefresh }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const email = String(fields.get("email")).trim()
    const password = String(fields.get("password"))
    event.currentTarget.reset()
    onSubmit({ action: "sign-in", email, password })
  }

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
        {status === "unavailable" && <p role="status">Account access is unavailable. {local}</p>}
        {status === "unassigned" && <p role="status">Signed in. Ask your administrator to assign a workspace. {local}</p>}
        {status === "signed-out" && <form method="post" onSubmit={signIn} className="space-y-4">
          <p className="text-muted-foreground">Sign in with your verified Neon account to save project revisions and open history.</p>
          <label className="block font-medium">Email
            <input className={input} type="email" name="email" autoComplete="username" required maxLength={320} disabled={busy} />
          </label>
          <label className="block font-medium">Password
            <input className={input} type="password" name="password" autoComplete="current-password" required maxLength={1024} disabled={busy} />
          </label>
          <button type="submit" disabled={busy} className="min-h-11 w-full rounded-md bg-primary font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-60">
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>}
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
        </>}
        {notice && <p role="alert" className="text-destructive">{notice}</p>}
        {(identity || status === "unassigned" || status === "unavailable") &&
          <button type="button" className={button} disabled={busy} onClick={() => onSubmit({ action: "sign-out" })}>
            <LogOut size={16} aria-hidden /> Sign out
          </button>}
      </div>
      <footer className="flex items-center justify-center gap-1 border-t border-border py-2 text-xs text-muted-foreground">
        Powered by
        <Image src="/neon/neon-logo-light-color-safe-area.svg" alt="Neon" width={96} height={33} className="dark:hidden" unoptimized />
        <Image src="/neon/neon-logo-dark-color-safe-area.svg" alt="Neon" width={96} height={33} className="hidden dark:block" unoptimized />
      </footer>
    </dialog>
  )
}

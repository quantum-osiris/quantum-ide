import { identityBackend } from "@/lib/neon/identity"
import { redirect } from "next/navigation"
import { MISCONFIGURED_KEY_MESSAGE } from "@/lib/osiris-hosted-workspace/auth-errors"
import { workspacePath } from "@/lib/osiris-hosted-workspace/config"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { field, panel, primary, WorkspaceError, WorkspaceFrame } from "@/lib/osiris-hosted-workspace/ui"
import { signIn } from "../actions"

export const dynamic = "force-dynamic"
export const metadata = { title: "Sign in to Mission Control" }

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ error?: string | string[] }>
}) {
  if (identityBackend() === "neon") redirect("/?account=neon")
  const client = await workspaceClient()
  const { error } = await searchParams
  if (client) {
    const { data } = await client.auth.getUser()
    if (data.user) redirect(workspacePath)
  }

  return (
    <WorkspaceFrame title="Sign in to Mission Control">
      <div className={`${panel} max-w-md space-y-4`}>
        {!client ? <WorkspaceError>Workspace sign-in is currently unavailable.</WorkspaceError> : (
          <>
            {error === "credentials" && <WorkspaceError>Sign-in failed. Check your email and password.</WorkspaceError>}
            {error === "misconfigured" && <WorkspaceError>{MISCONFIGURED_KEY_MESSAGE}</WorkspaceError>}
            {error === "unavailable" && <WorkspaceError>Workspace sign-in is currently unavailable.</WorkspaceError>}
            <form action={signIn} className="space-y-4">
              <label className="block space-y-1 text-sm font-medium">
                <span>Email</span>
                <input className={field} name="email" type="email" autoComplete="email" maxLength={254} required />
              </label>
              <label className="block space-y-1 text-sm font-medium">
                <span>Password</span>
                <input className={field} name="password" type="password" autoComplete="current-password" maxLength={1024} required />
              </label>
              <button className={primary} type="submit">Sign in</button>
            </form>
          </>
        )}
      </div>
    </WorkspaceFrame>
  )
}

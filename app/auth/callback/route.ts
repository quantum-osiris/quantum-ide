import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { sanitizeNextPath } from "@/lib/osiris/onboarding"
import { ensureUserWorkspaceProvisioned } from "@/lib/osiris/onboarding-server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const code = url.searchParams.get("code")?.trim() ?? ""
  const safeNext = sanitizeNextPath(url.searchParams.get("next"), "/")

  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return NextResponse.redirect(new URL("/auth?error=workspace_unconfigured", url.origin), {
      headers: NO_STORE,
    })
  }

  if (code) {
    const { error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code)
    if (exchangeErr) {
      return NextResponse.redirect(new URL("/auth?error=callback_failed", url.origin), {
        headers: NO_STORE,
      })
    }
  }

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.redirect(new URL("/auth?error=session_missing", url.origin), {
      headers: NO_STORE,
    })
  }

  try {
    await ensureUserWorkspaceProvisioned(supabase, { id: user.id, email: user.email })
  } catch {
    // Non-blocking: onboarding checklist on / will retry idempotent provisioning if needed
  }

  return NextResponse.redirect(new URL(safeNext, url.origin), { headers: NO_STORE })
}

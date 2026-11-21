import { NextResponse } from "next/server"
import { workspaceConfig } from "@/lib/osiris-hosted-workspace/config"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET() {
  const ws = workspaceConfig()
  let supabaseReachable: boolean | null = null

  if (ws) {
    try {
      const res = await fetch(`${ws.url.replace(/\/$/, "")}/auth/v1/health`, {
        headers: { apikey: ws.key },
        signal: AbortSignal.timeout(4_000),
        cache: "no-store",
      })
      supabaseReachable = res.ok
    } catch {
      supabaseReachable = false
    }
  }

  const realtimePublicConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()),
  )
  const vaultConfigured = (process.env.OSIRIS_VAULT_MASTER_KEY?.trim().length ?? 0) === 64
  const approvalSigningConfigured = (process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim().length ?? 0) >= 24
  const cliWorkerConfigured = Boolean(process.env.OSIRIS_CLI_WORKER_URL?.trim())
  const stripeConfigured = Boolean(
    process.env.STRIPE_SECRET_KEY?.trim() && process.env.STRIPE_WEBHOOK_SECRET?.trim(),
  )

  const healthy = ws ? supabaseReachable !== false : true

  return NextResponse.json(
    {
      ok: healthy,
      service: "quantum-ide",
      timestamp: new Date().toISOString(),
      checks: {
        supabaseWorkspaceConfigured: Boolean(ws),
        supabaseReachable,
        realtimePublicConfigured,
        vaultConfigured,
        approvalSigningConfigured,
        cliWorkerConfigured,
        stripeConfigured,
      },
    },
    { status: healthy ? 200 : 503, headers: NO_STORE },
  )
}

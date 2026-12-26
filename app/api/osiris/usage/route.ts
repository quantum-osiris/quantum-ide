import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { identityBackend, neonActor, neonRouteFailure } from "@/lib/neon/identity"
import { usageThisMonth } from "@/lib/neon/runs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function usageView(
  org: { id: string; name: string; plan_tier: string; monthly_shot_quota: number | null; monthly_token_quota: number | null },
  ledger: { shots_used?: unknown; cpu_ms_used?: unknown; tokens_used?: unknown; requests_count?: unknown; updated_at?: unknown } | null,
  periodMonth: string,
) {
  return {
    orgId: org.id,
    orgName: org.name,
    planTier: org.plan_tier,
    periodMonth,
    quotas: {
      monthlyShotQuota: org.monthly_shot_quota ?? 50_000,
      monthlyTokenQuota: org.monthly_token_quota ?? 500_000,
    },
    usage: {
      shotsUsed: Number(ledger?.shots_used ?? 0),
      cpuMsUsed: Number(ledger?.cpu_ms_used ?? 0),
      tokensUsed: Number(ledger?.tokens_used ?? 0),
      requestsCount: Number(ledger?.requests_count ?? 0),
      updatedAt: ledger?.updated_at ?? null,
    },
  }
}

function currentPeriod() {
  const now = new Date()
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`
}

export async function GET(request: NextRequest) {
  if (identityBackend() === "neon") {
    const orgId = new URL(request.url).searchParams.get("orgId") ?? ""
    if (!UUID_RE.test(orgId)) return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
    try {
      const { actor } = await neonActor(request, orgId)
      const { org, usage } = await usageThisMonth(actor, orgId)
      return jsonNoStore({
        ...usageView(org, usage, currentPeriod()),
        billingAvailable: Boolean(["admin","owner"].includes(actor.memberships[orgId.toLowerCase()])
          && process.env.STRIPE_SECRET_KEY?.trim() && process.env.STRIPE_WEBHOOK_SECRET?.trim()
          && process.env.STRIPE_PRICE_PRO?.trim() && process.env.STRIPE_PRICE_ENTERPRISE?.trim()),
      })
    } catch (error) {
      return neonRouteFailure(error)
    }
  }
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const orgId = new URL(request.url).searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const { data: org, error: orgErr } = await supabase
    .from("organizations")
    .select("id, name, plan_tier, monthly_shot_quota, monthly_token_quota")
    .eq("id", orgId)
    .single()

  if (orgErr || !org) {
    return jsonNoStore({ error: "Organization access denied" }, 403)
  }

  const now = new Date()
  const periodMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`

  const { data: ledger } = await supabase
    .from("org_usage_ledger")
    .select("shots_used, cpu_ms_used, tokens_used, requests_count, updated_at")
    .eq("org_id", orgId)
    .eq("period_month", periodMonth)
    .maybeSingle()

  return jsonNoStore({
    orgId: org.id,
    orgName: org.name,
    planTier: org.plan_tier,
    periodMonth,
    quotas: {
      monthlyShotQuota: org.monthly_shot_quota ?? 50_000,
      monthlyTokenQuota: org.monthly_token_quota ?? 500_000,
    },
    usage: {
      shotsUsed: Number(ledger?.shots_used ?? 0),
      cpuMsUsed: Number(ledger?.cpu_ms_used ?? 0),
      tokensUsed: Number(ledger?.tokens_used ?? 0),
      requestsCount: Number(ledger?.requests_count ?? 0),
      updatedAt: ledger?.updated_at ?? null,
    },
  })
}

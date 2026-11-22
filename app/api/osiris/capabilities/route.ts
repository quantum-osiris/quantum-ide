import { NextResponse } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { describeCapabilities, probeWorker } from "@/lib/osiris/capabilities"

export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

/**
 * Signed-in capability report: what the workflow can actually do for the caller's organization.
 * Presence only; no secret value or prefix is ever returned. Executes nothing and calls no model.
 */
export async function GET() {
  const supabase = await workspaceClient()
  if (!supabase) {
    return NextResponse.json(
      { ...describeCapabilities(process.env), error_code: "WORKSPACE_UNCONFIGURED" },
      { status: 503, headers: NO_STORE },
    )
  }
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE })

  // RLS limits both reads to organizations the caller belongs to.
  const { data: org } = await supabase.from("organizations").select("id").limit(1).maybeSingle()
  let tenantByok: { anthropic: boolean; openai: boolean } | null = null
  if (org?.id) {
    const { data: rows } = await supabase
      .from("tenant_provider_secrets")
      .select("provider")
      .eq("org_id", org.id)
      .is("revoked_at", null)
      .in("provider", ["anthropic", "openai"])
    const providers = new Set((rows ?? []).map((r: { provider: string }) => r.provider))
    tenantByok = { anthropic: providers.has("anthropic"), openai: providers.has("openai") }
  }

  const workerUrl = process.env.OSIRIS_CLI_WORKER_URL?.trim()
  const worker = workerUrl
    ? await probeWorker({ workerUrl, workerToken: process.env.OSIRIS_CLI_WORKER_TOKEN })
    : null

  return NextResponse.json(
    { orgId: org?.id ?? null, ...describeCapabilities(process.env, { tenantByok, worker }) },
    { headers: NO_STORE },
  )
}

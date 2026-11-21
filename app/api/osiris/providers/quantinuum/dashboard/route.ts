import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { enforceOrgSsoSession } from "@/lib/osiris/sso-enforcement"
import {
  HARD_MAX_QUANTINUUM_SHOTS,
  QuantinuumTargetSchema,
} from "@/lib/osiris/providers/quantinuum"
import { classifyAttestationBadge } from "@/lib/osiris/quantinuum-dashboard"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 4_096
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const GovernancePatchSchema = z.object({
  orgId: z.string().uuid(),
  defaultTarget: QuantinuumTargetSchema.optional(),
  maxShots: z.number().int().min(1).max(HARD_MAX_QUANTINUUM_SHOTS),
  maxHqc: z.number().min(0).max(500),
  requireSyntaxPreflight: z.boolean().default(true),
})

export async function GET(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const requestedOrgId = new URL(request.url).searchParams.get("orgId")?.trim() ?? ""
  if (requestedOrgId && !UUID_RE.test(requestedOrgId)) {
    return jsonNoStore({ error: "Invalid orgId query parameter" }, 400)
  }

  const { data: memberships } = await supabase
    .from("organization_members")
    .select("org_id, role")
    .eq("user_id", user.id)
    .order("joined_at", { ascending: true })
    .limit(20)

  const list = memberships ?? []
  const activeMembership = requestedOrgId
    ? list.find((m) => m.org_id === requestedOrgId) ?? null
    : list[0] ?? null

  if (!activeMembership) {
    return jsonNoStore({
      ok: true,
      orgId: null,
      workspaceId: null,
      role: null,
      configured: false,
      keyFingerprint: null,
      governance: {
        defaultTarget: "H2-1SC",
        maxShots: 10_000,
        maxHqc: 50,
        requireSyntaxPreflight: true,
        tier3ApprovalRequired: true,
      },
      jobs: [],
    })
  }

  const orgId = activeMembership.org_id
  const [wsRes, secretRes, runsRes, verRes] = await Promise.all([
    supabase
      .from("workspaces")
      .select("id")
      .eq("org_id", orgId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("tenant_provider_secrets")
      .select("id, key_fingerprint, config, updated_at")
      .eq("org_id", orgId)
      .eq("provider", "quantinuum_nexus")
      .is("revoked_at", null)
      .maybeSingle(),
    supabase
      .from("cli_runs")
      .select(
        "id, command, args, governance_tier, exit_code, stdout_excerpt, artifact_sha256, evidence_class, hardware, shots_used, created_at",
      )
      .eq("org_id", orgId)
      .eq("command", "submit")
      .order("created_at", { ascending: false })
      .limit(40),
    supabase
      .from("verified_dispositions")
      .select("id, cli_run_id, verified_status, hardware, evidence_class, provider_name, provider_job_id, shots_executed, hqc_cost, verified_at")
      .eq("org_id", orgId)
      .order("verified_at", { ascending: false })
      .limit(40),
  ])

  const cfg = (secretRes.data?.config ?? {}) as {
    defaultTarget?: string
    maxShots?: number
    maxHqc?: number
    requireSyntaxPreflight?: boolean
  }

  const verByRun = new Map(
    (verRes.data ?? [])
      .filter((v) => typeof v.cli_run_id === "string")
      .map((v) => [v.cli_run_id as string, v]),
  )

  const jobs = (runsRes.data ?? [])
    .filter((run) => {
      const args = Array.isArray(run.args) ? run.args.map(String) : []
      return args[0] === "quantinuum"
    })
    .map((run) => {
      const args = Array.isArray(run.args) ? run.args.map(String) : []
      const target = args[1] ?? "H2-1SC"
      const ver = verByRun.get(run.id)
      const hqcMatch = /hqc=([0-9.]+)/.exec(run.stdout_excerpt ?? "")
      const jobMatch = /job=([^\s]+)/.exec(run.stdout_excerpt ?? "")
      const providerJobId =
        typeof ver?.provider_job_id === "string"
          ? ver.provider_job_id
          : jobMatch && jobMatch[1] !== "n/a"
            ? jobMatch[1]
            : null
      const evidenceClass = String(ver?.evidence_class ?? run.evidence_class ?? "SIMULATED")
      const hardware = Boolean(ver?.hardware ?? run.hardware)
      const attestation = classifyAttestationBadge({
        target,
        hardware,
        evidenceClass,
        providerJobId,
      })
      return {
        id: run.id,
        providerJobId: providerJobId ?? run.id.slice(0, 12),
        target,
        tier: run.governance_tier,
        shots: typeof ver?.shots_executed === "number" ? ver.shots_executed : run.shots_used,
        hqcCost:
          typeof ver?.hqc_cost === "number"
            ? ver.hqc_cost
            : hqcMatch
              ? Number(hqcMatch[1])
              : 0,
        status: run.exit_code === 0 ? "COMPLETED" : `EXIT_${run.exit_code ?? "?"}`,
        attestation,
        dispositionId: ver?.id ?? null,
        artifactSha256: run.artifact_sha256 ?? null,
        createdAt: run.created_at,
      }
    })

  return jsonNoStore({
    ok: true,
    orgId,
    workspaceId: wsRes.data?.id ?? null,
    role: activeMembership.role,
    configured: Boolean(secretRes.data?.id),
    keyFingerprint: secretRes.data?.key_fingerprint ?? null,
    updatedAt: secretRes.data?.updated_at ?? null,
    governance: {
      defaultTarget: typeof cfg.defaultTarget === "string" ? cfg.defaultTarget : "H2-1SC",
      maxShots: typeof cfg.maxShots === "number" ? cfg.maxShots : 10_000,
      maxHqc: typeof cfg.maxHqc === "number" ? cfg.maxHqc : 50,
      requireSyntaxPreflight: cfg.requireSyntaxPreflight !== false,
      tier3ApprovalRequired: true,
    },
    jobs,
  })
}

export async function PATCH(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = GovernancePatchSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid governance configuration", details: parsed.error.flatten() }, 400)
  }

  const { orgId, defaultTarget, maxShots, maxHqc, requireSyntaxPreflight } = parsed.data
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
  }

  const ssoBlocked = await enforceOrgSsoSession(supabase, orgId)
  if (ssoBlocked) return jsonNoStore(ssoBlocked, 403)

  const { data: existing } = await supabase
    .from("tenant_provider_secrets")
    .select("id, config")
    .eq("org_id", orgId)
    .eq("provider", "quantinuum_nexus")
    .is("revoked_at", null)
    .maybeSingle()

  if (!existing?.id) {
    return jsonNoStore(
      { error: "Connect Quantinuum Nexus credentials in Integrations before saving org budget caps." },
      404,
    )
  }

  const nextConfig = {
    ...((existing.config ?? {}) as Record<string, unknown>),
    ...(defaultTarget ? { defaultTarget } : {}),
    maxShots,
    maxHqc,
    requireSyntaxPreflight,
  }

  const { error: updateErr } = await supabase
    .from("tenant_provider_secrets")
    .update({ config: nextConfig, updated_at: new Date().toISOString() })
    .eq("id", existing.id)

  if (updateErr) {
    return jsonNoStore({ error: updateErr.message }, 500)
  }

  await supabase.from("org_audit_logs").insert({
    org_id: orgId,
    actor_id: user.id,
    event_type: "quantinuum.governance_updated",
    resource_type: "tenant_provider_secrets",
    resource_id: existing.id,
    governance_tier: 2,
    summary: `Updated Quantinuum Nexus budget caps (maxShots=${maxShots}, maxHqc=${maxHqc}, preflight=${requireSyntaxPreflight})`,
  })

  return jsonNoStore({ ok: true, config: nextConfig })
}

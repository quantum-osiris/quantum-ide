import { NextResponse, type NextRequest } from "next/server"
import { identityBackend, neonActor, neonRouteFailure } from "@/lib/neon/identity"
import { neonAuditRows, omittedLegacySources } from "@/lib/neon/audit-export"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { rowsToCsv } from "@/lib/osiris/billing"
import { UUID_RE } from "@/lib/osiris/cli-contracts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

async function readAudit(request: NextRequest, orgId: string) {
  if (identityBackend() === "neon") {
    const params = new URL(request.url).searchParams
    for (const key of params.keys()) {
      if (!["orgId", "format"].includes(key) || params.getAll(key).length !== 1) {
        return jsonNoStore({ error: "Invalid audit query" }, 400)
      }
    }
    try {
      const { actor } = await neonActor(request, orgId)
      return await neonAuditRows(actor, orgId, null)
    } catch (error) {
      return neonRouteFailure(error, "Organization administrator access required")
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

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
  }

  const [runsRes, verRes, zenRes, auditRes] = await Promise.all([
    supabase
      .from("cli_runs")
      .select("id, command, governance_tier, exit_code, evidence_class, hardware, shots_used, artifact_sha256, created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("verified_dispositions")
      .select("id, cli_run_id, verified_status, input_sha256, output_sha256, verifier_id, verified_at")
      .eq("org_id", orgId)
      .order("verified_at", { ascending: false })
      .limit(200),
    supabase
      .from("zenodo_depositions")
      .select("id, project_id, deposition_id, doi, environment, status, manifest_sha256, created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("org_audit_logs")
      .select("id, event_type, resource_type, resource_id, governance_tier, summary, created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(200),
  ])

  return { runsRes, verRes, zenRes, auditRes }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  const format = url.searchParams.get("format") === "csv" ? "csv" : "json"

  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const result = await readAudit(request, orgId)
  if (result instanceof Response) return result
  const { runsRes, verRes, zenRes, auditRes } = result
  const omitted = identityBackend() === "neon" ? omittedLegacySources.slice(1) : null
  const exportedAt = new Date().toISOString()

  if (format === "csv") {
    const unifiedRows: Array<Record<string, unknown>> = [
      ...(runsRes.data ?? []).map((r) => ({
        timestamp: r.created_at,
        category: "cli_run",
        id: r.id,
        event: `osiris ${r.command}`,
        tier: r.governance_tier,
        status: r.exit_code === 0 ? r.evidence_class : `EXIT_${r.exit_code ?? "?"}`,
        digest: r.artifact_sha256 ?? "",
      })),
      ...(verRes.data ?? []).map((v) => ({
        timestamp: v.verified_at,
        category: "verification",
        id: v.id,
        event: `verifier:${v.verifier_id}`,
        tier: 1,
        status: v.verified_status,
        digest: v.output_sha256 ?? "",
      })),
      ...(zenRes.data ?? []).map((z) => ({
        timestamp: z.created_at,
        category: "zenodo_deposition",
        id: z.id,
        event: `zenodo:${z.environment}:${z.doi ?? z.deposition_id}`,
        tier: z.environment === "production" ? 3 : 2,
        status: z.status,
        digest: z.manifest_sha256 ?? "",
      })),
      ...(auditRes.data ?? []).map((a) => ({
        timestamp: a.created_at,
        category: "audit_event",
        id: a.id,
        event: a.event_type,
        tier: a.governance_tier ?? "",
        status: a.summary,
        digest: a.resource_id ?? "",
      })),
    ].sort((a, b) => (String(a.timestamp) < String(b.timestamp) ? 1 : -1))

    const csv = rowsToCsv(
      ["timestamp", "category", "id", "event", "tier", "status", "digest"],
      unifiedRows,
    )
    return new NextResponse(csv, {
      status: 200,
      headers: {
        ...NO_STORE,
        ...(omitted ? { "X-OSIRIS-Export-Omitted": omitted.join(",") } : {}),
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="osiris-audit-${orgId.slice(0, 8)}.csv"`,
      },
    })
  }

  return jsonNoStore({
    ...(omitted ? { omittedSources: omitted } : {}),
    orgId,
    exportedAt,
    counts: {
      cliRuns: runsRes.data?.length ?? 0,
      verifiedDispositions: verRes.data?.length ?? 0,
      zenodoDepositions: zenRes.data?.length ?? 0,
      auditEvents: auditRes.data?.length ?? 0,
    },
    cliRuns: runsRes.data ?? [],
    verifiedDispositions: verRes.data ?? [],
    zenodoDepositions: zenRes.data ?? [],
    auditEvents: auditRes.data ?? [],
  })
}

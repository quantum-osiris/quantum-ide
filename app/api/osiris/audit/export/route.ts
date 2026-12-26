import { createHash, createHmac } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { identityBackend, neonActor, neonRouteFailure } from "@/lib/neon/identity"
import { neonAuditRows, omittedLegacySources } from "@/lib/neon/audit-export"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { rowsToCsv } from "@/lib/osiris/billing"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { enforceOrgSsoSession } from "@/lib/osiris/sso-enforcement"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...extraHeaders } })
}

function parseOptionalIso(value: string | null): { ok: true; iso: string | null } | { ok: false } {
  if (!value || !value.trim()) return { ok: true, iso: null }
  const parsed = new Date(value.trim())
  if (Number.isNaN(parsed.getTime())) return { ok: false }
  return { ok: true, iso: parsed.toISOString() }
}

function signExportPayload(payload: string): { sha256: string; signature: string | null } {
  const sha256 = createHash("sha256").update(payload, "utf8").digest("hex")
  const secret =
    process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim() ??
    process.env.OSIRIS_VERIFIER_HMAC_SECRET?.trim() ??
    ""
  if (secret.length < 24) {
    return { sha256, signature: null }
  }
  const signature = createHmac("sha256", secret).update(payload, "utf8").digest("hex")
  return { sha256, signature }
}

async function readAudit(request: NextRequest, orgId: string, fromParsed: { iso: string | null }, toParsed: { iso: string | null }) {
  if (identityBackend() === "neon") {
    const params = new URL(request.url).searchParams
    for (const key of params.keys()) {
      if (!["orgId", "format", "from", "to"].includes(key) || params.getAll(key).length !== 1) {
        return jsonNoStore({ error: "Invalid audit query" }, 400)
      }
    }
    try {
      const { actor } = await neonActor(request, orgId)
      return await neonAuditRows(actor, orgId, { from: fromParsed.iso, to: toParsed.iso })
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

  const ssoBlocked = await enforceOrgSsoSession(supabase, orgId)
  if (ssoBlocked) return jsonNoStore(ssoBlocked, 403)

  let runsQ = supabase
    .from("cli_runs")
    .select("id, command, governance_tier, exit_code, evidence_class, hardware, shots_used, artifact_sha256, created_at")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(500)

  let dispQ = supabase
    .from("osiris_dispositions")
    .select("id, project_id, council_task_id, decision, aiden_verdict, receipt_hash, created_at")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(500)

  let verQ = supabase
    .from("verified_dispositions")
    .select("id, cli_run_id, verified_status, input_sha256, output_sha256, verifier_id, verified_at")
    .eq("org_id", orgId)
    .order("verified_at", { ascending: false })
    .limit(500)

  let zenQ = supabase
    .from("zenodo_depositions")
    .select("id, project_id, deposition_id, doi, environment, status, manifest_sha256, created_at")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(200)

  // Metadata ONLY for secrets — NEVER select ciphertext, iv, or auth_tag.
  let vaultQ = supabase
    .from("tenant_provider_secrets")
    .select("id, provider, label, key_fingerprint, status, created_at, updated_at, revoked_at")
    .eq("org_id", orgId)
    .order("updated_at", { ascending: false })
    .limit(100)

  let auditQ = supabase
    .from("org_audit_logs")
    .select("id, event_type, resource_type, resource_id, governance_tier, summary, created_at")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(500)

  if (fromParsed.iso) {
    runsQ = runsQ.gte("created_at", fromParsed.iso)
    dispQ = dispQ.gte("created_at", fromParsed.iso)
    verQ = verQ.gte("verified_at", fromParsed.iso)
    zenQ = zenQ.gte("created_at", fromParsed.iso)
    vaultQ = vaultQ.gte("updated_at", fromParsed.iso)
    auditQ = auditQ.gte("created_at", fromParsed.iso)
  }

  if (toParsed.iso) {
    runsQ = runsQ.lte("created_at", toParsed.iso)
    dispQ = dispQ.lte("created_at", toParsed.iso)
    verQ = verQ.lte("verified_at", toParsed.iso)
    zenQ = zenQ.lte("created_at", toParsed.iso)
    vaultQ = vaultQ.lte("updated_at", toParsed.iso)
    auditQ = auditQ.lte("created_at", toParsed.iso)
  }

  const [runsRes, dispRes, verRes, zenRes, vaultRes, auditRes] = await Promise.all([
    runsQ,
    dispQ,
    verQ,
    zenQ,
    vaultQ,
    auditQ,
  ])

  return { runsRes, dispRes, verRes, zenRes, vaultRes, auditRes }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  const format = url.searchParams.get("format") === "csv" ? "csv" : "json"
  const fromParsed = parseOptionalIso(url.searchParams.get("from"))
  const toParsed = parseOptionalIso(url.searchParams.get("to"))

  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }
  if (!fromParsed.ok || !toParsed.ok) {
    return jsonNoStore({ error: "Invalid ISO-8601 date in 'from' or 'to' query parameter" }, 400)
  }

  const result = await readAudit(request, orgId, fromParsed, toParsed)
  if (result instanceof Response) return result
  const { runsRes, dispRes, verRes, zenRes, vaultRes, auditRes } = result
  const omitted = identityBackend() === "neon" ? omittedLegacySources : null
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
      ...(dispRes.data ?? []).map((d) => ({
        timestamp: d.created_at,
        category: "governance_disposition",
        id: d.id,
        event: `council:${d.council_task_id}`,
        tier: 2,
        status: d.decision,
        digest: d.receipt_hash ?? "",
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
      ...(vaultRes.data ?? []).map((s) => ({
        timestamp: s.updated_at,
        category: "vault_key_metadata",
        id: s.id,
        event: `${s.provider}:${s.label}`,
        tier: 2,
        status: s.status,
        digest: s.key_fingerprint ?? "",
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
    const { sha256, signature } = signExportPayload(csv)
    const headers: Record<string, string> = {
      ...NO_STORE,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="osiris-signed-audit-${orgId.slice(0, 8)}.csv"`,
      "X-OSIRIS-Export-SHA256": sha256,
      ...(omitted ? { "X-OSIRIS-Export-Omitted": omitted.join(",") } : {}),
    }
    if (signature) headers["X-OSIRIS-Export-Signature"] = `hmac-sha256=${signature}`

    return new NextResponse(csv, { status: 200, headers })
  }

  const envelope = {
    schema: "osiris-audit-export/v2",
    ...(omitted ? { omittedSources: omitted } : {}),
    orgId,
    exportedAt,
    window: { from: fromParsed.iso, to: toParsed.iso },
    counts: {
      cliRuns: runsRes.data?.length ?? 0,
      dispositions: dispRes.data?.length ?? 0,
      verifiedDispositions: verRes.data?.length ?? 0,
      zenodoDepositions: zenRes.data?.length ?? 0,
      vaultKeys: vaultRes.data?.length ?? 0,
      auditEvents: auditRes.data?.length ?? 0,
    },
    cliRuns: runsRes.data ?? [],
    dispositions: dispRes.data ?? [],
    verifiedDispositions: verRes.data ?? [],
    zenodoDepositions: zenRes.data ?? [],
    vaultKeyMetadata: vaultRes.data ?? [],
    auditEvents: auditRes.data ?? [],
  }

  const canonicalBody = JSON.stringify(envelope)
  const { sha256, signature } = signExportPayload(canonicalBody)
  const headers: Record<string, string> = {
    "X-OSIRIS-Export-SHA256": sha256,
  }
  if (signature) headers["X-OSIRIS-Export-Signature"] = `hmac-sha256=${signature}`

  return jsonNoStore(
    {
      ...envelope,
      integrity: {
        payloadSha256: sha256,
        hmacSigned: Boolean(signature),
        signatureAlgorithm: signature ? "HMAC-SHA256" : null,
        signature,
      },
    },
    200,
    headers,
  )
}

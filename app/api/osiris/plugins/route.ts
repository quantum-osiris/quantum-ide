import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { RegisterPluginSchema, buildPluginProvenanceRecord } from "@/lib/osiris/plugins"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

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

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const { data: plugins, error } = await supabase
    .from("tenant_plugins")
    .select(
      "id, slug, name, version, kind, runtime, manifest_url, sha256_digest, cpu_limit_ms, memory_limit_mb, allow_network, enabled, created_at, updated_at",
    )
    .eq("org_id", orgId)
    .order("updated_at", { ascending: false })
    .limit(50)

  if (error) {
    return jsonNoStore({ error: "Failed to load tenant plugins", detail: error.message }, 500)
  }

  return jsonNoStore({ ok: true, plugins: plugins ?? [] })
}

export async function POST(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text()
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = RegisterPluginSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid plugin manifest", details: parsed.error.flatten() }, 400)
  }

  const input = parsed.data
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", input.orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin", "operator"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: owner, admin, or operator role required to register plugins" }, 403)
  }

  const { data: created, error: createErr } = await supabase
    .from("tenant_plugins")
    .insert({
      org_id: input.orgId,
      slug: input.slug,
      name: input.name,
      version: input.version,
      kind: input.kind,
      runtime: input.runtime,
      manifest_url: input.manifestUrl,
      sha256_digest: input.sha256Digest,
      cpu_limit_ms: input.cpuLimitMs,
      memory_limit_mb: input.memoryLimitMb,
      allow_network: false,
      enabled: true,
      created_by: user.id,
    })
    .select(
      "id, slug, name, version, kind, runtime, manifest_url, sha256_digest, cpu_limit_ms, memory_limit_mb, allow_network, enabled, created_at",
    )
    .single()

  if (createErr || !created) {
    return jsonNoStore({ error: "Failed to register plugin", detail: createErr?.message }, 403)
  }

  await supabase.from("org_audit_logs").insert({
    org_id: input.orgId,
    actor_id: user.id,
    event_type: "plugin.registered",
    resource_type: "tenant_plugin",
    resource_id: String(created.id),
    governance_tier: 2,
    summary: `Registered ${input.runtime} plugin ${input.slug}@${input.version} (sha256=${input.sha256Digest.slice(0, 12)})`,
  })

  return jsonNoStore(
    {
      ok: true,
      plugin: created,
      provenance: buildPluginProvenanceRecord({
        slug: created.slug,
        version: created.version,
        kind: created.kind,
        runtime: created.runtime,
        sha256_digest: created.sha256_digest,
        cpu_limit_ms: created.cpu_limit_ms,
        memory_limit_mb: created.memory_limit_mb,
      }),
    },
    201,
  )
}

export async function DELETE(request: NextRequest) {
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  const id = url.searchParams.get("id") ?? ""
  if (!UUID_RE.test(orgId) || !UUID_RE.test(id)) {
    return jsonNoStore({ error: "Valid orgId and id query parameters are required" }, 400)
  }

  const { error } = await supabase.from("tenant_plugins").delete().eq("id", id).eq("org_id", orgId)
  if (error) {
    return jsonNoStore({ error: "Unable to delete plugin", detail: error.message }, 403)
  }

  return jsonNoStore({ ok: true, deletedId: id })
}

import { NextResponse, type NextRequest } from "next/server"
import { serviceRequest, service, registrationLog } from "@/lib/neon/services"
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
  return serviceRequest(request, async ({ user, supabase }) => {
    const url = new URL(request.url)
    const orgId = url.searchParams.get("orgId") ?? ""
    if (!UUID_RE.test(orgId)) {
      return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
    }

    if (!supabase)
      return service(user.id, orgId, "member", async (tx) => {
        const { rows } = await tx.query(
          `select id,slug,name,version,kind,runtime,manifest_url,sha256_digest,cpu_limit_ms,memory_limit_mb,
          allow_network,enabled,created_at,updated_at from qal.tenant_plugins where org_id=$1 order by updated_at desc limit 50`,
          [orgId],
        )
        return jsonNoStore({ ok: true, plugins: rows })
      })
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
  })
}

export async function POST(request: NextRequest) {
  return serviceRequest(request, async ({ user, supabase }) => {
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
    if (!supabase)
      return service(user.id, input.orgId, "operator", async (tx) => {
        const {
          rows: [plugin],
        } = await tx.query(
          `insert into qal.tenant_plugins(org_id,slug,name,version,kind,runtime,manifest_url,sha256_digest,cpu_limit_ms,memory_limit_mb,created_by)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,qal.actor()) on conflict do nothing
         returning id,slug,name,version,kind,runtime,manifest_url,sha256_digest,cpu_limit_ms,memory_limit_mb,allow_network,enabled,created_at`,
          [
            input.orgId,
            input.slug,
            input.name,
            input.version,
            input.kind,
            input.runtime,
            input.manifestUrl,
            input.sha256Digest,
            input.cpuLimitMs,
            input.memoryLimitMb,
          ],
        )
        if (!plugin) return jsonNoStore({ error: "Plugin version already registered" }, 409)
        await registrationLog(
          tx,
          input.orgId,
          "plugin",
          plugin.id,
          `Registered ${input.runtime} plugin ${input.slug}@${input.version} (sha256=${input.sha256Digest.slice(0, 12)})`,
        )
        return jsonNoStore({ ok: true, plugin, provenance: buildPluginProvenanceRecord(plugin) }, 201)
      })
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
  })
}

export async function DELETE(request: NextRequest) {
  return serviceRequest(request, async ({ user, supabase }) => {
    const url = new URL(request.url)
    const orgId = url.searchParams.get("orgId") ?? ""
    const id = url.searchParams.get("id") ?? ""
    if (!UUID_RE.test(orgId) || !UUID_RE.test(id)) {
      return jsonNoStore({ error: "Valid orgId and id query parameters are required" }, 400)
    }

    if (!supabase)
      return service(user.id, orgId, "admin", async (tx) => {
        const deleted = await tx.query("delete from qal.tenant_plugins where id=$1 and org_id=$2", [id, orgId])
        return deleted.rowCount ? jsonNoStore({ ok: true, id }) : jsonNoStore({ error: "Not found" }, 404)
      })
    const { error } = await supabase.from("tenant_plugins").delete().eq("id", id).eq("org_id", orgId)
    if (error) {
      return jsonNoStore({ error: "Unable to delete plugin", detail: error.message }, 403)
    }

    return jsonNoStore({ ok: true, deletedId: id })
  })
}

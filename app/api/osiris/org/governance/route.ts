import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { StorageError } from "@/lib/neon/database"
import { identityBackend, principal, signedIn } from "@/lib/neon/identity"
import { neonOrganization, neonUpdateGovernance, type OrganizationRecord } from "@/lib/neon/orgs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 8_192
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]{1,120}\.[a-z]{2,}$/i

function isSafeHttpsMetadataUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== "https:") return false
    const host = parsed.hostname.toLowerCase()
    if (
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.startsWith("127.") ||
      host.startsWith("10.") ||
      host.startsWith("169.254.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === "::1" ||
      host.startsWith("[")
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

const GovernancePatchSchema = z.object({
  orgId: z.string().uuid(),
  ssoEnforced: z.boolean().optional(),
  ssoProviderDomain: z
    .string()
    .trim()
    .regex(DOMAIN_RE, "Enter a valid corporate domain (e.g. corp.example.com)")
    .nullable()
    .optional(),
  ssoIdpMetadataUrl: z
    .string()
    .trim()
    .refine(isSafeHttpsMetadataUrl, "IdP metadata URL must be a public HTTPS endpoint")
    .nullable()
    .optional(),
  retentionDays: z.number().int().min(30).max(3650).optional(),
})

function governanceView(org: OrganizationRecord) {
  return {
    orgId: org.id,
    slug: org.slug,
    name: org.name,
    planTier: org.plan_tier,
    ssoEnforced: Boolean(org.sso_enforced),
    ssoProviderDomain: org.sso_provider_domain ?? null,
    ssoIdpMetadataUrl: org.sso_idp_metadata_url ?? null,
    retentionDays: typeof org.retention_days === "number" ? org.retention_days : 365,
    updatedAt: org.updated_at,
  }
}

function neonFailure(error: unknown) {
  if (error instanceof StorageError) {
    if (error.status === 401) return jsonNoStore({ error: "Unauthorized" }, 401)
    if (error.status === 403 || error.status === 404) {
      return jsonNoStore({ error: "Organization not found or access denied" }, 404)
    }
    if (error.message === "SSO_PROVIDER_REQUIRED") {
      return jsonNoStore({ error: "Configure ssoProviderDomain or ssoIdpMetadataUrl before enforcing SSO" }, 400)
    }
    if (error.status === 400) return jsonNoStore({ error: "Invalid governance configuration" }, 400)
  }
  return jsonNoStore({ error: "Workspace store unavailable", error_code: "NEON_UNAVAILABLE" }, 503)
}

async function neonGet(request: NextRequest) {
  try {
    const { user } = await signedIn(request)
    const orgId = new URL(request.url).searchParams.get("orgId") ?? ""
    if (!UUID_RE.test(orgId)) return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
    const actor = await principal(null, user.id, orgId)
    return jsonNoStore({ ok: true, governance: governanceView(await neonOrganization(actor, orgId)) })
  } catch (error) {
    return neonFailure(error)
  }
}

async function neonPatch(request: NextRequest) {
  try {
    const { user } = await signedIn(request)
    const rawText = await request.text()
    if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) return jsonNoStore({ error: "Payload too large" }, 413)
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
    const { orgId, ssoEnforced, ssoProviderDomain, ssoIdpMetadataUrl, retentionDays } = parsed.data
    const actor = await principal(null, user.id, orgId, true)
    const role = actor.memberships[orgId.toLowerCase()]
    if (role !== "owner" && role !== "admin") {
      return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
    }
    const updated = await neonUpdateGovernance(actor, orgId, {
      sso_enforced: ssoEnforced,
      sso_provider_domain: ssoProviderDomain === undefined ? undefined : ssoProviderDomain?.toLowerCase() ?? null,
      sso_idp_metadata_url: ssoIdpMetadataUrl,
      retention_days: retentionDays,
    }, (org) => ({
      event_type: "org.governance_updated",
      resource_type: "organization",
      resource_id: org.id,
      governance_tier: 2,
      summary: `Updated SSO/retention settings (sso_enforced=${Boolean(org.sso_enforced)}, retention_days=${org.retention_days})`,
    }))
    return jsonNoStore({ ok: true, governance: governanceView(updated) })
  } catch (error) {
    return neonFailure(error)
  }
}

export async function GET(request: NextRequest) {
  if (identityBackend() === "neon") return neonGet(request)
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

  const { data: org, error } = await supabase
    .from("organizations")
    .select(
      "id, slug, name, plan_tier, sso_enforced, sso_provider_domain, sso_idp_metadata_url, retention_days, updated_at",
    )
    .eq("id", orgId)
    .single()

  if (error || !org) {
    return jsonNoStore({ error: "Organization not found or access denied" }, 404)
  }

  return jsonNoStore({
    ok: true,
    governance: {
      orgId: org.id,
      slug: org.slug,
      name: org.name,
      planTier: org.plan_tier,
      ssoEnforced: Boolean(org.sso_enforced),
      ssoProviderDomain: org.sso_provider_domain ?? null,
      ssoIdpMetadataUrl: org.sso_idp_metadata_url ?? null,
      retentionDays: typeof org.retention_days === "number" ? org.retention_days : 365,
      updatedAt: org.updated_at,
    },
  })
}

export async function PATCH(request: NextRequest) {
  if (identityBackend() === "neon") return neonPatch(request)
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

  const parsed = GovernancePatchSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid governance configuration", details: parsed.error.flatten() }, 400)
  }

  const { orgId, ssoEnforced, ssoProviderDomain, ssoIdpMetadataUrl, retentionDays } = parsed.data

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: organization owner or admin role required" }, 403)
  }

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (ssoEnforced !== undefined) updates.sso_enforced = ssoEnforced
  if (ssoProviderDomain !== undefined) updates.sso_provider_domain = ssoProviderDomain
  if (ssoIdpMetadataUrl !== undefined) updates.sso_idp_metadata_url = ssoIdpMetadataUrl
  if (retentionDays !== undefined) updates.retention_days = retentionDays

  if (ssoEnforced === true && !ssoProviderDomain && !ssoIdpMetadataUrl) {
    const { data: existing } = await supabase
      .from("organizations")
      .select("sso_provider_domain, sso_idp_metadata_url")
      .eq("id", orgId)
      .single()
    if (!existing?.sso_provider_domain && !existing?.sso_idp_metadata_url) {
      return jsonNoStore(
        { error: "Configure ssoProviderDomain or ssoIdpMetadataUrl before enforcing SSO" },
        400,
      )
    }
  }

  const { data: updated, error: updateErr } = await supabase
    .from("organizations")
    .update(updates)
    .eq("id", orgId)
    .select(
      "id, slug, name, plan_tier, sso_enforced, sso_provider_domain, sso_idp_metadata_url, retention_days, updated_at",
    )
    .single()

  if (updateErr || !updated) {
    return jsonNoStore({ error: "Failed to update organization governance", detail: updateErr?.message }, 403)
  }

  await supabase.from("org_audit_logs").insert({
    org_id: orgId,
    actor_id: user.id,
    event_type: "org.governance_updated",
    resource_type: "organization",
    resource_id: orgId,
    governance_tier: 2,
    summary: `Updated SSO/retention settings (sso_enforced=${Boolean(updated.sso_enforced)}, retention_days=${updated.retention_days})`,
  })

  return jsonNoStore({
    ok: true,
    governance: {
      orgId: updated.id,
      slug: updated.slug,
      name: updated.name,
      planTier: updated.plan_tier,
      ssoEnforced: Boolean(updated.sso_enforced),
      ssoProviderDomain: updated.sso_provider_domain ?? null,
      ssoIdpMetadataUrl: updated.sso_idp_metadata_url ?? null,
      retentionDays: updated.retention_days,
      updatedAt: updated.updated_at,
    },
  })
}

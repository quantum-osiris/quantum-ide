import { NextResponse, type NextRequest } from "next/server"
import { createClient } from "@supabase/supabase-js"
import { z } from "zod"
import { extractEmailDomain } from "@/lib/osiris/onboarding"
import { identityBackend } from "@/lib/neon/identity"
import { neonSsoPolicyForDomain } from "@/lib/neon/orgs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 2_048
const NO_STORE = { "Cache-Control": "no-store" }

const LookupSchema = z.object({
  email: z.string().email().max(254),
})

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function getServiceSupabase() {
  const url =
    process.env.OSIRIS_WORKSPACE_SUPABASE_URL?.trim() ??
    process.env.SUPABASE_URL?.trim() ??
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SECRET_KEY?.trim() ?? process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}

/**
 * Checks whether an email domain belongs to an organization with `sso_enforced = true`.
 * Returns ONLY `{ ssoEnforced, domain }` — never leaks org IDs, names, or member data.
 */
export async function POST(request: NextRequest) {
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

  const parsed = LookupSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Valid email address is required" }, 400)
  }

  const domain = extractEmailDomain(parsed.data.email)
  if (!domain) {
    return jsonNoStore({ ssoEnforced: false })
  }

  if (identityBackend() === "neon") {
    const policy = await neonSsoPolicyForDomain(domain).catch(() => null)
    return policy?.sso_enforced && typeof policy.sso_provider_domain === "string"
      ? jsonNoStore({ ssoEnforced: true, domain: policy.sso_provider_domain.toLowerCase() })
      : jsonNoStore({ ssoEnforced: false })
  }

  const svc = getServiceSupabase()
  if (!svc) {
    return jsonNoStore({ ssoEnforced: false })
  }

  const { data } = await svc
    .from("organizations")
    .select("sso_enforced, sso_provider_domain")
    .eq("sso_enforced", true)
    .ilike("sso_provider_domain", domain)
    .limit(1)
    .maybeSingle()

  if (data?.sso_enforced && typeof data.sso_provider_domain === "string") {
    return jsonNoStore({
      ssoEnforced: true,
      domain: data.sso_provider_domain.toLowerCase(),
    })
  }

  return jsonNoStore({ ssoEnforced: false })
}

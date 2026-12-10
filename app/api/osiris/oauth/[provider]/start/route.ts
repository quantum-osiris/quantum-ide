import { randomBytes } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { sharedCookieDomain } from "@/lib/osiris-hosted-workspace/config"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  OAUTH_PROVIDERS,
  isOAuthProvider,
  oauthCookieName,
  resolveCanonicalOAuthOrigin,
  resolveOAuthClientCredentials,
} from "@/lib/osiris/oauth-providers"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

function redirectToConfigurationError(request: NextRequest, provider: "github" | "zenodo") {
  const incoming = new URL(request.url)
  const target = new URL("/ide-platform/integrations", resolveCanonicalOAuthOrigin(incoming))
  target.searchParams.set("error", `${provider}_unconfigured`)
  const response = NextResponse.redirect(target)
  response.headers.set("Cache-Control", "no-store")
  return response
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  const { provider } = await context.params
  if (!isOAuthProvider(provider)) {
    return NextResponse.json({ error: "Unsupported OAuth provider" }, { status: 400, headers: NO_STORE })
  }

  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return NextResponse.json(
      { error: "OSIRIS workspace store is not configured on this deployment." },
      { status: 503, headers: NO_STORE },
    )
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE })
  }

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return NextResponse.json({ error: "Valid orgId UUID is required" }, { status: 400, headers: NO_STORE })
  }

  // Only org owners or admins may bind OAuth accounts for the organization.
  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return NextResponse.json(
      { error: "Forbidden: organization owner or admin role is required" },
      { status: 403, headers: NO_STORE },
    )
  }

  const cfg = OAUTH_PROVIDERS[provider]
  const resolvedCreds = resolveOAuthClientCredentials(provider, process.env)
  const clientId = process.env[cfg.clientIdEnv]?.trim() || resolvedCreds.clientId
  const clientSecret = process.env[cfg.clientSecretEnv]?.trim() || resolvedCreds.clientSecret
  if (!clientId || !clientSecret) return redirectToConfigurationError(request, provider)

  const state = randomBytes(24).toString("hex")
  const canonicalOrigin = resolveCanonicalOAuthOrigin(url)
  const redirectUri = `${canonicalOrigin}/api/osiris/oauth/${provider}/callback`
  const cookieDomain = sharedCookieDomain(url.hostname)

  const authUrl = new URL(cfg.authorizeUrl)
  authUrl.searchParams.set("client_id", clientId)
  authUrl.searchParams.set("redirect_uri", redirectUri)
  authUrl.searchParams.set("scope", cfg.scopes)
  authUrl.searchParams.set("response_type", "code")
  authUrl.searchParams.set("state", state)

  const res = NextResponse.redirect(authUrl.toString())
  res.headers.set("Cache-Control", "no-store")
  res.cookies.set(
    oauthCookieName(provider),
    JSON.stringify({ state, orgId, userId: user.id, provider, redirectUri }),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 600,
      path: "/",
      ...(cookieDomain ? { domain: cookieDomain } : {}),
    },
  )
  return res
}

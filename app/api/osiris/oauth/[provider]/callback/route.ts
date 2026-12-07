import { NextResponse, type NextRequest } from "next/server"
import { sharedCookieDomain } from "@/lib/osiris-hosted-workspace/config"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  OAUTH_PROVIDERS,
  OSIRIS_HTTP_USER_AGENT,
  encryptTenantSecret,
  isOAuthProvider,
  normalizeOAuthErrorCode,
  oauthCookieName,
  resolveCanonicalOAuthOrigin,
  resolveOAuthClientCredentials,
  type OAuthErrorCode,
  type OAuthProvider,
} from "@/lib/osiris/oauth-providers"
import { constantTimeEqualString } from "@/lib/osiris/vault-crypto"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function clearOAuthStateCookie(res: NextResponse, provider: OAuthProvider, hostname: string) {
  res.cookies.delete(oauthCookieName(provider))
  const cookieDomain = sharedCookieDomain(hostname)
  if (cookieDomain) {
    res.cookies.set(oauthCookieName(provider), "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 0,
      path: "/",
      domain: cookieDomain,
    })
  }
}

function redirectWithError(
  origin: string,
  hostname: string,
  provider: OAuthProvider | null,
  code: OAuthErrorCode,
  upstreamStatus?: number,
) {
  const target = new URL("/ide-platform/integrations", origin)
  target.searchParams.set("error", code)
  const res = NextResponse.redirect(target.toString())
  res.headers.set("Cache-Control", "no-store")
  if (typeof upstreamStatus === "number") {
    res.headers.set("X-OSIRIS-OAuth-Upstream-Status", String(upstreamStatus))
  }
  if (provider) clearOAuthStateCookie(res, provider, hostname)
  return res
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  const { provider } = await context.params
  const url = new URL(request.url)
  const canonicalOrigin = resolveCanonicalOAuthOrigin(url)

  if (!isOAuthProvider(provider)) {
    return redirectWithError(canonicalOrigin, url.hostname, null, "provider_error")
  }

  // Safely map any provider-returned OAuth error parameter (e.g., ?error=access_denied)
  // onto a strictly whitelisted code — never reflect untrusted error_description strings.
  const providerError = url.searchParams.get("error")
  if (providerError) {
    const safeCode = normalizeOAuthErrorCode(providerError) ?? "provider_error"
    return redirectWithError(canonicalOrigin, url.hostname, provider, safeCode)
  }

  const code = url.searchParams.get("code")?.trim() ?? ""
  const state = url.searchParams.get("state")?.trim() ?? ""
  const cookieRaw = request.cookies.get(oauthCookieName(provider))?.value

  if (!code || !state || !cookieRaw) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "oauth_state")
  }

  let saved: {
    state?: unknown
    orgId?: unknown
    userId?: unknown
    provider?: unknown
    redirectUri?: unknown
  }
  try {
    saved = JSON.parse(cookieRaw) as Record<string, unknown>
  } catch {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "oauth_state")
  }

  if (
    typeof saved.state !== "string" ||
    typeof saved.orgId !== "string" ||
    !UUID_RE.test(saved.orgId) ||
    typeof saved.userId !== "string" ||
    saved.provider !== provider
  ) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "oauth_state")
  }

  if (!constantTimeEqualString(state, saved.state)) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "csrf_mismatch")
  }

  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "unauthorized")
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user || user.id !== saved.userId) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "unauthorized")
  }

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", saved.orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "forbidden")
  }

  const cfg = OAUTH_PROVIDERS[provider]
  const resolvedCreds = resolveOAuthClientCredentials(provider, process.env)
  const clientId = process.env[cfg.clientIdEnv]?.trim() || resolvedCreds.clientId
  const clientSecret = process.env[cfg.clientSecretEnv]?.trim() || resolvedCreds.clientSecret
  if (!clientId || !clientSecret) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "token_exchange")
  }

  if (!process.env.OSIRIS_VAULT_MASTER_KEY?.trim()) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "vault_unconfigured")
  }

  const viaAlias = url.searchParams.get("via_alias")
  const aliasOrigin = url.searchParams.get("alias_origin")
  const allowedSavedPrefix =
    typeof saved.redirectUri === "string" &&
    (saved.redirectUri.startsWith(`${canonicalOrigin}/api/`) ||
      saved.redirectUri.startsWith(`${url.origin}/api/`) ||
      saved.redirectUri.startsWith("https://quantumagentlab.com/api/"))

  const redirectUri = allowedSavedPrefix
    ? (saved.redirectUri as string)
    : viaAlias === "integrations" && provider === "zenodo"
      ? aliasOrigin === "apex"
        ? "https://quantumagentlab.com/api/integrations/zenodo/callback"
        : `${canonicalOrigin}/api/integrations/zenodo/callback`
      : `${canonicalOrigin}/api/osiris/oauth/${provider}/callback`

  let tokenRes: Response
  try {
    tokenRes = await fetch(cfg.tokenUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": OSIRIS_HTTP_USER_AGENT,
      },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    })
  } catch {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "token_exchange")
  }

  if (!tokenRes.ok) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "token_exchange", tokenRes.status)
  }

  const tokenData = (await tokenRes.json().catch(() => null)) as {
    access_token?: unknown
    refresh_token?: unknown
    scope?: unknown
    expires_in?: unknown
    error?: unknown
  } | null

  if (!tokenData || typeof tokenData.access_token !== "string" || !tokenData.access_token) {
    const mapped =
      typeof tokenData?.error === "string"
        ? (normalizeOAuthErrorCode(tokenData.error) ?? "missing_token")
        : "missing_token"
    return redirectWithError(canonicalOrigin, url.hostname, provider, mapped)
  }

  let encryptedAccess: { ciphertext: string; fingerprint: string }
  let encryptedRefresh: string | null = null
  try {
    encryptedAccess = encryptTenantSecret(tokenData.access_token)
    if (typeof tokenData.refresh_token === "string" && tokenData.refresh_token) {
      encryptedRefresh = encryptTenantSecret(tokenData.refresh_token).ciphertext
    }
  } catch {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "vault_unconfigured")
  }

  const expiresIn = typeof tokenData.expires_in === "number" ? tokenData.expires_in : null
  const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null

  const { error: upsertErr } = await supabase.from("tenant_provider_secrets").upsert(
    {
      org_id: saved.orgId,
      provider,
      auth_kind: "oauth",
      label: `${cfg.name} OAuth`,
      encrypted_access_token: encryptedAccess.ciphertext,
      encrypted_refresh_token: encryptedRefresh,
      key_fingerprint: encryptedAccess.fingerprint,
      scopes: typeof tokenData.scope === "string" ? tokenData.scope : cfg.scopes,
      expires_at: expiresAt,
      connected_by: user.id,
      updated_at: new Date().toISOString(),
      revoked_at: null,
    },
    { onConflict: "org_id,provider" },
  )

  if (upsertErr) {
    return redirectWithError(canonicalOrigin, url.hostname, provider, "storage_failed")
  }

  const successUrl = new URL("/ide-platform/integrations", canonicalOrigin)
  successUrl.searchParams.set("connected", provider)
  const res = NextResponse.redirect(successUrl.toString())
  res.headers.set("Cache-Control", "no-store")
  clearOAuthStateCookie(res, provider, url.hostname)
  return res
}

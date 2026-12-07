import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  OAUTH_PROVIDERS,
  encryptTenantSecret,
  isOAuthProvider,
  normalizeOAuthErrorCode,
  oauthCookieName,
  resolveOAuthClientCredentials,
  type OAuthErrorCode,
  type OAuthProvider,
} from "@/lib/osiris/oauth-providers"
import { constantTimeEqualString } from "@/lib/osiris/vault-crypto"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function redirectWithError(origin: string, provider: OAuthProvider | null, code: OAuthErrorCode) {
  const target = new URL("/ide-platform/integrations", origin)
  target.searchParams.set("error", code)
  const res = NextResponse.redirect(target.toString())
  res.headers.set("Cache-Control", "no-store")
  if (provider) res.cookies.delete(oauthCookieName(provider))
  return res
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
) {
  const { provider } = await context.params
  const url = new URL(request.url)

  if (!isOAuthProvider(provider)) {
    return redirectWithError(url.origin, null, "provider_error")
  }

  // Safely map any provider-returned OAuth error parameter (e.g., ?error=access_denied)
  // onto a strictly whitelisted code — never reflect untrusted error_description strings.
  const providerError = url.searchParams.get("error")
  if (providerError) {
    const safeCode = normalizeOAuthErrorCode(providerError) ?? "provider_error"
    return redirectWithError(url.origin, provider, safeCode)
  }

  const code = url.searchParams.get("code")?.trim() ?? ""
  const state = url.searchParams.get("state")?.trim() ?? ""
  const cookieRaw = request.cookies.get(oauthCookieName(provider))?.value

  if (!code || !state || !cookieRaw) {
    return redirectWithError(url.origin, provider, "oauth_state")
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
    return redirectWithError(url.origin, provider, "oauth_state")
  }

  if (
    typeof saved.state !== "string" ||
    typeof saved.orgId !== "string" ||
    !UUID_RE.test(saved.orgId) ||
    typeof saved.userId !== "string" ||
    saved.provider !== provider
  ) {
    return redirectWithError(url.origin, provider, "oauth_state")
  }

  if (!constantTimeEqualString(state, saved.state)) {
    return redirectWithError(url.origin, provider, "csrf_mismatch")
  }

  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return redirectWithError(url.origin, provider, "unauthorized")
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user || user.id !== saved.userId) {
    return redirectWithError(url.origin, provider, "unauthorized")
  }

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", saved.orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin"].includes(membership.role)) {
    return redirectWithError(url.origin, provider, "forbidden")
  }

  const cfg = OAUTH_PROVIDERS[provider]
  const resolvedCreds = resolveOAuthClientCredentials(provider, process.env)
  const clientId = process.env[cfg.clientIdEnv]?.trim() || resolvedCreds.clientId
  const clientSecret = process.env[cfg.clientSecretEnv]?.trim() || resolvedCreds.clientSecret
  if (!clientId || !clientSecret) {
    return redirectWithError(url.origin, provider, "token_exchange")
  }

  if (!process.env.OSIRIS_VAULT_MASTER_KEY?.trim()) {
    return redirectWithError(url.origin, provider, "vault_unconfigured")
  }

  const viaAlias = url.searchParams.get("via_alias")
  const redirectUri =
    typeof saved.redirectUri === "string" && saved.redirectUri.startsWith(`${url.origin}/api/`)
      ? saved.redirectUri
      : viaAlias === "integrations" && provider === "zenodo"
        ? `${url.origin}/api/integrations/zenodo/callback`
        : `${url.origin}/api/osiris/oauth/${provider}/callback`

  let tokenRes: Response
  try {
    tokenRes = await fetch(cfg.tokenUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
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
    return redirectWithError(url.origin, provider, "token_exchange")
  }

  if (!tokenRes.ok) {
    return redirectWithError(url.origin, provider, "token_exchange")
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
    return redirectWithError(url.origin, provider, mapped)
  }

  let encryptedAccess: { ciphertext: string; fingerprint: string }
  let encryptedRefresh: string | null = null
  try {
    encryptedAccess = encryptTenantSecret(tokenData.access_token)
    if (typeof tokenData.refresh_token === "string" && tokenData.refresh_token) {
      encryptedRefresh = encryptTenantSecret(tokenData.refresh_token).ciphertext
    }
  } catch {
    return redirectWithError(url.origin, provider, "vault_unconfigured")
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
    return redirectWithError(url.origin, provider, "storage_failed")
  }

  const successUrl = new URL("/ide-platform/integrations", url.origin)
  successUrl.searchParams.set("connected", provider)
  const res = NextResponse.redirect(successUrl.toString())
  res.headers.set("Cache-Control", "no-store")
  res.cookies.delete(oauthCookieName(provider))
  return res
}

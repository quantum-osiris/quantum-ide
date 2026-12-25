/**
 * Enterprise SAML/SSO Session Enforcement Guard (Sprint 7 / S7-03).
 *
 * Inspects Supabase JWT `amr` (Authentication Methods Reference) claims against
 * `organizations.sso_enforced` so organizations that require SAML/SSO block
 * password-only sessions on sensitive admin/QPU/audit endpoints.
 *
 * Strictly erasable TypeScript so `node --test` and Next.js routes can import it directly.
 */

export interface OrgSsoPolicy {
  ssoEnforced: boolean
  ssoProviderDomain: string | null
  ssoIdpMetadataUrl: string | null
}

export interface SsoEnforcementRejection {
  status: 403
  error_code: "SSO_REQUIRED"
  error: string
  ssoProviderDomain: string | null
  ssoIdpMetadataUrl: string | null
}

const SSO_AMR_METHODS = new Set(["sso", "sso/saml", "saml", "oidc"])

/** Decodes JWT payload claims safely (without trusting unverified signature; Supabase auth already verified the session). */
export function extractJwtAmrMethods(accessToken: string | null | undefined): string[] {
  if (!accessToken || typeof accessToken !== "string") return []
  const parts = accessToken.split(".")
  if (parts.length !== 3 || !parts[1]) return []
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      amr?: Array<string | { method?: string }>
    }
    if (!Array.isArray(payload.amr)) return []
    return payload.amr
      .map((entry) => (typeof entry === "string" ? entry : typeof entry?.method === "string" ? entry.method : ""))
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean)
  } catch {
    return []
  }
}

export function evaluateSsoSessionPolicy(
  policy: OrgSsoPolicy,
  amrMethods: readonly string[],
): { allowed: true } | { allowed: false; rejection: SsoEnforcementRejection } {
  if (!policy.ssoEnforced) {
    return { allowed: true }
  }

  const authenticatedViaSso = amrMethods.some((m) => SSO_AMR_METHODS.has(m.toLowerCase()))
  if (authenticatedViaSso) {
    return { allowed: true }
  }

  return {
    allowed: false,
    rejection: {
      status: 403,
      error_code: "SSO_REQUIRED",
      error: policy.ssoProviderDomain
        ? `Organization enforces SAML/SSO (${policy.ssoProviderDomain}). Sign in through your corporate identity provider.`
        : "Organization enforces SAML/SSO. Password-only sessions are not permitted.",
      ssoProviderDomain: policy.ssoProviderDomain,
      ssoIdpMetadataUrl: policy.ssoIdpMetadataUrl,
    },
  }
}

interface SsoCheckClient {
  auth: {
    getSession(): Promise<{ data: { session: { access_token?: string } | null } }>
  }
  from(table: string): {
    select(cols: string): {
      eq(col: string, val: string): {
        single(): Promise<{
          data: {
            sso_enforced?: boolean | null
            sso_provider_domain?: string | null
            sso_idp_metadata_url?: string | null
          } | null
        }>
      }
    }
  }
}

/**
 * Runtime enforcement helper for sensitive organization routes.
 * Returns `null` when allowed, or a structured `403 SSO_REQUIRED` payload when blocked.
 */
export async function enforceOrgSsoSession(
  supabase: unknown,
  orgId: string,
): Promise<SsoEnforcementRejection | null> {
  const client = supabase as SsoCheckClient
  const [{ data: org }, { data: sessionData }] = await Promise.all([
    client
      .from("organizations")
      .select("sso_enforced, sso_provider_domain, sso_idp_metadata_url")
      .eq("id", orgId)
      .single(),
    client.auth.getSession(),
  ])

  if (!org || !org.sso_enforced) return null

  const amr = extractJwtAmrMethods(sessionData.session?.access_token)
  const check = evaluateSsoSessionPolicy(
    {
      ssoEnforced: Boolean(org.sso_enforced),
      ssoProviderDomain: org.sso_provider_domain ?? null,
      ssoIdpMetadataUrl: org.sso_idp_metadata_url ?? null,
    },
    amr,
  )
  return check.allowed ? null : check.rejection
}

/**
 * The same guard for Neon identity. Neon Auth sessions come from an emailed
 * code, never from a SAML or OIDC provider, so an organization that enforces
 * SSO refuses them until an SSO provider is connected. Fails closed.
 */
export function enforceOrgSsoPolicy(policy: OrgSsoPolicy): SsoEnforcementRejection | null {
  const check = evaluateSsoSessionPolicy(policy, [])
  return check.allowed ? null : check.rejection
}

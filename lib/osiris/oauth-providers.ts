/**
 * OAuth 2.0 & BYOK provider catalog, safe callback error normalization, and
 * tenant secret lookup helpers (Sprint 2 / S2-01).
 *
 * Uses only erasable TypeScript so `node --test` and Next.js can import it directly.
 */
import { decryptSecret, encryptSecret, secretFingerprint } from "./vault-crypto.ts"

export const OSIRIS_HTTP_USER_AGENT = "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)"

export type OAuthProvider = "github" | "zenodo"
export type VaultProvider =
  | "github"
  | "zenodo"
  | "ibm_quantum"
  | "ionq"
  | "aws_braket"
  // Retained only so previously stored keys can still be listed and revoked; not offered in the UI.
  | "quantinuum_nexus"
  | "bluequbit"
  | "openai"
  | "anthropic"
  | "mistral"
  | "google"

export const OAUTH_PROVIDER_IDS: readonly OAuthProvider[] = ["github", "zenodo"] as const
export const VAULT_PROVIDER_IDS: readonly VaultProvider[] = [
  "github",
  "zenodo",
  "ibm_quantum",
  "ionq",
  "aws_braket",
  "quantinuum_nexus",
  "bluequbit",
  "openai",
  "anthropic",
  "mistral",
  "google",
] as const

export const OAUTH_PROVIDERS: Record<
  OAuthProvider,
  {
    name: string
    authorizeUrl: string
    tokenUrl: string
    clientIdEnv: string
    clientSecretEnv: string
    scopes: string
  }
> = {
  github: {
    name: "GitHub",
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    clientIdEnv: "GITHUB_OAUTH_CLIENT_ID",
    clientSecretEnv: "GITHUB_OAUTH_CLIENT_SECRET",
    scopes: "repo read:user",
  },
  zenodo: {
    name: "Zenodo",
    authorizeUrl: "https://zenodo.org/oauth/authorize",
    tokenUrl: "https://zenodo.org/oauth/token",
    clientIdEnv: "ZENODO_OAUTH_CLIENT_ID",
    clientSecretEnv: "ZENODO_OAUTH_CLIENT_SECRET",
    scopes: "deposit:write deposit:actions user:email",
  },
}

/**
 * Resolves OAuth client credentials with seamless fallback between canonical
 * `*_OAUTH_CLIENT_*` and standard `*_CLIENT_*` environment variable names.
 */
export function resolveOAuthClientCredentials(
  provider: OAuthProvider,
  env: Record<string, string | undefined> = process.env,
): { clientId: string; clientSecret: string } {
  const cfg = OAUTH_PROVIDERS[provider]
  const fallbackId = provider === "zenodo" ? env.ZENODO_CLIENT_ID : env.GITHUB_CLIENT_ID
  const fallbackSecret = provider === "zenodo" ? env.ZENODO_CLIENT_SECRET : env.GITHUB_CLIENT_SECRET
  return {
    clientId: (env[cfg.clientIdEnv]?.trim() || fallbackId?.trim() || ""),
    clientSecret: (env[cfg.clientSecretEnv]?.trim() || fallbackSecret?.trim() || ""),
  }
}

/** Whitelisted OAuth callback error codes -> safe static UI copy (never reflects untrusted input). */
export const OAUTH_ERROR_MESSAGES = {
  github_unconfigured: "GitHub OAuth sign-in is not configured on this deployment. Paste a GitHub Personal Access Token directly in the GitHub card below, or configure GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET.",
  zenodo_unconfigured: "Zenodo OAuth sign-in is not configured on this deployment. Paste your Zenodo Personal Access Token directly in the Zenodo card below, or configure ZENODO_OAUTH_CLIENT_ID and ZENODO_OAUTH_CLIENT_SECRET.",
  access_denied: "Authorization was cancelled or denied at the identity provider.",
  oauth_state: "Missing or expired OAuth state. Please start the connection flow again.",
  csrf_mismatch: "OAuth CSRF verification failed. No credentials were saved.",
  unauthorized: "Sign in to your OSIRIS workspace before connecting an external account.",
  forbidden: "Only organization owners or admins can connect external OAuth accounts.",
  token_exchange: "Provider token exchange failed. Verify OAuth client credentials and try again.",
  missing_token: "Provider response did not include an access token.",
  vault_unconfigured: "Tenant vault master key (OSIRIS_VAULT_MASTER_KEY) is not configured on this server.",
  storage_failed: "Encrypted token could not be saved to the tenant vault.",
  provider_error: "The external identity provider returned an error during sign-in.",
} as const

export type OAuthErrorCode = keyof typeof OAUTH_ERROR_MESSAGES

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return value === "github" || value === "zenodo"
}

export function isVaultProvider(value: unknown): value is VaultProvider {
  return typeof value === "string" && (VAULT_PROVIDER_IDS as readonly string[]).includes(value)
}

/**
 * Maps any external provider `error` query parameter or internal error code onto a
 * strictly whitelisted `OAuthErrorCode` so untrusted strings are never reflected.
 */
export function normalizeOAuthErrorCode(raw?: string | null): OAuthErrorCode | null {
  if (!raw || typeof raw !== "string") return null
  const key = raw.trim().toLowerCase()
  if (Object.prototype.hasOwnProperty.call(OAUTH_ERROR_MESSAGES, key)) {
    return key as OAuthErrorCode
  }
  return "provider_error"
}

export function normalizeOAuthConnected(raw?: string | null): OAuthProvider | null {
  if (!raw || typeof raw !== "string") return null
  const key = raw.trim().toLowerCase()
  return isOAuthProvider(key) ? key : null
}

/**
 * Normalizes bare apex `https://quantumagentlab.com` onto canonical `https://www.quantumagentlab.com`
 * so OAuth `redirect_uri` values always match registered `www` callback allowlists while leaving
 * `localhost` and preview deployments untouched.
 */
export function resolveCanonicalOAuthOrigin(url: URL): string {
  if (url.hostname.toLowerCase() === "quantumagentlab.com") {
    return "https://www.quantumagentlab.com"
  }
  return url.origin
}

export function oauthCookieName(provider: OAuthProvider): string {
  return `osiris_oauth_${provider}`
}

export function encryptTenantSecret(plaintext: string): { ciphertext: string; fingerprint: string } {
  return {
    ciphertext: encryptSecret(plaintext, process.env.OSIRIS_VAULT_MASTER_KEY),
    fingerprint: secretFingerprint(plaintext),
  }
}

export function decryptTenantSecret(ciphertext: string): string {
  return decryptSecret(ciphertext, process.env.OSIRIS_VAULT_MASTER_KEY)
}

interface SecretLookupClient {
  from(table: string): {
    select(cols: string): {
      eq(col: string, val: string): {
        eq(col: string, val: string): {
          is(col: string, val: null): {
            maybeSingle(): Promise<{
              data: { encrypted_access_token?: string | null; expires_at?: string | null } | null
              error: unknown
            }>
          }
        }
      }
    }
  }
}

/**
 * Resolves a decrypted tenant OAuth/BYOK token from `public.tenant_provider_secrets`
 * under the caller's RLS session, returning `undefined` cleanly if unset, expired,
 * or if the vault master key is unconfigured.
 */
export async function resolveTenantProviderToken(
  supabase: unknown,
  orgId: string,
  provider: VaultProvider,
  fallbackEnvToken?: string,
): Promise<string | undefined> {
  try {
    const client = supabase as SecretLookupClient
    const { data, error } = await client
      .from("tenant_provider_secrets")
      .select("encrypted_access_token, expires_at")
      .eq("org_id", orgId)
      .eq("provider", provider)
      .is("revoked_at", null)
      .maybeSingle()

    if (!error && data?.encrypted_access_token) {
      const expired =
        typeof data.expires_at === "string" && Number.isFinite(Date.parse(data.expires_at))
          ? Date.parse(data.expires_at) <= Date.now()
          : false
      if (!expired) {
        return decryptTenantSecret(data.encrypted_access_token)
      }
    }
  } catch {
    /* fail soft to optional fallback env token for public read APIs */
  }
  const envVal = fallbackEnvToken?.trim()
  return envVal || undefined
}

/**
 * OAuth 2.0 & BYOK provider catalog, safe callback error normalization, and
 * tenant secret lookup helpers (Sprint 2 / S2-01).
 *
 * Uses only erasable TypeScript so `node --test` and Next.js can import it directly.
 */
import { decryptSecret, encryptSecret, secretFingerprint } from "./vault-crypto.ts"

export const OSIRIS_HTTP_USER_AGENT = "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)"

export type OAuthProvider = "github" | "zenodo"

export const OAUTH_PROVIDER_IDS: readonly OAuthProvider[] = ["github", "zenodo"] as const
export const VAULT_PROVIDER_IDS = [
  "github",
  "zenodo",
  "ibm_quantum",
  "ionq",
  "aws_braket",
  "bluequbit",
  "openai",
  "anthropic",
  "mistral",
  "google",
] as const
export type VaultProvider = (typeof VAULT_PROVIDER_IDS)[number]

// Existing rows can be revoked without making their credentials usable.
export const RETIRED_VAULT_PROVIDER = "quantinuum_nexus"
export type RetiredVaultProvider = typeof RETIRED_VAULT_PROVIDER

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

export { OAUTH_ERROR_MESSAGES, normalizeOAuthErrorCode, normalizeOAuthConnected, isOAuthProvider, type OAuthErrorCode } from "./oauth-display.ts"

export function isVaultProvider(value: unknown): value is VaultProvider {
  return typeof value === "string" && (VAULT_PROVIDER_IDS as readonly string[]).includes(value)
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
  // Reject legacy rows and untyped callers before lookup, decryption or fallback.
  if (!isVaultProvider(provider)) return undefined
  try {
    // Either a Supabase client (RLS session) or a VaultStore from lib/osiris/vault-store.
    const store = supabase as { secret?: (org: string, p: string) => Promise<{ encrypted_access_token: string; expires_at: string | null } | null> }
    const { data, error } = typeof store.secret === "function"
      ? { data: await store.secret(orgId, provider), error: null }
      : await (supabase as SecretLookupClient)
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

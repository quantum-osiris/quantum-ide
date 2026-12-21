import type { OAuthProvider } from "./oauth-providers.ts"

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

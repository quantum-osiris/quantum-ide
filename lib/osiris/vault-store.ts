import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import { StorageError, type Principal } from "@/lib/neon/database"
import { principal, signedIn, signedInFromRedirect, type SignedIn } from "@/lib/neon/identity"
import { neonOrganization } from "@/lib/neon/orgs"
import {
  vaultDelete, vaultList, vaultPatch, vaultProviders, vaultSecret, vaultUpsert, type CredentialInput, type SealedCredential,
} from "@/lib/neon/runs"
import { enforceOrgSsoPolicy, enforceOrgSsoSession, type SsoEnforcementRejection } from "@/lib/osiris/sso-enforcement"

/**
 * The tenant provider vault behind whichever identity service is active.
 * Routes call these methods and never touch ciphertext beyond decrypting it.
 */
export interface VaultStore {
  userId: string
  /** The first organization the user belongs to, or null. */
  defaultOrg(): Promise<string | null>
  role(orgId: string): Promise<string | null>
  ssoBlocked(orgId: string): Promise<SsoEnforcementRejection | null>
  list(orgId: string): Promise<Record<string, unknown>[]>
  providers(orgId: string, providers: string[]): Promise<Set<string>>
  secret(orgId: string, provider: string): Promise<SealedCredential | null>
  upsert(orgId: string, input: CredentialInput): Promise<Record<string, unknown>>
  remove(orgId: string, provider: string): Promise<void>
  patch(orgId: string, provider: string, change: { label?: string; config?: Record<string, unknown> }): Promise<Record<string, unknown> | null>
}

const SAVED = "id, provider, auth_kind, label, key_fingerprint, config, updated_at"

function supabaseStore(db: SupabaseClient, userId: string): VaultStore {
  return {
    userId,
    async defaultOrg() {
      const { data } = await db.from("organizations").select("id").limit(1).maybeSingle()
      return data?.id ? String(data.id) : null
    },
    async role(orgId) {
      const { data } = await db.from("organization_members").select("role").eq("org_id", orgId).eq("user_id", userId).single()
      return data?.role ? String(data.role) : null
    },
    ssoBlocked: (orgId) => enforceOrgSsoSession(db, orgId),
    async list(orgId) {
      const { data: org } = await db.from("organizations").select("id").eq("id", orgId).single()
      if (!org) throw new StorageError("FORBIDDEN", 403)
      const { data, error } = await db
        .from("tenant_provider_secrets")
        .select("id, provider, auth_kind, label, key_fingerprint, scopes, config, expires_at, updated_at, revoked_at")
        .eq("org_id", orgId)
        .is("revoked_at", null)
      if (error) throw new StorageError("VAULT_UNAVAILABLE", 500)
      return data ?? []
    },
    async providers(orgId, providers) {
      const { data } = await db.from("tenant_provider_secrets").select("provider")
        .eq("org_id", orgId).is("revoked_at", null).in("provider", providers)
      return new Set((data ?? []).map((r: { provider: string }) => r.provider))
    },
    async secret(orgId, provider) {
      const { data, error } = await db
        .from("tenant_provider_secrets")
        .select("encrypted_access_token, encrypted_refresh_token, key_fingerprint, expires_at, auth_kind")
        .eq("org_id", orgId).eq("provider", provider).is("revoked_at", null).maybeSingle()
      return error || !data ? null : (data as SealedCredential)
    },
    async upsert(orgId, input) {
      const { data, error } = await db
        .from("tenant_provider_secrets")
        .upsert({
          org_id: orgId, provider: input.provider, auth_kind: input.auth_kind, label: input.label,
          encrypted_access_token: input.encrypted_access_token, encrypted_refresh_token: input.encrypted_refresh_token ?? null,
          key_fingerprint: input.key_fingerprint, scopes: input.scopes ?? null,
          ...(input.config ? { config: input.config } : {}),
          expires_at: input.expires_at ?? null, connected_by: userId, updated_at: new Date().toISOString(), revoked_at: null,
        }, { onConflict: "org_id,provider" })
        .select(SAVED)
        .single()
      if (error || !data) throw new StorageError("VAULT_WRITE_FAILED", 500)
      return data
    },
    async remove(orgId, provider) {
      const { error } = await db.from("tenant_provider_secrets").delete().eq("org_id", orgId).eq("provider", provider)
      if (error) throw new StorageError("VAULT_WRITE_FAILED", 500)
    },
    async patch(orgId, provider, change) {
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() }
      if (change.label !== undefined) updates.label = change.label
      if (change.config !== undefined) updates.config = change.config
      const { data, error } = await db.from("tenant_provider_secrets").update(updates)
        .eq("org_id", orgId).eq("provider", provider).is("revoked_at", null).select(SAVED).maybeSingle()
      if (error) throw new StorageError("VAULT_WRITE_FAILED", 500)
      return data ?? null
    },
  }
}

function neonStore(userId: string): VaultStore {
  const actors = new Map<string, Promise<Principal>>()
  const actor = (orgId: string) => {
    const key = orgId.toLowerCase()
    if (!actors.has(key)) actors.set(key, principal(null, userId, orgId))
    return actors.get(key)!
  }
  return {
    userId,
    async defaultOrg() {
      try {
        return Object.keys((await principal(null, userId)).memberships)[0] ?? null
      } catch (error) {
        if (error instanceof StorageError && error.status === 403) return null
        throw error
      }
    },
    async role(orgId) {
      try {
        return (await actor(orgId)).memberships[orgId.toLowerCase()] ?? null
      } catch (error) {
        if (error instanceof StorageError && (error.status === 403 || error.status === 400)) return null
        throw error
      }
    },
    async ssoBlocked(orgId) {
      const org = await neonOrganization(await actor(orgId), orgId)
      return enforceOrgSsoPolicy({
        ssoEnforced: org.sso_enforced, ssoProviderDomain: org.sso_provider_domain, ssoIdpMetadataUrl: org.sso_idp_metadata_url,
      })
    },
    list: async (orgId) => vaultList(await actor(orgId), orgId),
    providers: async (orgId, providers) => vaultProviders(await actor(orgId), orgId, providers),
    secret: async (orgId, provider) => vaultSecret(await actor(orgId), orgId, provider),
    upsert: async (orgId, input) => vaultUpsert(await actor(orgId), orgId, input),
    async remove(orgId, provider) {
      await vaultDelete(await actor(orgId), orgId, provider)
    },
    patch: async (orgId, provider, change) => vaultPatch(await actor(orgId), orgId, provider, change),
  }
}

/** Throws StorageError 401 when signed out. */
export async function vaultStore(request: Request, writable = false): Promise<VaultStore> {
  return storeFor(await signedIn(request, writable))
}

/** For the OAuth callback only, after its state cookie has been verified. */
export async function vaultStoreFromRedirect(request: Request): Promise<VaultStore> {
  return storeFor(await signedInFromRedirect(request))
}

function storeFor(auth: SignedIn): VaultStore {
  return auth.via === "neon" ? neonStore(auth.user.id) : supabaseStore(auth.supabase, auth.user.id)
}

export function vaultFailure(error: unknown) {
  const headers = { "Cache-Control": "no-store" }
  if (error instanceof StorageError) {
    if (error.status === 401) return Response.json({ error: "Unauthorized" }, { status: 401, headers })
    if (error.status === 403) return Response.json({ error: "Organization access denied" }, { status: 403, headers })
    if (error.status === 400) return Response.json({ error: "Invalid request", error_code: error.message }, { status: 400, headers })
    if (error.message === "WORKSPACE_UNCONFIGURED") {
      return Response.json({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, { status: 503, headers })
    }
    if (error.status === 500) return Response.json({ error: "Vault operation failed", error_code: error.message }, { status: 500, headers })
  }
  return Response.json({ error: "Workspace store unavailable", error_code: "NEON_UNAVAILABLE" }, { status: 503, headers })
}

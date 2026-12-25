/** Node-only, request-scoped access to the migrated vault. Never cache a row or key. */
import { transact } from "../neon/database.ts"
import { uuid, type HorusIdentity } from "../neon/horus-access.ts"
import { decryptSecret } from "../osiris/vault-crypto.ts"

type Env = Record<string, string | undefined>
type Provider = "ibm_quantum" | "bluequbit"
export type VaultKey = (provider: Provider) => string | undefined
export type BackendVault = (id: HorusIdentity, env: Env) => Promise<VaultKey>
const missing: VaultKey = () => undefined

export async function backendVault(id: HorusIdentity, env: Env, transaction = transact): Promise<VaultKey> {
  const master = env.OSIRIS_VAULT_MASTER_KEY?.trim()
  if (typeof window !== "undefined" || !master || !/^[a-f0-9]{64}$/i.test(master)
      || !uuid(id.owner) || !uuid(id.orgId) || !uuid(id.workspaceId)
      || (id.role !== "admin" && id.role !== "owner") || id.actor.userId !== id.owner
      || id.actor.memberships[id.orgId] !== id.role || id.owner !== env.HORUS_VAULT_OWNER_ID
      || id.orgId !== env.HORUS_BACKEND_ORG_ID || id.workspaceId !== env.HORUS_BACKEND_WORKSPACE_ID) return missing

  // The function independently checks live membership and revocation for qal.actor().
  const { rows } = await transaction(id.actor, tx => tx.query(
    "select * from qal.horus_backend_credentials($1::uuid,$2::uuid)", [id.orgId, id.workspaceId],
  ))
  if (rows.length > 2) return missing
  const encrypted = new Map<Provider, string>()
  for (const { provider, encrypted_access_token: token } of rows) {
    if ((provider !== "ibm_quantum" && provider !== "bluequbit") || encrypted.has(provider)) return missing
    if (provider === "bluequbit" && env.HORUS_BLUEQUBIT_OWNER_ID !== id.owner) continue
    if (typeof token === "string" && token.length <= 8300 && token.startsWith("v1:")) encrypted.set(provider, token)
    else return missing
  }
  // Decrypt only the requested provider. The reader is never stored or returned over HTTP.
  return provider => {
    const token = encrypted.get(provider)
    if (!token) return
    try {
      const key = decryptSecret(token, master)
      if (/^[!-~]{8,4096}$/.test(key) && !key.startsWith("{") && !key.startsWith("[")) return key
    } catch { /* Treat an unreadable record as unavailable. */ }
  }
}

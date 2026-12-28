/** Metadata only. A review digest is neither a grant nor an execution receipt. */
import { exact, horusBody, horusError, horusJson, record, requireHorusOrigin, uuid,
  type HorusIdentity, type HorusScope } from "../neon/horus-access.ts"
import { ACTIVE_IBM_BACKENDS } from "../osiris/providers/ibm-ionq.ts"
import { jcsSha256Hex, parseJsonStrict } from "../osiris/jcs.ts"
import { limitedJson } from "./limited-json.ts"
import type { BackendVault, VaultKey } from "./backend-vault.ts"

const catalog = [
  { id: "ibm_quantum", name: "IBM Quantum", credentialScope: "organization", targets: ACTIVE_IBM_BACKENDS },
  { id: "bluequbit", name: "BlueQubit", credentialScope: "personal", targets: ["cpu"] },
  // The provider's dynamic backend classes are discovered only on request.
  { id: "open_quantum", name: "Open Quantum", credentialScope: "personal", targets: [] },
] as const
type Provider = typeof catalog[number]["id"]
type Env = Record<string, string | undefined>
type Identity = (request: Request, options: HorusScope) => Promise<HorusIdentity>
type Probe = { url: string, headers: Record<string, string> } | { clientId: string, secret: string }
  | { apiKey: string, crn?: string }
const admin = (id: HorusIdentity) => id.role === "admin" || id.role === "owner"
const canReview = (id: HorusIdentity) => admin(id) || id.role === "operator"
const ibmCrn = /^crn:v1:bluemix:public:quantum-computing:(us-east|eu-de):a\/[a-zA-Z0-9-]+:[a-zA-Z0-9-]+::$/
const workspace = ({ owner, orgId, workspaceId }: HorusIdentity) =>
  ({ kind: "workspace" as const, owner, orgId, workspaceId })

/** Read server variables only. Never load a supplied path or combine two credential sources. */
export function openQuantumKey(env: Env) {
  let clientId: unknown = env.OPENQUANTUM_CLIENT_ID, secret: unknown = env.OPENQUANTUM_CLIENT_SECRET
  if (clientId === undefined && secret === undefined) {
    const raw = env.OPENQUANTUM_SDK_KEY_JSON
    if (!raw || raw.length > 8192) return null
    try {
      const key = parseJsonStrict(raw, { maxBytes: 8192, maxDepth: 2 })
      if (!record(key) || !Object.hasOwn(key, "client_id") || !Object.hasOwn(key, "client_secret") ||
          Object.keys(key).some(k => !["client_id", "client_secret", "created_at", "warning"].includes(k)) ||
          ["created_at", "warning"].some(k => Object.hasOwn(key, k) && typeof key[k] !== "string")) return null
      clientId = key.client_id
      secret = key.client_secret
    } catch { return null }
  }
  if (typeof clientId !== "string" || !clientId.startsWith("s_")
      || (!uuid(clientId.slice(2)) && !/^s_[a-f0-9]{32}$/.test(clientId))
      || typeof secret !== "string" || !/^[!-~]{8,4096}$/.test(secret)) return null
  return { clientId, secret }
}

export function allowed(id: HorusIdentity, provider: Provider, env: Env) {
  if (!admin(id) || !uuid(id.owner) || !uuid(id.orgId) || !uuid(id.workspaceId)
      || id.actor.userId !== id.owner || id.actor.memberships[id.orgId] !== id.role
      || env.HORUS_BACKEND_ORG_ID !== id.orgId || env.HORUS_BACKEND_WORKSPACE_ID !== id.workspaceId) return false
  if (provider === "open_quantum") return env.HORUS_OPENQUANTUM_OWNER_ID === id.owner
  if (env.HORUS_VAULT_OWNER_ID !== undefined && env.HORUS_VAULT_OWNER_ID !== id.owner) return false
  return provider === "ibm_quantum" || (provider === "bluequbit" && env.HORUS_BLUEQUBIT_OWNER_ID === id.owner)
}

function credential(provider: Provider, env: Env, vaultKey?: VaultKey): {
  status: "present" | "missing" | "restricted"
  probe?: Probe
} {
  if (provider === "open_quantum") {
    const probe = openQuantumKey(env)
    return probe ? { status: "present", probe } : { status: "missing" }
  }
  // Vault mode is authoritative. A revoked or unreadable key must never fall
  // back to an environment token, even if the older setting still exists.
  const token = env.HORUS_VAULT_OWNER_ID !== undefined ? vaultKey?.(provider)
    : provider === "bluequbit" ? env.BLUEQUBIT_API_TOKEN : env.IBM_QUANTUM_TOKEN
  if (provider === "bluequbit") {
    if (!token || !/^[!-~]{8,4096}$/.test(token)) return { status: "missing" }
    // Identical metadata check to BlueQubit SDK 0.20.0b1 BackendConnection.__init__.
    return { status: "present", probe: {
      url: "https://app.bluequbit.io/api/v1/jobs?limit=1",
      headers: { Authorization: "SDK " + token, "User-Agent": "BlueQubit SDK 0.20.0b1" },
    } }
  }
  const crn = env.IBM_QUANTUM_CRN
  if (!token || !/^[!-~]{12,4096}$/.test(token) || (crn !== undefined && !ibmCrn.test(crn))) {
    return { status: "missing" }
  }
  return { status: "present", probe: { apiKey: token, crn } }
}

function inventory(id: HorusIdentity, env: Env, key?: VaultKey) {
  return {
    schema: "horus.backends/1", scope: workspace(id), role: id.role,
    executionEnabled: false, hardware: false, connectionChecked: false, canReview: canReview(id),
    providers: catalog.map(item => {
      const status = allowed(id, item.id, env) ? credential(item.id, env, key).status : "restricted"
      return { ...item, status, canCheck: status === "present" && env.HORUS_BACKEND_CHECKS === "1" }
    }),
  }
}

export type BackendInventory = ReturnType<typeof inventory>

const unavailable = () => horusJson({ error: "PROVIDER_UNAVAILABLE" }, 502)

// openquantum-sdk 1.2.3 ClientCredentialsAuth + ManagementClient.list_backend_classes.
// Use only the fixed production realm. Tokens live for one request and are never persisted.
async function openQuantum(probe: { clientId: string, secret: string }, send: typeof fetch) {
  const policy = { cache: "no-store", redirect: "error", credentials: "omit",
    signal: AbortSignal.timeout(10000) } as const
  const token = await send("https://id.openquantum.com/realms/platform/protocol/openid-connect/token", {
    ...policy, method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: probe.clientId, client_secret: probe.secret }),
  })
  if (token.status !== 200 || token.redirected) return unavailable()
  const auth = await limitedJson(token, 32 * 1024)
  if (!record(auth) || typeof auth.access_token !== "string" || !/^[!-~]{8,16384}$/.test(auth.access_token)
      || (auth.token_type !== undefined && (typeof auth.token_type !== "string" || auth.token_type.toLowerCase() !== "bearer"))
      || (auth.expires_in !== undefined && (!Number.isSafeInteger(auth.expires_in) || Number(auth.expires_in) <= 0))) return unavailable()
  const res = await send("https://management.openquantum.com/v1/backends/classes?limit=20", {
    ...policy, method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + auth.access_token },
  })
  if (res.status !== 200 || res.redirected) return unavailable()
  const page = await limitedJson(res, 512 * 1024)
  if (!record(page) || !Array.isArray(page.backend_classes) || page.backend_classes.length > 20) return unavailable()
  const counts = { qpu: 0, simulator: 0, other: 0, onlineAndAccepting: 0 }
  for (const row of page.backend_classes) {
    if (!record(row) || typeof row.type !== "string" || !row.type.trim()) return unavailable()
    const type = row.type.toLowerCase()
    counts[type === "qpu" || type === "simulator" ? type : "other"]++
    if (typeof row.status === "string" && row.status.toLowerCase() === "online" && row.accepting_jobs === true) {
      counts.onlineAndAccepting++
    }
  }
  return horusJson({ provider: "open_quantum", connectionChecked: true, checkedAt: new Date().toISOString(),
    hardware: false, executionEnabled: false, counts, pageLimit: 20 })
}

// IBM IAM API-key grant and Resource Controller list_resource_instances.
// https://cloud.ibm.com/apidocs/resource-controller/resource-controller
// No partial or ambiguous discovery. Forward only an opaque pagination token
// to the fixed controller endpoint, never a URL received from a provider.
async function discoverIbmCrn(apiKey: string, send: typeof fetch, signal: AbortSignal) {
  const policy = { signal, cache: "no-store", redirect: "error", credentials: "omit" } as const
  const iam = await send("https://iam.cloud.ibm.com/identity/token", {
    ...policy, method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ibm:params:oauth:grant-type:apikey", apikey: apiKey }),
  })
  if (iam.status !== 200 || iam.redirected) return
  const auth = await limitedJson(iam, 32 * 1024)
  if (!record(auth) || typeof auth.access_token !== "string" || !/^[!-~]{8,16384}$/.test(auth.access_token)
      || typeof auth.token_type !== "string" || auth.token_type.toLowerCase() !== "bearer"
      || !Number.isSafeInteger(auth.expires_in) || Number(auth.expires_in) <= 0) return
  const endpoint = "https://resource-controller.cloud.ibm.com/v2/resource_instances"
  let query = "?type=service_instance&state=active&limit=25"
  let match: string | undefined
  const cursors = new Set<string>()
  for (let page = 0; page < 4; page++) {
    const response = await send(endpoint + query, {
      ...policy, method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + auth.access_token },
    })
    if (response.status !== 200 || response.redirected) return
    const body = await limitedJson(response, 512 * 1024)
    if (!record(body) || !Array.isArray(body.resources) || body.resources.length > 25
        || body.rows_count !== body.resources.length) return
    for (const resource of body.resources) {
      if (!record(resource) || typeof resource.crn !== "string" || !resource.crn.startsWith("crn:v1:")) return
      if (!resource.crn.startsWith("crn:v1:bluemix:public:quantum-computing:")) continue
      if (resource.state !== "active" || resource.type !== "service_instance"
          || !ibmCrn.test(resource.crn) || match !== undefined) return
      match = resource.crn
    }
    if (body.next_url === null) return match
    if (typeof body.next_url !== "string" || body.next_url.length > 8192) return
    const next = new URL(body.next_url, endpoint)
    const start = next.searchParams.get("start")
    if (next.origin + next.pathname !== endpoint || next.username || next.password || next.hash
        || next.searchParams.getAll("start").length !== 1 || !start || !/^[!-~]{1,4096}$/.test(start)
        || cursors.has(start)) return
    cursors.add(start)
    query = "?" + new URLSearchParams({ start, limit: "25" })
  }
}

const invalid = () => horusJson({ error: "INVALID_REQUEST" }, 400)
const forbidden = () => horusJson({ error: "FORBIDDEN" }, 403)
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)

/** Internal metadata-only check. Call with a freshly verified Neon membership. */
export async function checkBackend(
  id: HorusIdentity, provider: Provider, env: Env, send: typeof fetch = fetch, vault?: BackendVault,
) {
  try {
    if (env.HORUS_BACKEND_CHECKS !== "1" || !allowed(id, provider, env)) return forbidden()
    const key = provider !== "open_quantum" && env.HORUS_VAULT_OWNER_ID !== undefined
      ? await vault?.(id, env) : undefined
    return await probeProvider(provider, env, send, key)
  } catch {
    return unavailable()
  }
}

// Private server transport shared with the opt-in release check. This layer
// has no database or session access. HTTP handlers must use checkBackend.
export async function probeProvider(provider: Provider, env: Env, send: typeof fetch, key?: VaultKey) {
  try {
    if (typeof window !== "undefined" || env.HORUS_BACKEND_CHECKS !== "1"
        || !catalog.some(item => item.id === provider)) return forbidden()
    const { probe } = credential(provider, env, key)
    if (!probe) return forbidden()
    if ("clientId" in probe) return await openQuantum(probe, send)
    const signal = AbortSignal.timeout("apiKey" in probe && !probe.crn ? 15000 : 8000)
    let request
    if ("apiKey" in probe) {
      const crn = probe.crn ?? await discoverIbmCrn(probe.apiKey, send, signal)
      if (!crn) return unavailable()
      // IBM Runtime CloudAuth API-key mode. No user-controlled host or region.
      request = {
        url: crn.includes(":eu-de:") ? "https://eu-de.quantum.cloud.ibm.com/api/v1/backends"
          : "https://quantum.cloud.ibm.com/api/v1/backends",
        headers: { Authorization: "apikey " + probe.apiKey, "Service-CRN": crn, "IBM-API-Version": "2026-04-15" },
      }
    } else request = probe
    const response = await send(request.url, {
      method: "GET", credentials: "omit", redirect: "error", cache: "no-store",
      headers: { Accept: "application/json", ...request.headers }, signal,
    })
    if (response.status !== 200 || response.redirected) return unavailable()
    const body = await limitedJson(response, 512 * 1024)
    if (!record(body)) return unavailable()
    const seen = new Set<string>()
    if (provider === "ibm_quantum") {
      if (!Array.isArray(body.devices)) return unavailable()
      for (const device of body.devices) {
        if (!record(device) || typeof device.name !== "string") return unavailable()
        if (!device.simulator && device.class !== "mock") seen.add(device.name)
      }
    } else if (!Array.isArray(body.data) || body.data.length > 1 || !Number.isSafeInteger(body.total_count)
        || Number(body.total_count) < body.data.length) return unavailable()
    // Never return provider messages, tenant info, circuit contents, or job history.
    return horusJson({
      provider, connectionChecked: true, checkedAt: new Date().toISOString(),
      listedTargets: ACTIVE_IBM_BACKENDS.filter(name => seen.has(name)),
      hardware: false, executionEnabled: false,
    })
  } catch {
    return unavailable()
  }
}

export async function backendRequest(
  request: Request, identity: Identity, env: Env, send: typeof fetch = fetch, vault?: BackendVault,
) {
  try {
    requireHorusOrigin(request)
    const query = new URL(request.url).searchParams
    if (request.method === "GET") {
      if (query.size !== 0 && (query.size !== 2 || !uuid(query.get("orgId")) || !uuid(query.get("workspaceId")))) {
        return invalid()
      }
      const id = await identity(request, {
        orgId: query.get("orgId") ?? undefined, workspaceId: query.get("workspaceId") ?? undefined,
      })
      const key = env.HORUS_VAULT_OWNER_ID !== undefined && allowed(id, "ibm_quantum", env)
        ? await vault?.(id, env) : undefined
      return horusJson(inventory(id, env, key))
    }
    if (request.method !== "POST") return horusJson({ error: "METHOD_NOT_ALLOWED" }, 405)
    if (query.size || request.headers.has("content-encoding")) return invalid()
    const body = await horusBody(request, 4096)
    const { action, owner, orgId, workspaceId, provider, target, shots, sourceSha256, qasmSha256 } = body
    const keys = ["action", "owner", "orgId", "workspaceId", "provider"]
    const item = catalog.find(entry => entry.id === provider)
    if (!item || !uuid(owner) || !uuid(orgId) || !uuid(workspaceId)) return invalid()
    const id = await identity(request, { orgId, workspaceId, write: true })
    if (id.owner !== owner || id.orgId !== orgId || id.workspaceId !== workspaceId) return forbidden()
    if (action === "check" && exact(body, keys)) {
      return checkBackend(id, item.id, env, send, vault)
    }
    if (!canReview(id)) return forbidden()
    if (action !== "review" || !exact(body, [...keys, "target", "shots", "sourceSha256", "qasmSha256"])
        || !item.targets.some(name => name === target) || !digest(sourceSha256) || !digest(qasmSha256)
        || typeof shots !== "number" || !Number.isSafeInteger(shots) || shots < 1 || shots > 4096) return invalid()
    const review = {
      schema: "horus.backend-review/1", scope: workspace(id), stage: "REVIEW_ONLY",
      provider, target, shots, sourceSha256, qasmSha256, submitted: false, hardware: false, executionEnabled: false,
    }
    return horusJson({ ...review, reviewSha256: jcsSha256Hex(review) })
  } catch (error) {
    return horusError(error)
  }
}

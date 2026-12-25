import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import { isPhysicalBackendId, resolveBlueQubitDevice } from "../lib/bluequbit/router.ts"
import { OsirisCliCommandSchema } from "../lib/osiris/cli-contracts.ts"
import {
  isOAuthProvider, isVaultProvider, resolveTenantProviderToken, VAULT_PROVIDER_IDS,
} from "../lib/osiris/oauth-providers.ts"

const orgId = "10000000-0000-4000-8000-000000000001"
const retired = "quantinuum_nexus"
const targets = [retired, "quantinuum", "qNexus", "Nexus", "H1-2", "H2-1", "h2_1e", "Helios-1SC", "Helios-1"]

test("retired provider cannot obtain a token through a stored key or environment fallback", async () => {
  assert.ok(!VAULT_PROVIDER_IDS.includes(retired))
  const client = { from: () => assert.fail("unexpected vault lookup") }
  for (const id of targets) {
    assert.equal(isOAuthProvider(id), false)
    assert.equal(isVaultProvider(id), false)
    assert.equal(await resolveTenantProviderToken(client, orgId, id, "fixture"), undefined)
  }
})

test("historical physical IDs stay readable, while retired hardware and emulators cannot be selected", () => {
  assert.equal(isPhysicalBackendId("H2-1"), true)
  assert.equal(isPhysicalBackendId("H2-1E"), false)
  assert.equal(isPhysicalBackendId("Helios-1SC"), false)
  const route = (params) => resolveBlueQubitDevice({
    qubits: 18, shots: 4096, trials: 5, device: "quantum",
    hardwareRequested: true, authorization: "fixture", ...params,
  }, { hardwareAuthorized: true, hasApiKey: true })
  for (const backendId of targets) {
    assert.equal(route({ backendId }).errorCode, "ANOM-UNKNOWN-BACKEND")
    assert.equal(route({ device: backendId }).errorCode, "ANOM-UNKNOWN-BACKEND")
    assert.equal(route({ device: "cpu", hardwareRequested: false, backendId }).ok, false)
    assert.equal(OsirisCliCommandSchema.safeParse({ cmd: "submit", file: "test.dna", backend: backendId }).success, false)
  }
  assert.equal(route({ backendId: "laboratory-18" }).ok, true)
  assert.equal(route({ backendId: "ibm_fez" }).ok, true)
})

// Load the actual Next route with a local workspace double. No network or secrets.
test("the vault exposes a retired key for scoped revocation only", async () => {
  const sessionUrl = "data:text/javascript,export const client = {}; export const workspaceClient = () => client;"
    + " export const workspaceClientForRequest = async () => ({ supabase: client, bearerToken: null })"
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "next/server") return next("next/server.js", context)
      if (specifier === "server-only") return { shortCircuit: true, url: "data:text/javascript," }
      if (specifier === "@/lib/osiris-hosted-workspace/session" || specifier.endsWith("osiris-hosted-workspace/session")) {
        return { shortCircuit: true, url: sessionUrl }
      }
      if (specifier.startsWith(".") && !/\.[a-z]+$/.test(specifier) && context.parentURL?.includes("/lib/")
          && !context.parentURL.includes("node_modules")) return next(specifier + ".ts", context)
      if (specifier.startsWith("@/")) return next(new URL("../" + specifier.slice(2) + ".ts", import.meta.url).href, context)
      return next(specifier, context)
    },
  })
  const route = await import("../app/api/osiris/integrations/route.ts").finally(() => hooks.deregister())
  const { client } = await import(sessionUrl)
  client.auth = {
    getUser: () => ({ data: { user: { id: "operator" } } }),
    getSession: () => ({ data: {} }),
  }
  const request = (method, body) => route[method](new Request("https://example.test/?orgId=" + orgId, {
    method, body: body && JSON.stringify({ orgId, provider: retired, ...body }),
  }))
  client.from = () => assert.fail("retired keys and targets must be rejected before database access")
  for (const provider of targets) {
    assert.equal((await request("POST", { provider, apiKey: "fixture-token" })).status, 400)
    assert.equal((await request("POST", { provider, action: "test" })).status, 400)
    assert.equal((await request("PATCH", { provider, label: "other" })).status, 400)
    assert.equal((await request("PATCH", { provider: "ibm_quantum", config: { defaultTarget: provider } })).status, 400)
  }
  assert.equal((await request("POST", { provider: "ionq", config: { maxHqc: 20 } })).status, 400)
  assert.equal((await request("DELETE", { provider: "Nexus" })).status, 400)

  let role = "member", sso = false
  const deleted = []
  client.from = (table) => ({
    select() { return this },
    eq(...args) { if (this.deleting) deleted.push(args); return this },
    single: () => ({ data: table === "organizations" ? { id: orgId, sso_enforced: sso } : { role } }),
    is: () => ({ data: [
      { provider: retired, key_fingerprint: "retired-key", label: "old" },
      { provider: "ionq", config: { defaultTarget: "H2-1E", maxShots: 100, maxHqc: 5 } },
    ] }),
    delete() { assert.equal(table, "tenant_provider_secrets"); this.deleting = true; return this },
  })
  const data = await (await request("GET")).json()
  assert.deepEqual(data.integrations, [{ provider: "ionq", config: { maxShots: 100 } }])
  assert.equal(data.retiredProvider, retired)
  assert.equal((await request("DELETE", {})).status, 403)
  role = "admin"
  sso = true
  assert.equal((await request("DELETE", {})).status, 403)
  assert.deepEqual(deleted, [])
  sso = false
  assert.equal((await request("DELETE", {})).status, 200)
  assert.deepEqual(deleted, [["org_id", orgId], ["provider", retired]])
})

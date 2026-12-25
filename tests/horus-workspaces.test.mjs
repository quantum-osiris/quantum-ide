import assert from "node:assert/strict"
import { test } from "node:test"
import { registerHooks } from "node:module"
import { horusMembership, sessionOwner } from "../lib/neon/horus-access.ts"
import { revisionContent, MAX_ENVELOPE } from "../lib/neon/horus-revisions.ts"
import { horusWorkspaces } from "../lib/neon/horus-workspaces.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { sha256Hex } from "../lib/quantum/engine.ts"
import { adminConfig } from "../scripts/provision-horus-admin.mjs"

const origin = "https://test.invalid"
const url = origin + "/api/horus/workspaces"
const owner = crypto.randomUUID(), orgId = crypto.randomUUID(), workspaceId = crypto.randomUUID()
const scope = { owner, orgId, workspaceId }
const identity = { ...scope, role: "member", actor: { userId: owner, memberships: { [orgId]: "member" } } }
const project = {
  schema: "horus.studio/1", id: crypto.randomUUID(), title: "Circuit", origin: "editor", source: "Original",
  files: { "circuit.dna": "H q0", "notes.txt": "notes" }, messages: [], active: "circuit.dna",
}
const trace = {
  evidence: "[SIM]", file: project.active, sourceSha256: sha256Hex("H q0"), shots: 2,
  counts: { 0: 1, 1: 1 }, seed: 17, noiseKey: "ideal",
}
const body = { ...scope, expectedRevision: 0, project, trace }
const headers = { origin, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }
const post = (payload = body, overrides = {}) => new Request(url, {
  method: "POST", headers: { ...headers, ...overrides },
  body: typeof payload === "string" ? payload : JSON.stringify(payload),
})
const active = {
  user: { id: owner, emailVerified: true },
  session: { userId: owner, expiresAt: new Date(Date.now() + 60000).toISOString() },
}

test("one-time admin CLI requires scoped direct Neon input and never accepts inline identifiers or runtime fallbacks", () => {
  const env = {
    HORUS_ADMIN_USER_ID: owner, HORUS_ADMIN_EMAIL: "fixture@example.invalid", HORUS_ADMIN_ORG_ID: orgId,
    HORUS_ADMIN_WORKSPACE_ID: workspaceId, HORUS_ADMIN_HOST: "ep-fixture.aws.neon.tech",
    HORUS_ADMIN_DATABASE: "fixture", HORUS_ADMIN_DIRECT_URL: "postgres://fixture:stub@ep-fixture.aws.neon.tech/fixture",
  }
  const config = adminConfig(env, [])
  assert.equal(config.apply, false)
  assert.equal(config.initialize, false)
  assert.equal(config.connection.ssl.rejectUnauthorized, true)
  assert.equal(adminConfig(env, ["--apply"]).apply, true)
  for (const key of Object.keys(env)) assert.throws(() => adminConfig({ ...env, [key]: undefined }, []))
  for (const args of [["--apply", "--check"], ["--email", env.HORUS_ADMIN_EMAIL], ["--apply", "--apply"]]) {
    assert.throws(() => adminConfig(env, args))
  }
  for (const change of [{ VERCEL: "1" }, { HORUS_ADMIN_HOST: "different.neon.tech" },
    { HORUS_ADMIN_DIRECT_URL: "postgres://fixture:stub@ep-fixture-pooler.aws.neon.tech/fixture" },
    { HORUS_ADMIN_DATABASE: "other" }, { HORUS_ADMIN_USER_ID: "" }]) {
    assert.throws(() => adminConfig({ ...env, ...change }, ["--apply"]))
  }
})

test("only a verified active Neon session maps to the membership UUID", () => {
  assert.equal(sessionOwner(active), owner)
  for (const user of [{ id: "unknown" }, { banned: true }, { isAnonymous: true }, { emailVerified: false }]) {
    assert.throws(() => sessionOwner({ ...active, user: { ...active.user, ...user } }), /UNAUTHORIZED/)
  }
  for (const session of [{ userId: crypto.randomUUID() }, { impersonatedBy: owner }, { expiresAt: "bad" },
    { expiresAt: new Date(0).toISOString() }]) {
    assert.throws(() => sessionOwner({ ...active, session: { ...active.session, ...session } }), /UNAUTHORIZED/)
  }
  assert.throws(() => sessionOwner({ user: active.user }), /UNAUTHORIZED/)
})

test("membership is scoped to user, workspace and organization; viewer cannot write", async () => {
  const row = { user_id: owner, org_id: orgId, workspace_id: workspaceId, role: "member" }
  const lookup = (change, options) => horusMembership({
    query: async () => ({ rows: [{ ...row, ...change }] }),
  }, owner, { orgId, workspaceId, ...options })
  assert.deepEqual(await lookup({}, { role: "admin" }), identity)
  for (const change of [{ role: "root" }, { user_id: crypto.randomUUID() }, { workspace_id: crypto.randomUUID() },
    { org_id: crypto.randomUUID() }, { role: "viewer" }]) {
    await assert.rejects(lookup(change, { write: true }), /FORBIDDEN/)
  }
  assert.equal((await lookup({ role: "viewer" })).role, "viewer")
})

test("canonical multi-file snapshots bind exact active text and accept only unsigned observations", () => {
  for (const evidence of ["[SIM]", "[ASSERTED]", "[FIXTURE]"]) {
    const observation = { ...trace, evidence }
    const content = revisionContent(project, observation)
    assert.equal(content.projectSha256, jcsSha256Hex(project))
    assert.equal(content.traceSha256, jcsSha256Hex(observation))
  }
  for (const change of [{ evidence: "[QPU]" }, { evidence: "SIM" }, { hardware: false }, { signature: "signed" },
    { file: "notes.txt" }, { sourceSha256: "0".repeat(64) }, { shots: 0 }, { seed: -1 }, { noiseKey: "backend" },
    { counts: { 0: 1 } }, { counts: { 0: 1, "11": 1 } }, { counts: { "0": -1, "1": 3 } },
    { counts: { "x": 2 } }, { counts: { 0: 0.5, 1: 1.5 } }]) {
    assert.throws(() => revisionContent(project, { ...trace, ...change }), /INVALID_TRACE/)
  }
  for (const change of [{ files: { "../p.dna": "Q" } }, { active: "missing.dna" }, { role: "owner" },
    { evidence: "[QPU]" }, { messages: [{ role: "user", text: "", token: "x" }] }]) {
    assert.throws(() => revisionContent({ ...project, ...change }), /INVALID_PROJECT/)
  }
})

test("HTTP rejects stale principals, bad origins, duplicate fields, oversized requests and ambiguous selectors", async () => {
  let accesses = 0
  const run = (req, who = identity) => horusWorkspaces(req, async () => who, async () => { accesses++ })
  for (const req of [post(body, { origin: "https://other.invalid" }), post(body, { "sec-fetch-site": "cross-site" }),
    post(body, { "x-forwarded-host": "evil.invalid" }), post({ ...body, owner: crypto.randomUUID() })]) {
    assert.equal((await run(req)).status, 403)
  }
  assert.equal((await run(post(), { ...identity, role: "viewer" })).status, 403)
  assert.equal((await run(post(body, { authorization: "Bearer not-a-neon-session" }))).status, 401)
  assert.equal((await run(post(body, { "content-type": "text/plain" }))).status, 415)
  assert.equal((await run(post(body, { "content-length": String(MAX_ENVELOPE + 1) }))).status, 413)
  for (const req of [post(body, { "idempotency-key": "" }), post({ ...body, role: "admin" }),
    post({ ...body, expectedRevision: -1 }), post('{"owner":1,"owner":2}'),
    ...["?id=x", "?revision=1", "?offset=-1", "?id=" + project.id + "&revision=0",
      "?history=1", "?role=admin", "?orgId=" + orgId + "&orgId=" + orgId].map(q => new Request(url + q))]) {
    assert.equal((await run(req)).status, 400)
  }
  assert.equal(accesses, 0)
})

test("HTTP fails closed without leaking errors, untrusted stored content or membership details", async () => {
  const result = await horusWorkspaces(post(), () => { throw new Error("private") })
  assert.equal(result.status, 503)
  assert.match(result.headers.get("cache-control"), /no-store/)
  assert.deepEqual(await result.json(), { error: "NEON_UNAVAILABLE" })
  const corrupt = { project_jcs: JSON.stringify(project), trace_jcs: null, id: project.id,
    title: project.title, projectSha256: "0".repeat(64), traceSha256: null }
  const response = await horusWorkspaces(new Request(url + "?id=" + project.id), async () => identity,
    (_, fn) => fn({ query: async () => ({ rows: [corrupt] }) }))
  assert.equal(response.status, 422)
  assert.deepEqual(await response.json(), { error: "INVALID_SNAPSHOT" })
})

// Exercise the real routes over an in-process managed Auth HTTP double.
test("Neon Auth login/logout and uncached session check never expose upstream tokens or legacy cookies", async t => {
  const database = new URL("../lib/neon/database.ts", import.meta.url).href
  const mockMembership = "data:text/javascript," + encodeURIComponent(`
    export { StorageError } from "${database}"
    export const lookups = []
    export async function transact(actor, fn) {
      lookups.push(actor)
      return fn({ query: async () => ({ rows: [{
        user_id: "${owner}", org_id: "${orgId}", workspace_id: "${workspaceId}", role: "viewer"
      }] }) })
    }
  `)
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "./database.ts" && context.parentURL?.endsWith("/horus-identity.ts")) {
        return { shortCircuit: true, url: mockMembership }
      }
      if (specifier === "server-only") return { shortCircuit: true, url: "data:text/javascript,export{}" }
      if (specifier === "next/server") return next("next/server.js", context)
      if (specifier.startsWith("@/")) return next(new URL("../" + specifier.slice(2) + ".ts", import.meta.url).href, context)
      return next(specifier, context)
    },
  })
  const [auth, session, workspaces] = await Promise.all([
    import("../app/api/horus/auth/route.ts"), import("../app/api/horus/identity/route.ts"),
    import("../app/api/horus/workspaces/route.ts"),
  ]).finally(() => hooks.deregister())
  const base = "https://fixture.neonauth.us-east-1.aws.neon.tech/neondb/auth"
  const env = { NEON_AUTH_BASE_URL: base, FF_NEON_HORUS_WORKSPACES: "0", HORUS_NEON_OTP: "0" }
  for (const [key, value] of Object.entries(env)) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  const calls = []
  const token = "fixture%2Fopaque+signed%3D%3D"
  const providerPair = "__Secure-neon-auth.session_token=" + token
  const localPair = "__Host-horus-neon=" + token
  const cookie = "legacy=secret; " + localPair + "; __Secure-neon-auth.session_token=other"
  const verifyPath = base + "/get-session?disableCookieCache=true&disableRefresh=true"
  const issued = { session: { ...active.session, token: "redact" }, user: { ...active.user, role: "admin" } }
  const current = () => session.GET(new Request(url, { headers: { cookie, "x-role": "admin" } }))
  const signout = () => auth.POST(post({ action: "sign-out" }, { cookie }))
  const login = { action: "sign-in", email: "test@example.invalid", password: "fixture" }
  const signin = () => auth.POST(post(login, { cookie }))
  const { lookups } = await import(mockMembership)
  let authResult = issued
  let revoke = true
  let issuedCookies = [providerPair]
  let failure = 0
  t.mock.method(globalThis, "fetch", async (address, init) => {
    calls.push({ address, init })
    if (failure) return Response.json({ error: "private upstream error" }, { status: failure })
    if (address === verifyPath) return Response.json(authResult)
    if (address === base + "/sign-out") {
      if (revoke) authResult = null
      return Response.json({ success: true })
    }
    if (address !== base + "/sign-in/email") throw Error("unrecognized upstream")
    const response = Response.json({ user: active.user, token: "secret" })
    for (const pair of issuedCookies) response.headers.append("Set-Cookie", pair + "; Path=/; Secure; HttpOnly")
    response.headers.append("Set-Cookie", "unrelated=private; Path=/")
    return response
  })
  assert.equal((await auth.POST(post({ ...login, role: "admin" }))).status, 400)
  assert.equal((await auth.POST(post(login, { origin: "https://other.invalid" }))).status, 403)
  assert.equal((await workspaces.GET(new Request(url))).status, 503)
  assert.deepEqual(await (await session.GET(new Request(url))).json(), { error: "UNAUTHORIZED", emailOtp: false })
  process.env.HORUS_NEON_OTP = "1"
  assert.deepEqual(await (await session.GET(new Request(url))).json(), { error: "UNAUTHORIZED", emailOtp: true })
  for (const invalid of ["", "legacy=secret", providerPair, localPair + "; " + localPair, localPair + ",second"]) {
    assert.equal((await session.GET(new Request(url, { headers: { cookie: invalid } }))).status, 401)
  }
  assert.equal(calls.length, 0)
  const loggedIn = await signin()
  assert.deepEqual(await loggedIn.json(), { ok: true })
  const stored = loggedIn.headers.getSetCookie()
  assert.equal(stored.length, 1)
  assert.equal(stored[0], localPair + "; Path=/; Secure; HttpOnly; SameSite=Lax; Expires=" +
    new Date(active.session.expiresAt).toUTCString())
  assert.equal(lookups.length, 0)
  assert.deepEqual(await (await current()).json(), { ...scope, role: "viewer" })
  assert.deepEqual(lookups, [{ userId: owner, memberships: {} }])
  const logout = await signout()
  assert.deepEqual(await logout.json(), { ok: true })
  assert.equal(logout.headers.get("set-cookie"), "__Host-horus-neon=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0")
  assert.equal((await current()).status, 401)
  assert.equal(lookups.length, 1)
  assert.deepEqual(calls.map(c => c.address), [
    base + "/sign-in/email", verifyPath, verifyPath, base + "/sign-out", verifyPath, verifyPath,
  ])
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: login.email, password: login.password })
  assert.deepEqual(JSON.parse(calls[3].init.body), { disableRedirect: true })
  for (const [index, { init }] of calls.entries()) {
    assert.equal(init.headers.get("cookie"), index ? providerPair : null)
    assert.equal(init.headers.get("origin"), origin)
    assert.equal(init.cache, "no-store")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.method, index === 0 || index === 3 ? "POST" : "GET")
  }

  // A successful-looking provider response is insufficient to confirm revocation.
  revoke = false
  authResult = issued
  const stillLive = await signout()
  assert.equal(stillLive.status, 503)
  assert.equal(stillLive.headers.has("set-cookie"), false)
  for (const badCookies of [[], [providerPair, providerPair], [providerPair + ",bad"]]) {
    issuedCookies = badCookies
    assert.equal((await signin()).status, 401)
  }
  issuedCookies = [providerPair]
  authResult = { session: { ...issued.session, userId: orgId }, user: { ...issued.user, id: orgId } }
  const mismatch = await signin()
  assert.equal(mismatch.status, 401)
  assert.equal(mismatch.headers.has("set-cookie"), false)
  authResult = { ...issued, user: { ...issued.user, emailVerified: false } }
  assert.equal((await signin()).status, 401)
  failure = 503
  const upstream = await signin()
  assert.equal(upstream.status, 503)
  assert.deepEqual(await upstream.json(), { error: "NEON_AUTH_UNAVAILABLE" })
  failure = 429
  assert.equal((await signin()).status, 429)
  const before = calls.length
  process.env.NEON_AUTH_BASE_URL = "https://untrusted.invalid/auth"
  assert.equal((await signin()).status, 503)
  assert.equal(calls.length, before)
})

test("managed OTP only accepts a verified session for the exact approved imported identity", async t => {
  const database = new URL("../lib/neon/database.ts", import.meta.url).href
  const fixture = "data:text/javascript," + encodeURIComponent(`
    export { StorageError } from "${database}"
    export const pending = [], lookups = [], subjects = new Map()
    export const after = fn => pending.push(fn)
    export const transact = (actor, fn) => fn({ query: async (sql, params) => {
      lookups.push({ actor, sql, params })
      return { rows: [{ subject: subjects.get(params[0]) ?? null }] }
    } })
  `)
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "server-only") return { shortCircuit: true, url: "data:text/javascript,export{}" }
      if (specifier === "next/server" || (specifier === "./database.ts" && context.parentURL?.includes("horus-identity.ts"))) {
        return { shortCircuit: true, url: fixture }
      }
      return next(specifier, context)
    },
  })
  const { horusAuth, horusError } = await import("../lib/neon/horus-identity.ts?otp-fixture").finally(() => hooks.deregister())
  const { pending, lookups, subjects } = await import(fixture)
  const base = "https://fixture.neonauth.us-east-1.aws.neon.tech/neondb/auth"
  for (const [key, value] of Object.entries({ NEON_AUTH_BASE_URL: base, HORUS_NEON_OTP: "0" })) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior })
  }
  const run = (payload, overrides) => horusAuth(post(payload, { cookie: "__Host-horus-neon=old", ...overrides })).catch(horusError)
  const known = "member@example.invalid", unknown = "unknown@example.invalid"
  const send = (email) => ({ action: "send-otp", email })
  const verify = (email, otp = "012345") => ({ action: "verify-otp", email, otp })
  const requests = []
  const sessions = new Map()
  const provider = "__Secure-neon-auth.session_token="
  subjects.set(known, owner)
  t.mock.method(globalThis, "fetch", async (address, init) => {
    const cookie = init.headers.get("cookie")
    const payload = init.body ? JSON.parse(init.body) : null
    requests.push({ address, cookie, payload })
    if (address === base + "/email-otp/send-verification-otp") return Response.json({ success: true })
    if (address === base + "/get-session?disableCookieCache=true&disableRefresh=true") return Response.json(sessions.get(cookie))
    if (address !== base + "/sign-in/email-otp") throw Error("unexpected endpoint")
    const { email, otp } = payload
    if (otp !== "012345") return Response.json({ error: "private" }, { status: 400 })
    const pair = provider + "fixture" + sessions.size
    const user = { ...active.user, email }
    const verified = { ...user, emailVerified: !email.startsWith("unverified@") }
    if (email.startsWith("mismatch@")) verified.email = unknown
    if (email.startsWith("revoked@")) subjects.delete(email)
    sessions.set(pair, { ...active, user: verified })
    return Response.json({ user, token: "private" }, { headers: { "Set-Cookie": pair + "; Secure; HttpOnly" } })
  })
  assert.equal((await run(send(known))).status, 404)
  assert.equal((await run(verify(known))).status, 404)
  process.env.HORUS_NEON_OTP = "1"
  assert.equal((await run(send(known), { origin: "https://other.invalid" })).status, 403)
  for (const bad of [{ ...send(known), role: "admin" }, send("x@@example.invalid"), verify(known, 123456),
    verify(known, "12345"), verify(known, "12345x"), { ...verify(known), owner }]) {
    assert.equal((await run(bad)).status, 400)
  }
  assert.equal(pending.length, 0)
  for (const email of [known, unknown]) {
    const response = await run(send(email.toUpperCase()))
    assert.equal(response.status, 202)
    assert.deepEqual(await response.json(), { ok: true })
    assert.equal(response.headers.has("set-cookie"), false)
    assert.equal((await run(send(email))).status, 429)
  }
  assert.equal(lookups.length, 0)
  assert.equal(requests.length, 0)
  assert.equal(pending.length, 2)
  await Promise.all(pending.map(fn => fn()))
  assert.deepEqual(requests, [{
    address: base + "/email-otp/send-verification-otp", cookie: null, payload: { email: known, type: "sign-in" },
  }])
  const loggedIn = await run(verify(known))
  assert.deepEqual(await loggedIn.json(), { ok: true })
  assert.deepEqual(loggedIn.headers.getSetCookie(), [
    "__Host-horus-neon=fixture0; Path=/; Secure; HttpOnly; SameSite=Lax; Expires=" + new Date(active.session.expiresAt).toUTCString(),
  ])
  assert.deepEqual(requests.slice(1), [
    { address: base + "/sign-in/email-otp", cookie: null, payload: { email: known, otp: "012345" } },
    { address: base + "/get-session?disableCookieCache=true&disableRefresh=true", cookie: provider + "fixture0", payload: null },
  ])
  for (const name of ["unverified", "different", "mismatch", "revoked"]) {
    subjects.set(name + "@example.invalid", name === "different" ? orgId : owner)
  }
  const rejected = [verify(known, "123456"), verify(known, "000000"), verify(unknown), verify(unknown), verify(unknown),
    verify("unverified@example.invalid"), verify("different@example.invalid"), verify("mismatch@example.invalid"),
    verify("revoked@example.invalid")]
  for (const response of await Promise.all(rejected.map(payload => run(payload)))) {
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: "INVALID_OR_EXPIRED_CODE" })
    assert.equal(response.headers.has("set-cookie"), false)
  }
  for (const email of [known, unknown]) assert.equal((await run(verify(email.toUpperCase()))).status, 429)
  assert.equal(requests.some(entry => entry.payload?.email === unknown), false)
  assert.equal(subjects.has("revoked@example.invalid"), false)
  for (const { actor, sql, params } of lookups) {
    assert.deepEqual(actor, { userId: "00000000-0000-0000-0000-000000000000", memberships: {} })
    assert.equal(sql, "select qal.horus_login_subject($1::text) as subject")
    assert.equal(params.length, 1)
  }
})

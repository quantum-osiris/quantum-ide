import "server-only"
import { createHash } from "node:crypto"
import { after } from "next/server"
import { limitedJson } from "../horus/limited-json.ts"
import { StorageError, transact } from "./database.ts"
import {
  exact, horusBody, horusJson, horusMembership, record, requireHorusOrigin, sessionOwner, uuid, type HorusScope,
} from "./horus-access.ts"

export { horusError, type HorusIdentity } from "./horus-access.ts"

// The managed Neon Auth (Better Auth) server owns the opaque signed session.
// The app never signs, decodes or caches identity data. Only this host cookie
// can carry the provider's token. No other browser or upstream cookies cross.
const LOCAL = "__Host-horus-neon"
const NEON = "__Secure-neon-auth.session_token"
const SESSION = "get-session?disableCookieCache=true&disableRefresh=true"
const SEND_CODE = "email-otp/send-verification-otp"
const VERIFY_CODE = "sign-in/email-otp"
const NO_ACTOR = "00000000-0000-0000-0000-000000000000"
const TOKEN = /^[a-zA-Z0-9%._~+/=-]{1,3800}$/
const unavailable = () => new StorageError("NEON_AUTH_UNAVAILABLE")
const denied = () => new StorageError("UNAUTHORIZED", 401)

// Supplement the managed provider's limits. This bounded per-instance guard
// charges unknown and eligible addresses identically before doing a lookup.
const otpWindows = new Map<string, { expires: number, count: number }>()
function checkOtpRate(email: string, sending: boolean) {
  const now = Date.now()
  for (const [key, entry] of otpWindows) if (entry.expires <= now) otpWindows.delete(key)
  const key = (sending ? "send/" : "verify/") + createHash("sha256").update(email).digest("hex")
  const entry = otpWindows.get(key)
  if (entry ? entry.count >= (sending ? 1 : 3) : otpWindows.size >= 512) {
    throw new StorageError("RATE_LIMITED", 429)
  }
  if (entry) entry.count++
  else otpWindows.set(key, { expires: now + 60_000, count: 1 })
}

// The restricted function resolves only pre-approved imported identities.
// The first OTP may verify a new Neon email, but never grants membership.
async function loginSubject(email: string) {
  return transact({ userId: NO_ACTOR, memberships: {} }, async tx => {
    const { rows } = await tx.query("select qal.horus_login_subject($1::text) as subject", [email])
    const id = rows[0]?.subject
    return rows.length === 1 && uuid(id) && id !== NO_ACTOR ? id : null
  })
}

function sessionToken(values: string[], name: string) {
  const pairs = values.map(v => v.split(";", 1)[0].trim()).filter(v => v.startsWith(name + "="))
  if (!pairs.length) return null
  const token = pairs[0].slice(name.length + 1)
  if (pairs.length !== 1 || !TOKEN.test(token)) throw denied()
  return token
}

function cookieResponse(token: string | null, expires?: Date) {
  const response = horusJson({ ok: true })
  const lifetime = expires ? "Expires=" + expires.toUTCString() : "Max-Age=0"
  response.headers.set("Set-Cookie", `${LOCAL}=${token ?? ""}; Path=/; Secure; HttpOnly; SameSite=Lax; ${lifetime}`)
  return response
}

function managedAuth(request: Request, navigation = false) {
  // A top-level GET arriving from an OAuth provider is cross-site by design.
  // Only the read-only session lookup may skip the origin check, and only for GET.
  if (!navigation || request.method !== "GET" || request.headers.has("authorization")) requireHorusOrigin(request)
  const baseUrl = process.env.NEON_AUTH_BASE_URL
  if (!baseUrl) throw new StorageError("NEON_AUTH_UNCONFIGURED")
  const endpoint = new URL(baseUrl)
  if (endpoint.protocol !== "https:" || !endpoint.hostname.endsWith(".neon.tech")
      || endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || !endpoint.pathname.match(/\/auth\/?$/)) throw new StorageError("NEON_AUTH_UNCONFIGURED")
  const origin = request.headers.get("origin") ?? new URL(request.url).origin
  const base = endpoint.href.replace(/\/$/, "")
  const token = sessionToken((request.headers.get("cookie") ?? "").split(";"), LOCAL)

  async function call(path: "sign-in/email" | "sign-out" | typeof SESSION | typeof SEND_CODE | typeof VERIFY_CODE,
      cookie: string | null, body?: object) {
    const headers = new Headers({ Accept: "application/json", Origin: origin, "x-neon-auth-proxy": "nextjs" })
    if (cookie) headers.set("Cookie", NEON + "=" + cookie)
    if (body) headers.set("Content-Type", "application/json")
    const response = await fetch(base + "/" + path, {
      method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined,
      cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000),
    }).catch(() => { throw unavailable() })
    if (response.status === 429) throw new StorageError("RATE_LIMITED", 429)
    if (response.redirected || response.status >= 500) throw unavailable()
    if (path === SESSION && response.status === 401) return { response, data: null }
    if (response.status !== 200) throw path === "sign-in/email" ? new StorageError("SIGN_IN_FAILED", 401) : unavailable()
    const data = await limitedJson(response, 131072).catch(() => { throw unavailable() })
    return { response, data }
  }

  async function verify(cookie: string | null) {
    if (!cookie) throw denied()
    const { data } = await call(SESSION, cookie)
    const owner = sessionOwner(data)
    if (!record(data) || !record(data.user) || !record(data.session) || typeof data.session.expiresAt !== "string") throw denied()
    return { owner, email: data.user.email, expires: new Date(data.session.expiresAt) }
  }

  async function issue(result: { response: Response, data: unknown }, expected?: { email: string, id: string }) {
    const issued = sessionToken(result.response.headers.getSetCookie(), NEON)
    const data = result.data
    if (!issued || !record(data) || !record(data.user)) throw denied()
    const verified = await verify(issued)
    if (verified.owner !== data.user.id) throw denied()
    if (expected && (verified.owner !== expected.id
        || typeof data.user.email !== "string" || data.user.email.toLowerCase() !== expected.email
        || typeof verified.email !== "string" || verified.email.toLowerCase() !== expected.email
        || await loginSubject(expected.email) !== expected.id)) throw denied()
    return cookieResponse(issued, verified.expires)
  }

  return {
    session: () => verify(token),
    async signIn(email: string, password: string) {
      // Do not forward a pre-existing cookie to the login endpoint.
      return issue(await call("sign-in/email", null, { email, password }))
    },
    sendCode(email: string) {
      checkOtpRate(email, true)
      // Finish the public response before eligibility lookup or delivery, so
      // neither response content nor delivery latency reveals account status.
      after(async () => {
        try {
          if (await loginSubject(email)) await call(SEND_CODE, null, { email, type: "sign-in" })
        } catch { /* Never expose an address, provider response or delivery outcome. */ }
      })
      return horusJson({ ok: true }, 202)
    },
    async verifyCode(email: string, otp: string) {
      checkOtpRate(email, false)
      const started = Date.now()
      try {
        const id = await loginSubject(email)
        if (!id) throw denied()
        return await issue(await call(VERIFY_CODE, null, { email, otp }), { email, id })
      } catch {
        // Give rejected codes and unknown addresses the same failure and
        // minimum latency. Never forward an upstream error or session cookie.
        const remaining = 1200 - (Date.now() - started)
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining))
        throw new StorageError("INVALID_OR_EXPIRED_CODE", 401)
      }
    },
    async signOut() {
      if (token) {
        const { data } = await call("sign-out", token, { disableRedirect: true })
        if (!record(data) || data.success !== true) throw new StorageError("SIGN_OUT_FAILED")
        // Confirm invalidation against the provider before reporting success.
        const check = await call(SESSION, token)
        if (check.data !== null && !(record(check.data) && check.data.session === null && check.data.user === null)) {
          throw new StorageError("SIGN_OUT_FAILED")
        }
      }
      return cookieResponse(null)
    },
  }
}

/** The verified Neon Auth user behind this request's session cookie. */
export async function neonSessionUser(request: Request, navigation = false) {
  const { owner, email } = await managedAuth(request, navigation).session()
  return { id: owner, email: typeof email === "string" ? email.toLowerCase() : null }
}

export async function horusIdentity(request: Request, options: HorusScope = {}) {
  const { owner } = await managedAuth(request).session()
  return transact({ userId: owner, memberships: {} }, tx => horusMembership(tx, owner, options))
}

export async function horusAuth(request: Request) {
  const auth = managedAuth(request)
  if (new URL(request.url).search) throw new StorageError("INVALID_QUERY", 400)
  const body = await horusBody(request, 8192)
  if (body.action === "sign-out" && exact(body, ["action"])) return auth.signOut()
  if (body.action === "send-otp" || body.action === "verify-otp") {
    if (process.env.HORUS_NEON_OTP !== "1") throw new StorageError("EMAIL_OTP_DISABLED", 404)
    if (typeof body.email !== "string" || body.email.length > 320 || body.email.includes("\0")
        || !/^[^\s@]+@[^\s@]+$/u.test(body.email)) {
      throw new StorageError("INVALID_AUTH_REQUEST", 400)
    }
    const email = body.email.toLowerCase()
    if (body.action === "send-otp" && exact(body, ["action", "email"])) return auth.sendCode(email)
    if (body.action === "verify-otp" && exact(body, ["action", "email", "otp"])
        && typeof body.otp === "string" && /^\d{6}$/.test(body.otp)) return auth.verifyCode(email, body.otp)
  }
  if (body.action === "sign-in" && exact(body, ["action", "email", "password"])
      && typeof body.email === "string" && body.email.length <= 320 && /^\S+@\S+$/u.test(body.email)
      && typeof body.password === "string" && body.password.length > 0 && body.password.length <= 1024) {
    return auth.signIn(body.email, body.password)
  }
  throw new StorageError("INVALID_AUTH_REQUEST", 400)
}

import "server-only"
import { limitedJson } from "../horus/limited-json.ts"
import { StorageError, transact } from "./database.ts"
import {
  exact, horusBody, horusJson, horusMembership, record, requireHorusOrigin, sessionOwner, type HorusScope,
} from "./horus-access.ts"

export { horusError, type HorusIdentity } from "./horus-access.ts"

// The managed Neon Auth (Better Auth) server owns the opaque signed session.
// The app never signs, decodes or caches identity data. Only this host cookie
// can carry the provider's token. No other browser or upstream cookies cross.
const LOCAL = "__Host-horus-neon"
const NEON = "__Secure-neon-auth.session_token"
const SESSION = "get-session?disableCookieCache=true&disableRefresh=true"
const TOKEN = /^[a-zA-Z0-9%._~+/=-]{1,3800}$/
const unavailable = () => new StorageError("NEON_AUTH_UNAVAILABLE")
const denied = () => new StorageError("UNAUTHORIZED", 401)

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

function managedAuth(request: Request) {
  requireHorusOrigin(request)
  const baseUrl = process.env.NEON_AUTH_BASE_URL
  if (!baseUrl) throw new StorageError("NEON_AUTH_UNCONFIGURED")
  const endpoint = new URL(baseUrl)
  if (endpoint.protocol !== "https:" || !endpoint.hostname.endsWith(".neon.tech")
      || endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || !endpoint.pathname.match(/\/auth\/?$/)) throw new StorageError("NEON_AUTH_UNCONFIGURED")
  const origin = request.headers.get("origin") ?? new URL(request.url).origin
  const base = endpoint.href.replace(/\/$/, "")
  const token = sessionToken((request.headers.get("cookie") ?? "").split(";"), LOCAL)

  async function call(path: "sign-in/email" | "sign-out" | typeof SESSION, cookie: string | null, body?: object) {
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
    if (!record(data) || !record(data.session) || typeof data.session.expiresAt !== "string") throw denied()
    return { owner, expires: new Date(data.session.expiresAt) }
  }

  return {
    session: () => verify(token),
    async signIn(email: string, password: string) {
      // Do not forward a pre-existing cookie to the login endpoint.
      const { response, data } = await call("sign-in/email", null, { email, password })
      const issued = sessionToken(response.headers.getSetCookie(), NEON)
      if (!issued || !record(data) || !record(data.user)) throw denied()
      const verified = await verify(issued)
      if (verified.owner !== data.user.id) throw denied()
      return cookieResponse(issued, verified.expires)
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

export async function horusIdentity(request: Request, options: HorusScope = {}) {
  const { owner } = await managedAuth(request).session()
  return transact({ userId: owner, memberships: {} }, tx => horusMembership(tx, owner, options))
}

export async function horusAuth(request: Request) {
  const auth = managedAuth(request)
  if (new URL(request.url).search) throw new StorageError("INVALID_QUERY", 400)
  const body = await horusBody(request, 8192)
  if (body.action === "sign-out" && exact(body, ["action"])) return auth.signOut()
  if (body.action === "sign-in" && exact(body, ["action", "email", "password"])
      && typeof body.email === "string" && body.email.length <= 320 && /^\S+@\S+$/u.test(body.email)
      && typeof body.password === "string" && body.password.length > 0 && body.password.length <= 1024) {
    return auth.signIn(body.email, body.password)
  }
  throw new StorageError("INVALID_AUTH_REQUEST", 400)
}

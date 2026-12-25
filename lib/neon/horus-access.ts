import { limitedJson } from "../horus/limited-json.ts"
import { StorageError, type Principal, type SqlClient } from "./database.ts"

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const ROLES = ["owner", "admin", "operator", "member", "viewer"] as const

export type HorusScope = { orgId?: string, workspaceId?: string, write?: boolean }
export type HorusIdentity = {
  owner: string
  orgId: string
  workspaceId: string
  role: typeof ROLES[number]
  actor: Principal
}

export function horusJson(data: unknown, status = 200) {
  return Response.json(data, { status, headers: {
    "Cache-Control": "private, no-store",
    "Vary": "Cookie, Authorization",
    "X-Content-Type-Options": "nosniff",
  } })
}

export function horusError(error: unknown) {
  if (error instanceof StorageError) return horusJson({ error: error.message }, error.status)
  return horusJson({ error: "NEON_UNAVAILABLE" }, 503)
}

export function uuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value)
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function exact(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export function requireHorusOrigin(request: Request) {
  // This interface only accepts the managed Neon browser session. Never treat a
  // rejected Bearer token as permission to fall back to an unrelated cookie.
  if (request.headers.has("authorization")) throw new StorageError("UNAUTHORIZED", 401)
  const url = new URL(request.url)
  const host = request.headers.get("host") ?? url.host
  const forwarded = request.headers.get("x-forwarded-host")
  const origin = request.headers.get("origin")
  const site = request.headers.get("sec-fetch-site")
  if ((site && site !== "same-origin" && site !== "none") || (forwarded && forwarded !== host)
      || (origin === null ? request.method !== "GET" : origin !== url.protocol + "//" + host)) {
    throw new StorageError("ORIGIN_DENIED", 403)
  }
}

export async function horusBody(request: Request, maxBytes: number) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new StorageError("EXPECTED_JSON", 415)
  }
  try {
    const body = await limitedJson(request, maxBytes)
    if (!record(body)) throw new SyntaxError("Expected object")
    return body
  } catch (error) {
    if (error instanceof RangeError) throw new StorageError("REQUEST_TOO_LARGE", 413)
    throw new StorageError("INVALID_JSON", 400)
  }
}

export function sessionOwner(data: unknown) {
  if (!record(data) || !record(data.user) || !record(data.session) || !uuid(data.user.id)
      || data.session.userId !== data.user.id || data.user.banned || data.user.isAnonymous
      || data.session.impersonatedBy || data.user.emailVerified !== true
      || !(typeof data.session.expiresAt === "string" || data.session.expiresAt instanceof Date)
      || !(new Date(data.session.expiresAt).getTime() > Date.now())) {
    throw new StorageError("UNAUTHORIZED", 401)
  }
  return data.user.id
}

export async function horusMembership(tx: SqlClient, owner: string, options: HorusScope): Promise<HorusIdentity> {
  const { orgId, workspaceId, write } = options
  if (!uuid(owner) || (orgId !== undefined && !uuid(orgId)) || (workspaceId !== undefined && !uuid(workspaceId))) {
    throw new StorageError("INVALID_SCOPE", 400)
  }
  // Filter by the server-authenticated actor even during the initial lookup,
  // before the transaction has any organization capabilities.
  const { rows } = await tx.query(
    `select user_id, org_id, workspace_id, role from qal.horus_memberships
       where user_id=qal.actor() and ($1::uuid is null or org_id=$1)
       and ($2::uuid is null or workspace_id=$2)
       order by created_at, org_id, workspace_id limit 1`,
    [orgId ?? null, workspaceId ?? null],
  )
  const row = rows[0]
  if (!row || row.user_id !== owner || !uuid(row.org_id) || !uuid(row.workspace_id)
      || (orgId && orgId !== row.org_id) || (workspaceId && workspaceId !== row.workspace_id)
      || !ROLES.includes(row.role) || (write && row.role === "viewer")) {
    throw new StorageError("FORBIDDEN", 403)
  }
  return {
    owner, orgId: row.org_id, workspaceId: row.workspace_id, role: row.role,
    actor: { userId: owner, memberships: { [row.org_id]: row.role } },
  }
}

export function publicScope({ owner, orgId, workspaceId, role }: HorusIdentity) {
  return { owner, orgId, workspaceId, role }
}

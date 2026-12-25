import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import { workspaceClientForRequest } from "../osiris-hosted-workspace/session"
import { StorageError, type Principal } from "./database"
import { neonSessionUser } from "./horus-identity"
import { neonPrincipal, neonWorkspace } from "./orgs"

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Which service answers "who is signed in" and "which organizations are theirs".
 * Supabase until the phase 4 cutover copies the data; then QAL_IDENTITY_BACKEND=neon.
 */
export function identityBackend(): "neon" | "supabase" {
  return process.env.QAL_IDENTITY_BACKEND === "neon" ? "neon" : "supabase"
}

export type SignedIn =
  | { via: "supabase"; user: { id: string; email: string | null }; supabase: SupabaseClient }
  | { via: "neon"; user: { id: string; email: string | null }; supabase: null }

export async function signedIn(request: Request, writable = false): Promise<SignedIn> {
  if (identityBackend() === "neon") {
    return { via: "neon", user: await neonSessionUser(request), supabase: null }
  }
  return supabaseSignedIn(request, writable)
}

/**
 * For a top-level GET redirect from an OAuth provider, after the caller has
 * verified its single-use state cookie. Never use for anything that writes
 * on the strength of the session alone.
 */
export async function signedInFromRedirect(request: Request): Promise<SignedIn> {
  if (identityBackend() === "neon") {
    return { via: "neon", user: await neonSessionUser(request, true), supabase: null }
  }
  return supabaseSignedIn(request, true)
}

async function supabaseSignedIn(request: Request, writable: boolean): Promise<SignedIn> {
  const { user, supabase } = await legacySignedIn(request, writable)
  return { via: "supabase", user: { id: user.id, email: user.email ?? null }, supabase }
}

/**
 * For routes whose tables are still on Supabase (phases 2 and 3). They keep
 * Supabase sign-in until those tables move, whatever QAL_IDENTITY_BACKEND says.
 */
export async function legacySignedIn(request: Request, writable = false) {
  const context = await workspaceClientForRequest(request, { writable })
  if (!context) throw new StorageError("WORKSPACE_UNCONFIGURED")
  const { supabase, bearerToken } = context
  if (request.headers.has("authorization") && !bearerToken) throw new StorageError("UNAUTHORIZED", 401)
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(bearerToken ?? undefined)
  if (error || !user) throw new StorageError("UNAUTHORIZED", 401)
  return { user, supabase }
}

/** Memberships from Neon when `db` is null (Neon identity), else from Supabase. */
export async function principal(
  db: SupabaseClient | null,
  userId: string,
  org?: string,
  write = false,
): Promise<Principal> {
  if (!uuid.test(userId) || (org !== undefined && !uuid.test(org))) throw new StorageError("INVALID_ID", 400)
  if (db === null) return neonPrincipal(userId, org, write)
  let q = db.from("organization_members").select("org_id, role").eq("user_id", userId).order("joined_at")
  if (org) q = q.eq("org_id", org)
  const { data, error } = await q
  if (error) throw new StorageError("MEMBERSHIP_UNAVAILABLE")
  const memberships: Record<string, string> = {}
  for (const row of data ?? []) {
    if (
      uuid.test(row.org_id) &&
      (["owner", "admin", "operator", "member"].includes(row.role) || (!write && row.role === "viewer"))
    )
      memberships[String(row.org_id).toLowerCase()] = row.role
  }
  if (!Object.keys(memberships).length || (org && !memberships[org.toLowerCase()])) {
    throw new StorageError("FORBIDDEN", 403)
  }
  return { userId, memberships }
}

/** With Neon identity pass the principal; with Supabase pass its client. */
export async function workspace(db: SupabaseClient | Principal | null, org: string, id?: string) {
  if (db === null) throw new StorageError("WORKSPACE_UNAVAILABLE")
  if (!("from" in db)) return neonWorkspace(db, org, id)
  let q = db.from("workspaces").select("id").eq("org_id", org).order("created_at").limit(1)
  if (id) q = q.eq("id", id)
  const { data, error } = await q.maybeSingle()
  if (error) throw new StorageError("WORKSPACE_UNAVAILABLE")
  if (!data) throw new StorageError("WORKSPACE_NOT_FOUND", 404)
  return String(data.id)
}

export function storageFailure(error: unknown) {
  const status = error instanceof StorageError ? error.status : 503
  const code = error instanceof StorageError ? error.message : "NEON_UNAVAILABLE"
  return Response.json(
    { error: code, error_code: code },
    { status, headers: { "Cache-Control": "no-store" } },
  )
}

/**
 * The signed-in user and their role in one organization, from whichever
 * identity service is active. Throws 401 when signed out, 403 when not a member.
 */
export async function orgRole(request: Request, orgId: string) {
  if (!uuid.test(orgId)) throw new StorageError("INVALID_ID", 400)
  const auth = await signedIn(request)
  const membership = await memberRole(auth, orgId)
  if (!membership) throw new StorageError("FORBIDDEN", 403)
  return { user: auth.user, role: membership.role }
}

/** The role of an already signed-in user in one organization, or null. */
export async function memberRole(auth: SignedIn, orgId: string): Promise<{ role: string } | null> {
  if (!uuid.test(orgId)) return null
  if (auth.via === "neon") {
    try {
      const actor = await principal(null, auth.user.id, orgId)
      return { role: actor.memberships[orgId.toLowerCase()] }
    } catch (error) {
      if (error instanceof StorageError && (error.status === 403 || error.status === 400)) return null
      throw error
    }
  }
  const { data } = await auth.supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", auth.user.id)
    .single()
  return data?.role ? { role: String(data.role) } : null
}

/** Neon identity only: the signed-in user and their principal for one organization. */
export async function neonActor(request: Request, orgId: string, write = false) {
  const auth = await signedIn(request)
  if (auth.via !== "neon") throw new StorageError("IDENTITY_BACKEND_MISMATCH")
  return { user: auth.user, actor: await principal(null, auth.user.id, orgId, write) }
}

/** Maps a Neon storage error to the JSON shape the osiris routes already use. */
export function neonRouteFailure(error: unknown, forbidden = "Organization access denied") {
  const headers = { "Cache-Control": "no-store" }
  if (error instanceof StorageError) {
    if (error.status === 401) return Response.json({ error: "Unauthorized" }, { status: 401, headers })
    if (error.status === 403) return Response.json({ error: forbidden }, { status: 403, headers })
    if (error.status === 400) return Response.json({ error: "Invalid request", error_code: error.message }, { status: 400, headers })
    if (error.status === 404) return Response.json({ error: "Not found", error_code: error.message }, { status: 404, headers })
  }
  return Response.json({ error: "Workspace store unavailable", error_code: "NEON_UNAVAILABLE" }, { status: 503, headers })
}

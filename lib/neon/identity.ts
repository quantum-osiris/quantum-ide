import "server-only"
import type { SupabaseClient } from "@supabase/supabase-js"
import { workspaceClientForRequest } from "../osiris-hosted-workspace/session"
import { StorageError, type Principal } from "./database"

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function signedIn(request: Request, writable = false) {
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

export async function principal(
  db: SupabaseClient,
  userId: string,
  org?: string,
  write = false,
): Promise<Principal> {
  if (!uuid.test(userId) || (org !== undefined && !uuid.test(org))) throw new StorageError("INVALID_ID", 400)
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

export async function workspace(db: SupabaseClient, org: string, id?: string) {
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

import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { identityBackend, storageFailure } from "@/lib/neon/identity"
import { StorageError, transact } from "@/lib/neon/database"
import { horusBody, horusJson } from "@/lib/neon/horus-access"
import { neonSessionUser } from "@/lib/neon/horus-identity"
import { copilotScope } from "@/lib/neon/copilot-scope"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 65_536
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const CreateSessionSchema = z.object({
  action: z.literal("create_session"),
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  title: z.string().min(1).max(200).default("Shared Copilot Session"),
})

const AppendMessageSchema = z.object({
  action: z.literal("append_message"),
  orgId: z.string().uuid(),
  sessionId: z.string().uuid(),
  role: z.enum(["user", "assistant", "tool"]),
  content: z.string().max(32_000),
  toolCalls: z.array(z.record(z.string(), z.unknown())).max(20).default([]),
})

const PostBodySchema = z.discriminatedUnion("action", [CreateSessionSchema, AppendMessageSchema])

const querySchema = z.object({
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
}).strict()

// Historic assistant and tool turns remain readable. Browser submissions can
// only describe the authenticated user's own message, never execution evidence.
const nativeBody = z.discriminatedUnion("action", [
  CreateSessionSchema.strict(),
  AppendMessageSchema.extend({
    workspaceId: z.string().uuid().optional(),
    role: z.literal("user"),
    toolCalls: z.array(z.never()).max(0).default([]),
  }).strict(),
])

async function sessionScope(owner: string, input: z.infer<typeof querySchema>, write: boolean, projectId?: string) {
  const { orgId, workspaceId } = input
  const scope = await copilotScope(owner, workspaceId ? { orgId, workspaceId, write } : { write }, projectId)
  if (scope.orgId !== orgId.toLowerCase() || (write && !scope.canChat)) throw new StorageError("FORBIDDEN", 403)
  return scope
}

const fields = "id, org_id, workspace_id, project_id, title, created_by, created_at, updated_at"

async function neonGet(request: Request) {
  const { id } = await neonSessionUser(request)
  const params = new URL(request.url).searchParams
  const query = querySchema.safeParse(Object.fromEntries(params))
  if (!query.success || Object.keys(query.data).length !== params.size) throw new StorageError("INVALID_QUERY", 400)
  const { actor, orgId, workspaceId } = await sessionScope(id, query.data, false)
  const { sessionId } = query.data
  return transact(actor, async tx => {
    const scope = [orgId, workspaceId, id]
    const sessions = await tx.query(
      `select ${fields} from qal.copilot_sessions
       where org_id=$1 and workspace_id=$2 and created_by=$3
       order by updated_at desc, id desc limit 30`, scope)
    if (!sessionId) return horusJson({ ok: true, sessions: sessions.rows })
    // A session older than the first page is still accessible to its owner.
    const args = [...scope, sessionId]
    const found = await tx.query(
      "select id from qal.copilot_sessions where org_id=$1 and workspace_id=$2 and created_by=$3 and id=$4", args)
    if (!found.rows.length) throw new StorageError("SESSION_NOT_FOUND", 404)
    const messages = await tx.query(
      `select m.id, m.session_id, m.role, m.content, m.tool_calls, m.created_by, m.created_at
       from qal.copilot_messages m join qal.copilot_sessions s on (m.org_id,m.session_id)=(s.org_id,s.id)
       where s.org_id=$1 and s.workspace_id=$2 and s.created_by=$3 and s.id=$4
       order by m.created_at, m.id limit 200`, args)
    return horusJson({ ok: true, sessions: sessions.rows, messages: messages.rows })
  })
}

async function neonPost(request: Request) {
  const { id } = await neonSessionUser(request)
  if (new URL(request.url).search) throw new StorageError("INVALID_QUERY", 400)
  const parsed = nativeBody.safeParse(await horusBody(request, MAX_BODY_BYTES))
  if (!parsed.success) throw new StorageError("INVALID_SESSION_PAYLOAD", 400)
  const body = parsed.data
  const { actor, orgId, workspaceId } = await sessionScope(id, body, true,
    body.action === "create_session" ? body.projectId : undefined)
  return transact(actor, async tx => {
    if (body.action === "create_session") {
      const created = await tx.query(
        `insert into qal.copilot_sessions (org_id, workspace_id, project_id, title, created_by)
         values ($1,$2,$3,$4,$5) returning ${fields}`, [orgId, workspaceId, body.projectId ?? null, body.title, id])
      if (!created.rows[0]) throw new StorageError("SESSION_WRITE_FAILED")
      return horusJson({ ok: true, session: created.rows[0] }, 201)
    }
    // Acquire the owner's session lock and bump the index in the same transaction
    // as the message. A failed insert rolls back both statements.
    const updated = await tx.query(
      `update qal.copilot_sessions set updated_at=clock_timestamp()
       where org_id=$1 and workspace_id=$2 and created_by=$3 and id=$4 returning id`,
      [orgId, workspaceId, id, body.sessionId])
    if (!updated.rows[0]) throw new StorageError("SESSION_NOT_FOUND", 404)
    const inserted = await tx.query(
      `insert into qal.copilot_messages (org_id, session_id, role, content, created_by)
       values ($1,$2,'user',$3,$4) returning id, session_id, role, content, tool_calls, created_by, created_at`,
      [orgId, body.sessionId, body.content, id])
    if (!inserted.rows[0]) throw new StorageError("MESSAGE_WRITE_FAILED")
    return horusJson({ ok: true, message: inserted.rows[0] }, 201)
  })
}

export async function GET(request: NextRequest) {
  if (identityBackend() === "neon") return neonGet(request).catch(storageFailure)
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  const sessionId = url.searchParams.get("sessionId") ?? ""

  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  const { data: sessions, error: sessionsError } = await supabase
    .from("copilot_sessions")
    .select("id, org_id, workspace_id, project_id, title, created_by, created_at, updated_at")
    .eq("org_id", orgId)
    .order("updated_at", { ascending: false })
    .limit(30)

  if (sessionsError) {
    return jsonNoStore({ error: "Failed to load copilot sessions", detail: sessionsError.message }, 500)
  }

  if (!sessionId) {
    return jsonNoStore({ ok: true, sessions: sessions ?? [] })
  }

  if (!UUID_RE.test(sessionId)) {
    return jsonNoStore({ error: "Invalid sessionId UUID" }, 400)
  }

  const { data: messages, error: msgError } = await supabase
    .from("copilot_messages")
    .select("id, session_id, role, content, tool_calls, created_by, created_at")
    .eq("org_id", orgId)
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true })
    .limit(200)

  if (msgError) {
    return jsonNoStore({ error: "Failed to load session messages", detail: msgError.message }, 500)
  }

  return jsonNoStore({ ok: true, sessions: sessions ?? [], messages: messages ?? [] })
}

export async function POST(request: NextRequest) {
  if (identityBackend() === "neon") return neonPost(request).catch(storageFailure)
  const supabase = await workspaceClient({ writable: false })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text()
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = PostBodySchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid session payload", details: parsed.error.flatten() }, 400)
  }

  if (parsed.data.action === "create_session") {
    const { orgId, workspaceId, projectId, title } = parsed.data
    const { data, error } = await supabase
      .from("copilot_sessions")
      .insert({
        org_id: orgId,
        workspace_id: workspaceId ?? null,
        project_id: projectId ?? null,
        title,
        created_by: user.id,
      })
      .select("id, org_id, workspace_id, project_id, title, created_by, created_at, updated_at")
      .single()

    if (error) {
      return jsonNoStore({ error: "Unable to create copilot session", detail: error.message }, 403)
    }

    return jsonNoStore({ ok: true, session: data }, 201)
  }

  const { orgId, sessionId, role, content, toolCalls } = parsed.data
  const { data: msg, error: insertError } = await supabase
    .from("copilot_messages")
    .insert({
      org_id: orgId,
      session_id: sessionId,
      role,
      content,
      tool_calls: toolCalls,
      created_by: role === "user" ? user.id : null,
    })
    .select("id, session_id, role, content, tool_calls, created_by, created_at")
    .single()

  if (insertError) {
    return jsonNoStore({ error: "Unable to append copilot message", detail: insertError.message }, 403)
  }

  await supabase
    .from("copilot_sessions")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", sessionId)
    .eq("org_id", orgId)

  return jsonNoStore({ ok: true, message: msg }, 201)
}

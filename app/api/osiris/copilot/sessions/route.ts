import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"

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

export async function GET(request: NextRequest) {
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

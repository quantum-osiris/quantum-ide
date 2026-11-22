import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { ensureUserWorkspaceProvisioned } from "@/lib/osiris/onboarding-server"
import { compileSource } from "@/lib/quantum/engine"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 131_072
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const CreateProjectSchema = z.object({
  orgId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(1000).default(""),
  language: z.enum(["dnalang", "openqasm3"]).default("dnalang"),
  sourceCode: z.string().max(65_536),
})

const UpdateProjectSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(1000).optional(),
  language: z.enum(["dnalang", "openqasm3"]).optional(),
  sourceCode: z.string().max(65_536).optional(),
  archived: z.boolean().optional(),
})

export async function GET(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const url = new URL(request.url)
  let orgId = url.searchParams.get("orgId")?.trim() ?? ""
  let workspaceId = ""

  if (!orgId) {
    const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
      id: user.id,
      email: user.email,
    })
    orgId = provisioned.orgId
    workspaceId = provisioned.workspaceId
  }

  const { data: projects, error } = await supabase
    .from("projects")
    .select("id, org_id, workspace_id, name, description, language, source_code, compiled_qasm, zenodo_doi, updated_at, created_at")
    .eq("org_id", orgId)
    .eq("archived", false)
    .order("updated_at", { ascending: false })
    .limit(50)

  if (error) {
    return jsonNoStore({ error: error.message }, 500)
  }

  return jsonNoStore({
    ok: true,
    orgId,
    workspaceId: workspaceId || (projects?.[0]?.workspace_id ? String(projects[0].workspace_id) : null),
    projects: (projects ?? []).map((p) => ({
      id: String(p.id),
      orgId: String(p.org_id),
      workspaceId: String(p.workspace_id),
      name: String(p.name),
      description: String(p.description ?? ""),
      language: p.language === "openqasm3" ? "openqasm3" : "dnalang",
      sourceCode: typeof p.source_code === "string" ? p.source_code : "",
      compiledQasm: typeof p.compiled_qasm === "string" ? p.compiled_qasm : null,
      zenodoDoi: typeof p.zenodo_doi === "string" ? p.zenodo_doi : null,
      updatedAt: String(p.updated_at),
    })),
  })
}

export async function POST(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = CreateProjectSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid project payload", details: parsed.error.flatten() }, 400)
  }

  let orgId = parsed.data.orgId
  let workspaceId = parsed.data.workspaceId
  if (!orgId || !workspaceId) {
    const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
      id: user.id,
      email: user.email,
    })
    orgId = orgId ?? provisioned.orgId
    workspaceId = workspaceId ?? provisioned.workspaceId
  }

  const compiled = compileSource(parsed.data.sourceCode)
  const { data: created, error } = await supabase
    .from("projects")
    .insert({
      org_id: orgId,
      workspace_id: workspaceId,
      name: parsed.data.name,
      description: parsed.data.description,
      language: parsed.data.language,
      source_code: parsed.data.sourceCode,
      compiled_qasm: compiled.ok ? compiled.openqasm3 : null,
      created_by: user.id,
    })
    .select("id, org_id, workspace_id, name, description, language, source_code, compiled_qasm, updated_at")
    .single()

  if (error || !created) {
    return jsonNoStore({ error: error?.message ?? "Failed to save project" }, 500)
  }

  return jsonNoStore({
    ok: true,
    project: {
      id: String(created.id),
      orgId: String(created.org_id),
      workspaceId: String(created.workspace_id),
      name: String(created.name),
      description: String(created.description ?? ""),
      language: created.language === "openqasm3" ? "openqasm3" : "dnalang",
      sourceCode: typeof created.source_code === "string" ? created.source_code : "",
      compiledQasm: typeof created.compiled_qasm === "string" ? created.compiled_qasm : null,
      updatedAt: String(created.updated_at),
    },
  })
}

export async function PATCH(request: NextRequest) {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = UpdateProjectSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid project update", details: parsed.error.flatten() }, 400)
  }

  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  }
  if (parsed.data.name !== undefined) patch.name = parsed.data.name
  if (parsed.data.description !== undefined) patch.description = parsed.data.description
  if (parsed.data.language !== undefined) patch.language = parsed.data.language
  if (parsed.data.archived !== undefined) patch.archived = parsed.data.archived
  if (parsed.data.sourceCode !== undefined) {
    patch.source_code = parsed.data.sourceCode
    const compiled = compileSource(parsed.data.sourceCode)
    patch.compiled_qasm = compiled.ok ? compiled.openqasm3 : null
  }

  const { data: updated, error } = await supabase
    .from("projects")
    .update(patch)
    .eq("id", parsed.data.projectId)
    .select("id, org_id, workspace_id, name, description, language, source_code, compiled_qasm, updated_at")
    .single()

  if (error || !updated) {
    return jsonNoStore({ error: error?.message ?? "Project not found or permission denied" }, 404)
  }

  return jsonNoStore({
    ok: true,
    project: {
      id: String(updated.id),
      orgId: String(updated.org_id),
      workspaceId: String(updated.workspace_id),
      name: String(updated.name),
      description: String(updated.description ?? ""),
      language: updated.language === "openqasm3" ? "openqasm3" : "dnalang",
      sourceCode: typeof updated.source_code === "string" ? updated.source_code : "",
      compiledQasm: typeof updated.compiled_qasm === "string" ? updated.compiled_qasm : null,
      updatedAt: String(updated.updated_at),
    },
  })
}

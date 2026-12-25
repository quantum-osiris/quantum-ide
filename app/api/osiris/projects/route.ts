import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { ensureUserWorkspaceProvisioned } from "@/lib/osiris/onboarding-server"
import { transact } from "@/lib/neon/database"
import { legacySignedIn as signedIn, principal, storageFailure, workspace } from "@/lib/neon/identity"
import { compareShadow, importStarter, listProjects, saveProject, syncProject, type Project } from "@/lib/neon/projects"
import { compileSource } from "@/lib/quantum/engine"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 131_072
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const sourceSchema = z.string().max(65536).refine(text => Buffer.byteLength(text, "utf8") <= 65536)

function neonResponse(project: Project) {
  return { id: project.id, orgId: project.org_id, workspaceId: project.workspace_id,
    name: project.name, description: project.description, language: project.language === "openqasm3" ? "openqasm3" : "dnalang",
    sourceCode: project.source_code, compiledQasm: project.compiled_qasm, updatedAt: project.updated_at,
    zenodoDoi: project.zenodo_doi, revision: project.revision }
}

const CreateProjectSchema = z.object({
  orgId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(1000).default(""),
  language: z.enum(["dnalang", "openqasm3"]).default("dnalang"),
  sourceCode: sourceSchema,
})

const UpdateProjectSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(1000).optional(),
  language: z.enum(["dnalang", "openqasm3"]).optional(),
  sourceCode: sourceSchema.optional(),
  archived: z.boolean().optional(),
  expectedRevision: z.number().int().positive().safe().optional(),
})

export async function GET(request: NextRequest) {
  const auth = await signedIn(request, true).catch(storageFailure)
  if (auth instanceof Response) return auth
  const { supabase, user } = auth

  const url = new URL(request.url)
  let orgId = url.searchParams.get("orgId")?.trim() ?? ""
  let workspaceId = ""
  let starterId = ""

  if (!orgId) {
    const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
      id: user.id,
      email: user.email,
    })
    orgId = provisioned.orgId
    workspaceId = provisioned.workspaceId
    starterId = provisioned.projectId
  }

  if (process.env.FF_NEON_WRITE === "1") {
    try {
      const actor = await principal(supabase, user.id, orgId)
      if (starterId) await importStarter(actor, supabase, orgId, starterId)
      const rows = await transact(actor, tx => listProjects(tx, orgId))
      // The publication route still owns DOI metadata. A projection delay must not hide the project.
      if (rows.length) {
        const { data } = await supabase.from("projects").select("id,zenodo_doi")
          .eq("org_id", orgId).in("id", rows.map(p => p.id))
        const links = new Map((data ?? []).map(p => [p.id, p.zenodo_doi]))
        for (const row of rows) if (links.has(row.id)) row.zenodo_doi = links.get(row.id) ?? null
      }
      return jsonNoStore({ ok: true, orgId, workspaceId: workspaceId || rows[0]?.workspace_id || null,
        projects: rows.map(neonResponse) })
    } catch (error) { return storageFailure(error) }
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

  if (process.env.FF_NEON_SHADOW === "1") {
    try {
      await compareShadow(await principal(supabase, user.id, orgId), orgId, projects ?? [])
    } catch { console.warn("NEON_SHADOW_UNAVAILABLE") }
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
  const auth = await signedIn(request, true).catch(storageFailure)
  if (auth instanceof Response) return auth
  const { supabase, user } = auth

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
  if (!orgId || (!workspaceId && process.env.FF_NEON_WRITE !== "1")) {
    const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
      id: user.id,
      email: user.email,
    })
    orgId = orgId ?? provisioned.orgId
    workspaceId = workspaceId ?? provisioned.workspaceId
  }

  const compiled = compileSource(parsed.data.sourceCode)
  if (process.env.FF_NEON_WRITE === "1") {
    try {
      const org = orgId
      const actor = await principal(supabase, user.id, org, true)
      const ws = await workspace(supabase, org, workspaceId)
      const project = await transact(actor, tx => saveProject(tx, actor, {
        action: "create", orgId: org, workspaceId: ws, fields: {
          name: parsed.data.name, description: parsed.data.description, language: parsed.data.language,
          source_code: parsed.data.sourceCode, compiled_qasm: compiled.ok ? compiled.openqasm3 : null,
        },
      }, request.headers.get("Idempotency-Key")))
      const synced = await syncProject(actor, supabase, project.id).then(() => true, () => false)
      return jsonNoStore({ ok: true, project: neonResponse(project), compatibilitySync: synced ? "complete" : "pending" })
    } catch (error) { return storageFailure(error) }
  }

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
  const auth = await signedIn(request, true).catch(storageFailure)
  if (auth instanceof Response) return auth
  const { supabase, user } = auth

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

  if (process.env.FF_NEON_WRITE === "1") {
    try {
      const actor = await principal(supabase, user.id, undefined, true)
      const fields = { ...patch }
      delete fields.updated_at
      const project = await transact(actor, tx => saveProject(tx, actor, {
        action: "update", id: parsed.data.projectId, fields,
        ...(parsed.data.expectedRevision === undefined ? {} : { expectedRevision: parsed.data.expectedRevision }),
      }, request.headers.get("Idempotency-Key")))
      const synced = await syncProject(actor, supabase, project.id).then(() => true, () => false)
      return jsonNoStore({ ok: true, project: neonResponse(project), compatibilitySync: synced ? "complete" : "pending" })
    } catch (error) { return storageFailure(error) }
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

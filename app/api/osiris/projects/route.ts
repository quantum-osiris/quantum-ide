import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { ensureUserWorkspaceProvisioned } from "@/lib/osiris/onboarding-server"
import { StorageError, transact } from "@/lib/neon/database"
import { signedIn, principal, storageFailure, workspace } from "@/lib/neon/identity"
import { compareShadow, importStarter, listProjects, saveProject, syncProject, type Fields, type Project } from "@/lib/neon/projects"
import { horusBody, horusMembership } from "@/lib/neon/horus-access"
import { neonPrincipal } from "@/lib/neon/orgs"
import { compileLocalSource, compileSource } from "@/lib/quantum/engine"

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

const NativeScope = z.object({ orgId: z.string().uuid(), workspaceId: z.string().uuid() })
const NativeUpdate = UpdateProjectSchema.extend({
  ...NativeScope.partial().shape,
  expectedRevision: z.number().int().positive().safe(),
}).strict()

// A project belongs to exactly one authorized workspace. Native sessions never
// provision a legacy tenant or mirror data to a second identity provider.
async function nativeProjects(request: NextRequest, owner: string) {
  if (process.env.FF_NEON_WRITE !== "1") throw new StorageError("NEON_PROJECTS_DISABLED")
  const read = request.method === "GET"
  const query = new URL(request.url).searchParams
  if (read && (query.getAll("orgId").length !== 1 || query.getAll("workspaceId").length !== 1)) {
    throw new StorageError("INVALID_SCOPE", 400)
  }
  const input = read ? Object.fromEntries(query) : await horusBody(request, MAX_BODY_BYTES)
  const parsed = read ? NativeScope.strict().safeParse(input)
    : request.method === "POST" ? CreateProjectSchema.strict().safeParse(input) : NativeUpdate.safeParse(input)
  if (!parsed.success) throw new StorageError("INVALID_PROJECT", 400)
  const body = parsed.data
  if ((body.orgId === undefined) !== (body.workspaceId === undefined)) throw new StorageError("INVALID_SCOPE", 400)

  // Older save clients may omit both IDs. Only the verified session's first
  // workspace can be used as the default, never a role or owner from the body.
  const { orgId, workspaceId, role } = await transact({ userId: owner, memberships: {} }, tx =>
    horusMembership(tx, owner, { orgId: body.orgId?.toLowerCase(), workspaceId: body.workspaceId?.toLowerCase(), write: !read }))
  const actor = await neonPrincipal(owner, orgId, !read)
  const ws = await workspace(actor, orgId, workspaceId)
  if (ws !== workspaceId) throw new StorageError("WORKSPACE_NOT_FOUND", 404)
  return transact(actor, async tx => {
    // Check both memberships again in the actual storage transaction. The
    // verified Neon email session carries no enterprise SSO assertion.
    const policy = await tx.query(
      `select o.sso_enforced from qal.organizations o
       join qal.organization_members m on m.org_id=o.id and m.user_id=qal.actor()
       join qal.horus_memberships h on h.org_id=o.id and h.user_id=m.user_id
       where o.id=$1 and h.workspace_id=$2 and m.role=$3 and h.role=$4`,
      [orgId, ws, actor.memberships[orgId], role],
    )
    if (policy.rows.length !== 1) throw new StorageError("FORBIDDEN", 403)
    if (policy.rows[0].sso_enforced !== false) throw new StorageError("SSO_REQUIRED", 403)

    if (read) {
      const rows = await tx.query<{ project: Project }>(
        `select to_jsonb(p) as project from qal.projects p
         where org_id=$1 and workspace_id=$2 and not archived order by updated_at desc,id limit 50`,
        [orgId, ws],
      )
      return jsonNoStore({ ok: true, owner, orgId, workspaceId: ws, projects: rows.rows.map(r => neonResponse(r.project)) })
    }
    const fields: Fields = {}
    if ("name" in body && body.name !== undefined) fields.name = body.name
    if ("description" in body && body.description !== undefined) fields.description = body.description
    if ("language" in body && body.language !== undefined) fields.language = body.language
    if ("archived" in body && body.archived !== undefined) fields.archived = body.archived
    if ("sourceCode" in body && body.sourceCode !== undefined) {
      const compiled = compileLocalSource(body.sourceCode)
      fields.source_code = body.sourceCode
      fields.compiled_qasm = compiled.ok ? compiled.openqasm3 : null
    }
    const key = request.headers.get("Idempotency-Key")
    let project: Project
    if ("projectId" in body) {
      if (!Object.keys(fields).length) throw new StorageError("NO_CHANGES", 400)
      // saveProject checks revisions and idempotency under this same row lock.
      const current = await tx.query(
        "select id from qal.projects where id=$1 and org_id=$2 and workspace_id=$3 for update",
        [body.projectId, orgId, ws],
      )
      if (!current.rows.length) throw new StorageError("PROJECT_NOT_FOUND", 404)
      project = await saveProject(tx, actor, {
        action: "update", id: body.projectId, expectedRevision: body.expectedRevision, fields,
      }, key)
    } else {
      project = await saveProject(tx, actor, { action: "create", orgId, workspaceId: ws, fields }, key)
    }
    // An idempotency replay returns an immutable snapshot. Scope it too.
    if (project.org_id !== orgId || project.workspace_id !== ws) throw new StorageError("PROJECT_NOT_FOUND", 404)
    return jsonNoStore({ ok: true, project: neonResponse(project) })
  })
}

export async function GET(request: NextRequest) {
  const auth = await signedIn(request, true).catch(storageFailure)
  if (auth instanceof Response) return auth
  if (auth.via === "neon") return nativeProjects(request, auth.user.id).catch(storageFailure)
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
  if (auth.via === "neon") return nativeProjects(request, auth.user.id).catch(storageFailure)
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
  if (auth.via === "neon") return nativeProjects(request, auth.user.id).catch(storageFailure)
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

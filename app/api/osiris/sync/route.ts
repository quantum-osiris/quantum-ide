import { createHash } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { UUID_RE } from "@/lib/osiris/cli-contracts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 131_072
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const SafeSyncPath = z
  .string()
  .min(1)
  .max(240)
  .regex(/^[A-Za-z0-9._/-]+$/, "Path contains disallowed characters")
  .refine(
    (p) => !p.startsWith("/") && !p.startsWith("-") && !p.includes("..") && !p.includes("\\"),
    "Path must be workspace-relative without traversal",
  )

const SHA256_RE = /^[0-9a-f]{64}$/

const SyncFileSchema = z
  .object({
    filePath: SafeSyncPath,
    content: z.string().max(65_536).optional(),
    contentSha256: z.string().regex(SHA256_RE).optional(),
    expectedSha256: z.string().regex(SHA256_RE).optional(),
    storageObjectPath: z.string().min(1).max(320).optional(),
  })
  .refine((f) => Boolean(f.content !== undefined || f.contentSha256), {
    message: "Either content or contentSha256 is required",
  })

const SyncPushSchema = z.object({
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  gitBranch: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._/-]+$/)
    .default("main"),
  commitSha: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional(),
  files: z.array(SyncFileSchema).min(1).max(50),
})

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
  const workspaceId = url.searchParams.get("workspaceId") ?? ""
  const branch = url.searchParams.get("branch")?.trim() ?? ""

  if (!UUID_RE.test(orgId) || !UUID_RE.test(workspaceId)) {
    return jsonNoStore({ error: "Valid orgId and workspaceId query parameters are required" }, 400)
  }

  let query = supabase
    .from("workspace_sync_blobs")
    .select("id, file_path, content_sha256, storage_object_path, git_branch, commit_sha, updated_by, updated_at")
    .eq("org_id", orgId)
    .eq("workspace_id", workspaceId)
    .order("updated_at", { ascending: false })
    .limit(500)

  if (branch) {
    query = query.eq("git_branch", branch)
  }

  const { data: blobs, error } = await query
  if (error) {
    return jsonNoStore({ error: "Failed to read workspace sync state", detail: error.message }, 500)
  }

  return jsonNoStore({
    ok: true,
    orgId,
    workspaceId,
    branch: branch || null,
    blobs: blobs ?? [],
  })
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

  const parsed = SyncPushSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid workspace sync payload", details: parsed.error.flatten() }, 400)
  }

  const { orgId, workspaceId, gitBranch, commitSha, files } = parsed.data
  const paths = files.map((f) => f.filePath)

  // Optimistic conflict detection when expectedSha256 is supplied by `osiris push`.
  const hasOptimisticLocks = files.some((f) => Boolean(f.expectedSha256))
  if (hasOptimisticLocks) {
    const { data: existing } = await supabase
      .from("workspace_sync_blobs")
      .select("file_path, content_sha256")
      .eq("org_id", orgId)
      .eq("workspace_id", workspaceId)
      .in("file_path", paths)

    const existingByPath = new Map((existing ?? []).map((row) => [row.file_path, row.content_sha256]))
    const conflicts: Array<{ filePath: string; expectedSha256: string; currentSha256: string | null }> = []

    for (const file of files) {
      if (file.expectedSha256) {
        const current = existingByPath.get(file.filePath) ?? null
        if (current && current !== file.expectedSha256) {
          conflicts.push({
            filePath: file.filePath,
            expectedSha256: file.expectedSha256,
            currentSha256: current,
          })
        }
      }
    }

    if (conflicts.length > 0) {
      return jsonNoStore(
        {
          error: "Sync conflict: remote workspace file changed since last pull",
          error_code: "SYNC_CONFLICT",
          conflicts,
        },
        409,
      )
    }
  }

  const nowIso = new Date().toISOString()
  const rows = files.map((file) => {
    const contentSha256 =
      file.content !== undefined
        ? createHash("sha256").update(file.content, "utf8").digest("hex")
        : file.contentSha256!

    return {
      org_id: orgId,
      workspace_id: workspaceId,
      file_path: file.filePath,
      content_sha256: contentSha256,
      storage_object_path:
        file.storageObjectPath ?? `workspaces/${orgId}/${workspaceId}/${gitBranch}/${file.filePath}`,
      git_branch: gitBranch,
      commit_sha: commitSha ?? null,
      updated_by: user.id,
      updated_at: nowIso,
    }
  })

  const { data: synced, error: upsertError } = await supabase
    .from("workspace_sync_blobs")
    .upsert(rows, { onConflict: "org_id,workspace_id,file_path" })
    .select("id, file_path, content_sha256, storage_object_path, git_branch, commit_sha, updated_at")

  if (upsertError) {
    return jsonNoStore({ error: "Failed to sync workspace blobs", detail: upsertError.message }, 403)
  }

  return jsonNoStore({
    ok: true,
    syncedCount: synced?.length ?? 0,
    blobs: synced ?? [],
  })
}

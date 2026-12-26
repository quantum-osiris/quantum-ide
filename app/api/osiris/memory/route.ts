import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { neonRouteFailure, signedIn, type SignedIn } from "@/lib/neon/identity"
import { publicationActor, listMemory, matchMemory, indexMemory } from "@/lib/neon/publication"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { sha256Utf8 } from "@/lib/osiris/provenance-manifest"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_MEMORY_BODY_BYTES = 131_072
const NO_STORE = { "Cache-Control": "no-store" }

const IndexEmbeddingSchema = z.object({
  action: z.literal("index"),
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  sourceKind: z.enum(["file", "disposition", "zenodo", "run"]),
  sourceRef: z.string().min(1).max(260),
  contentExcerpt: z.string().min(1).max(8000),
  embedding: z.array(z.number().finite()).length(1536),
  metadata: z.record(z.unknown()).default({}),
})

const MatchEmbeddingSchema = z.object({
  action: z.literal("match"),
  orgId: z.string().uuid(),
  queryEmbedding: z.array(z.number().finite()).length(1536),
  matchCount: z.number().int().min(1).max(25).default(5),
  minSimilarity: z.number().min(0).max(1).default(0.5),
})

const MemoryPostSchema = z.discriminatedUnion("action", [IndexEmbeddingSchema, MatchEmbeddingSchema])

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET(request: NextRequest) {
  let auth: SignedIn
  try {
    auth = await signedIn(request)
  } catch (error) {
    return neonRouteFailure(error)
  }
  const { user, supabase } = auth

  const url = new URL(request.url)
  const orgId = url.searchParams.get("orgId") ?? ""
  if (!UUID_RE.test(orgId)) {
    return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
  }

  if (!supabase) {
    try {
      const actor = await publicationActor(user.id, orgId)
      return jsonNoStore({ orgId, records: await listMemory(actor, orgId) })
    } catch (error) {
      return neonRouteFailure(error)
    }
  }

  const { data, error } = await supabase
    .from("workspace_embeddings")
    .select("id, source_kind, source_ref, content_excerpt, content_sha256, metadata, updated_at")
    .eq("org_id", orgId)
    .order("updated_at", { ascending: false })
    .limit(50)

  if (error) return jsonNoStore({ error: error.message }, 500)
  return jsonNoStore({ orgId, records: data ?? [] })
}

export async function POST(request: NextRequest) {
  let auth: SignedIn
  try {
    auth = await signedIn(request, true)
  } catch (error) {
    return neonRouteFailure(error)
  }
  const { user, supabase } = auth

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_MEMORY_BODY_BYTES) {
    return jsonNoStore({ error: "Payload exceeds maximum size limit" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = MemoryPostSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid semantic memory request", details: parsed.error.flatten() }, 400)
  }

  if (!supabase) {
    const input = parsed.data
    try {
      const actor = await publicationActor(user.id, input.orgId, input.action === "index")
      if (input.action === "match") {
        return jsonNoStore({ orgId: input.orgId, matches: await matchMemory(actor, input) })
      }
      return jsonNoStore({ ok: true, record: await indexMemory(actor, input) })
    } catch (error) {
      return neonRouteFailure(error)
    }
  }

  if (parsed.data.action === "match") {
    const { orgId, queryEmbedding, matchCount, minSimilarity } = parsed.data
    const vectorLiteral = `[${queryEmbedding.join(",")}]`
    const { data, error } = await supabase.rpc("match_workspace_embeddings", {
      target_org_id: orgId,
      query_embedding: vectorLiteral,
      match_count: matchCount,
      min_similarity: minSimilarity,
    })
    if (error) return jsonNoStore({ error: error.message }, 403)
    return jsonNoStore({ orgId, matches: data ?? [] })
  }

  const { orgId, workspaceId, projectId, sourceKind, sourceRef, contentExcerpt, embedding, metadata } =
    parsed.data
  const vectorLiteral = `[${embedding.join(",")}]`
  const contentSha256 = sha256Utf8(contentExcerpt)

  const { data, error } = await supabase
    .from("workspace_embeddings")
    .upsert(
      {
        org_id: orgId,
        workspace_id: workspaceId ?? null,
        project_id: projectId ?? null,
        source_kind: sourceKind,
        source_ref: sourceRef,
        content_excerpt: contentExcerpt,
        content_sha256: contentSha256,
        embedding: vectorLiteral,
        metadata,
        created_by: user.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "org_id,source_kind,source_ref" },
    )
    .select("id, source_kind, source_ref, content_sha256, updated_at")
    .single()

  if (error) return jsonNoStore({ error: error.message }, 403)
  return jsonNoStore({ ok: true, record: data })
}

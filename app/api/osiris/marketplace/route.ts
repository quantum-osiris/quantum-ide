import { createHash } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { createClient } from "@supabase/supabase-js"
import { workspaceConfig } from "@/lib/osiris-hosted-workspace/config"
import { identityBackend, neonRouteFailure, signedIn, type SignedIn } from "@/lib/neon/identity"
import { publicationActor, catalog, forkPackage, publishPackage } from "@/lib/neon/publication"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  BUILTIN_MARKETPLACE_PACKAGES,
  ForkPackageSchema,
  MARKETPLACE_CATEGORIES,
  PublishPackageSchema,
  type MarketplacePackageView,
} from "@/lib/osiris/marketplace"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 131_072
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function publicReadClient() {
  const ws = workspaceConfig()
  const url = ws?.url ?? process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? process.env.SUPABASE_URL?.trim()
  const key =
    ws?.key ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ??
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}

function mapRegistryRow(row: Record<string, unknown>): MarketplacePackageView {
  const category = MARKETPLACE_CATEGORIES.includes(row.category as (typeof MARKETPLACE_CATEGORIES)[number])
    ? (row.category as MarketplacePackageView["category"])
    : "algorithms"
  const language =
    row.language === "openqasm3" || row.language === "python" ? row.language : "dnalang"
  const difficulty =
    row.difficulty === "beginner" || row.difficulty === "advanced" || row.difficulty === "expert"
      ? row.difficulty
      : "intermediate"

  return {
    id: String(row.id ?? ""),
    slug: String(row.slug ?? ""),
    name: String(row.name ?? ""),
    description: String(row.description ?? ""),
    category,
    language,
    difficulty,
    source_code: String(row.source_code ?? ""),
    tags: Array.isArray(row.tags) ? row.tags.map((t) => String(t)) : [],
    visibility: row.visibility === "org" ? "org" : "public",
    zenodo_doi: typeof row.zenodo_doi === "string" ? row.zenodo_doi : null,
    verified_disposition_id:
      typeof row.verified_disposition_id === "string" ? row.verified_disposition_id : null,
    is_verified: Boolean(row.is_verified),
    fork_count: typeof row.fork_count === "number" ? row.fork_count : 0,
    source: "registry",
  }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const category = (url.searchParams.get("category") ?? "").trim().toLowerCase()
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase()
  const visibility = (url.searchParams.get("visibility") ?? "all").trim().toLowerCase()
  const orgId = (url.searchParams.get("orgId") ?? "").trim()

  const registryPackages: MarketplacePackageView[] = []

  const native = identityBackend() === "neon"
  const sessionClient = native ? null : await workspaceClient({ writable: false })
  const reader = native ? null : sessionClient ?? publicReadClient()

  if (native) {
    try {
      const org = orgId && UUID_RE.test(orgId) ? orgId : undefined
      const actor = org ? await publicationActor((await signedIn(request)).user.id, org) : undefined
      registryPackages.push(...(await catalog(actor, org)).map(mapRegistryRow))
    } catch (error) {
      return neonRouteFailure(error)
    }
  }

  if (reader) {
    const query = reader
      .from("marketplace_packages")
      .select(
        "id, slug, name, description, category, language, difficulty, source_code, tags, visibility, zenodo_doi, verified_disposition_id, is_verified, fork_count",
      )
      .order("updated_at", { ascending: false })
      .limit(100)

    if (orgId && UUID_RE.test(orgId) && sessionClient) {
      query.or(`visibility.eq.public,org_id.eq.${orgId}`)
    } else {
      query.eq("visibility", "public")
    }

    const { data } = await query
    if (Array.isArray(data)) {
      for (const row of data) {
        registryPackages.push(mapRegistryRow(row as Record<string, unknown>))
      }
    }
  }

  const combined = [...registryPackages, ...BUILTIN_MARKETPLACE_PACKAGES].filter((pkg) => {
    if (category && category !== "all" && pkg.category !== category) return false
    if (visibility === "public" && pkg.visibility !== "public") return false
    if (visibility === "org" && pkg.visibility !== "org") return false
    if (q) {
      const hay = `${pkg.name} ${pkg.slug} ${pkg.description} ${pkg.tags.join(" ")}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  return jsonNoStore({
    ok: true,
    packages: combined,
    counts: {
      total: combined.length,
      builtin: combined.filter((p) => p.source === "builtin").length,
      registry: combined.filter((p) => p.source === "registry").length,
    },
  })
}

export async function POST(request: NextRequest) {
  let auth: SignedIn
  try {
    auth = await signedIn(request, true)
  } catch (error) {
    return neonRouteFailure(error)
  }
  const { user, supabase } = auth

  const rawText = await request.text()
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: Record<string, unknown>
  try {
    const parsedJson = JSON.parse(rawText) as unknown
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      return jsonNoStore({ error: "JSON object required" }, 400)
    }
    body = parsedJson as Record<string, unknown>
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  if (body.action === "fork") {
    const parsedFork = ForkPackageSchema.safeParse(body)
    if (!parsedFork.success) {
      return jsonNoStore({ error: "Invalid fork request", details: parsedFork.error.flatten() }, 400)
    }

    const { orgId, workspaceId, packageId, newName } = parsedFork.data
    if (!supabase) {
      try {
        const actor = await publicationActor(user.id, orgId, true)
        const builtin = BUILTIN_MARKETPLACE_PACKAGES.find(p => p.id === packageId)
        if (!builtin && !UUID_RE.test(packageId)) return jsonNoStore({ error: "Package not found" }, 404)
        return jsonNoStore(await forkPackage(actor, parsedFork.data, builtin), 201)
      } catch (error) {
        return neonRouteFailure(error)
      }
    }
    let target: MarketplacePackageView | null = null
    let isRegistry = false

    if (packageId.startsWith("builtin:")) {
      target = BUILTIN_MARKETPLACE_PACKAGES.find((p) => p.id === packageId) ?? null
    } else if (UUID_RE.test(packageId)) {
      const { data: row } = await supabase
        .from("marketplace_packages")
        .select(
          "id, slug, name, description, category, language, difficulty, source_code, tags, visibility, zenodo_doi, verified_disposition_id, is_verified, fork_count",
        )
        .eq("id", packageId)
        .single()
      if (row) {
        target = mapRegistryRow(row as Record<string, unknown>)
        isRegistry = true
      }
    }

    if (!target) {
      return jsonNoStore({ error: "Marketplace package not found or not accessible" }, 404)
    }

    const projectName = (newName ?? `${target.name} (Fork)`).slice(0, 160)
    const { data: project, error: projectErr } = await supabase
      .from("projects")
      .insert({
        org_id: orgId,
        workspace_id: workspaceId,
        name: projectName,
        description: target.description,
        language: target.language,
        created_by: user.id,
      })
      .select("id, org_id, workspace_id, name, language, created_at")
      .single()

    if (projectErr || !project) {
      return jsonNoStore({ error: "Unable to fork package into workspace", detail: projectErr?.message }, 403)
    }

    const ext = target.language === "openqasm3" ? "qasm" : target.language === "python" ? "py" : "dna"
    const contentSha256 = createHash("sha256").update(target.source_code, "utf8").digest("hex")
    await supabase.from("workspace_sync_blobs").upsert(
      {
        org_id: orgId,
        workspace_id: workspaceId,
        file_path: `${target.slug}.${ext}`,
        content_sha256: contentSha256,
        storage_object_path: `inline://projects/${project.id}/${target.slug}.${ext}`,
        git_branch: "main",
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "org_id,workspace_id,file_path" },
    )

    let forkCount = target.fork_count
    if (isRegistry) {
      const { data: incremented } = await supabase.rpc("increment_marketplace_fork", {
        target_package_id: target.id,
      })
      if (typeof incremented === "number") forkCount = incremented
    }

    return jsonNoStore(
      {
        ok: true,
        project,
        forkCount,
        sourceSha256: contentSha256,
        editorUrl: "/ide-platform/editor",
      },
      201,
    )
  }

  const parsedPublish = PublishPackageSchema.safeParse(body)
  if (!parsedPublish.success) {
    return jsonNoStore({ error: "Invalid publish payload", details: parsedPublish.error.flatten() }, 400)
  }

  const input = parsedPublish.data
  if (!supabase) {
    try {
      const actor = await publicationActor(user.id, input.orgId, true)
      const row = await publishPackage(actor, input)
      if (!row) return jsonNoStore({ error: "Package slug already exists" }, 409)
      return jsonNoStore({ ok: true, package: mapRegistryRow(row) }, 201)
    } catch (error) {
      return neonRouteFailure(error)
    }
  }
  let isVerified = false
  let verifiedDispositionId: string | null = null

  if (input.verifiedDispositionId) {
    const { data: verifiedRow } = await supabase
      .from("verified_dispositions")
      .select("id, verified_status")
      .eq("id", input.verifiedDispositionId)
      .eq("org_id", input.orgId)
      .single()

    if (!verifiedRow || verifiedRow.verified_status !== "VERIFIED") {
      return jsonNoStore(
        { error: "verifiedDispositionId does not reference a VERIFIED disposition in this organization" },
        422,
      )
    }
    isVerified = true
    verifiedDispositionId = verifiedRow.id
  }

  const { data: created, error: insertError } = await supabase
    .from("marketplace_packages")
    .insert({
      org_id: input.orgId,
      project_id: input.projectId ?? null,
      slug: input.slug,
      name: input.name,
      description: input.description,
      category: input.category,
      language: input.language,
      difficulty: input.difficulty,
      source_code: input.sourceCode,
      tags: input.tags,
      visibility: input.visibility,
      zenodo_doi: input.zenodoDoi ?? null,
      verified_disposition_id: verifiedDispositionId,
      is_verified: isVerified,
      created_by: user.id,
    })
    .select(
      "id, slug, name, description, category, language, difficulty, source_code, tags, visibility, zenodo_doi, verified_disposition_id, is_verified, fork_count",
    )
    .single()

  if (insertError || !created) {
    return jsonNoStore({ error: "Failed to publish package", detail: insertError?.message }, 403)
  }

  await supabase.from("org_audit_logs").insert({
    org_id: input.orgId,
    actor_id: user.id,
    event_type: "marketplace.package_published",
    resource_type: "marketplace_package",
    resource_id: String(created.id),
    governance_tier: input.visibility === "public" ? 2 : 1,
    summary: `Published ${input.visibility} package ${input.slug} (verified=${isVerified})`,
  })

  return jsonNoStore({ ok: true, package: mapRegistryRow(created as Record<string, unknown>) }, 201)
}

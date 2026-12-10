import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { resolveTenantProviderToken } from "@/lib/osiris/oauth-providers"
import { ensureUserWorkspaceProvisioned } from "@/lib/osiris/onboarding-server"
import {
  deriveSearchQuery,
  fuseRankedResearchItems,
  searchGithubTwoPass,
  searchZenodoTwoPass,
} from "@/lib/osiris/research-radar"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_RADAR_BODY_BYTES = 24_576
const NO_STORE = { "Cache-Control": "no-store" }

const RadarRequestSchema = z.object({
  orgId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine((v) => v === undefined || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v), {
      message: "Invalid orgId UUID",
    }),
  query: z.string().min(2).max(300).optional(),
  activeFile: z.string().max(256).optional(),
  activeSource: z.string().max(12_000).optional(),
  limit: z.number().int().min(1).max(15).default(6),
})

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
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
  if (Buffer.byteLength(rawText, "utf8") > MAX_RADAR_BODY_BYTES) {
    return jsonNoStore({ error: "Request body exceeds maximum size limit" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = RadarRequestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid radar request", issues: parsed.error.issues }, 400)
  }

  let { orgId } = parsed.data
  const { query, activeFile, activeSource, limit } = parsed.data

  if (!orgId) {
    const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
      id: user.id,
      email: user.email,
    })
    orgId = provisioned.orgId
  }

  const { data: org } = await supabase.from("organizations").select("id").eq("id", orgId).single()
  if (!org) return jsonNoStore({ error: "Organization access denied" }, 403)

  const searchQuery = deriveSearchQuery(query, activeFile, activeSource)

  // Resolve decrypted per-tenant OAuth/BYOK tokens from public.tenant_provider_secrets,
  // falling back cleanly to optional server env tokens or public search.
  const [zenodoToken, githubToken] = await Promise.all([
    resolveTenantProviderToken(supabase, orgId, "zenodo", process.env.ZENODO_ACCESS_TOKEN || process.env.ZENODO_TOKEN),
    resolveTenantProviderToken(supabase, orgId, "github", process.env.GITHUB_ACCESS_TOKEN || process.env.GITHUB_TOKEN),
  ])

  const [zenodoTwoPass, githubTwoPass] = await Promise.all([
    searchZenodoTwoPass({
      query: searchQuery,
      activeFile,
      activeSource,
      limit,
      token: zenodoToken,
    }),
    searchGithubTwoPass({
      query: searchQuery,
      activeFile,
      activeSource,
      limit,
      token: githubToken,
    }),
  ])

  const combined = fuseRankedResearchItems({
    canonicalItems: [
      ...zenodoTwoPass.items.filter((i) => i.matchedPass === "canonical"),
      ...githubTwoPass.items.filter((i) => i.matchedPass === "canonical"),
    ],
    ecosystemItems: [
      ...zenodoTwoPass.items.filter((i) => i.matchedPass !== "canonical"),
      ...githubTwoPass.items.filter((i) => i.matchedPass !== "canonical"),
    ],
    limit: limit * 2,
  })

  return jsonNoStore({
    query: searchQuery,
    decomposedQueries: zenodoTwoPass.decomposed,
    authSources: {
      zenodo: zenodoToken ? "authenticated" : "public",
      github: githubToken ? "authenticated" : "public",
    },
    zenodo: zenodoTwoPass.items,
    github: githubTwoPass.items,
    combined,
  })
}

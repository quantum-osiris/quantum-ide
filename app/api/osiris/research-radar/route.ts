import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { signedIn, storageFailure } from "@/lib/neon/identity"
import { copilotScope } from "@/lib/neon/copilot-scope"
import { vaultSecret } from "@/lib/neon/runs"
import { horusBody } from "@/lib/neon/horus-access"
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
  expectedOwner: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  query: z.string().min(2).max(300).optional(),
  activeFile: z.string().max(256).optional(),
  activeSource: z.string().max(12_000).optional(),
  limit: z.number().int().min(1).max(15).default(6),
})

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function POST(request: NextRequest) {
  const auth = await signedIn(request, true).catch(storageFailure)
  if (auth instanceof Response) return auth
  const { user, supabase } = auth
  let body: unknown
  if (!supabase) {
    try { body = await horusBody(request, MAX_RADAR_BODY_BYTES) }
    catch (error) { return storageFailure(error) }
  } else {
    const rawText = await request.text().catch(() => "")
    if (Buffer.byteLength(rawText, "utf8") > MAX_RADAR_BODY_BYTES) {
      return jsonNoStore({ error: "Request body exceeds maximum size limit" }, 413)
    }
    try { body = JSON.parse(rawText) }
    catch { return jsonNoStore({ error: "Invalid JSON body" }, 400) }
  }

  const parsed = RadarRequestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid radar request", issues: parsed.error.issues }, 400)
  }

  let { orgId } = parsed.data
  const { query, activeFile, activeSource, limit } = parsed.data

  let zenodoToken: string | undefined, githubToken: string | undefined
  if (!supabase) {
    const { workspaceId, expectedOwner } = parsed.data
    if (!orgId || !workspaceId || expectedOwner !== user.id) {
      return jsonNoStore({ error: "SESSION_SCOPE_MISMATCH" }, 403)
    }
    try {
      const scope = await copilotScope(user.id, { orgId, workspaceId })
      // Never substitute the platform's credentials for this organization's.
      const vault = { secret: (org: string, provider: string) => vaultSecret(scope.actor, org, provider) }
      ;[zenodoToken, githubToken] = await Promise.all([
        resolveTenantProviderToken(vault, scope.orgId, "zenodo"),
        resolveTenantProviderToken(vault, scope.orgId, "github"),
      ])
    } catch (error) { return storageFailure(error) }
  } else {
    if (!orgId) {
      const provisioned = await ensureUserWorkspaceProvisioned(supabase, { id: user.id, email: user.email })
      orgId = provisioned.orgId
    }
    const { data: org } = await supabase.from("organizations").select("id").eq("id", orgId).single()
    if (!org) return jsonNoStore({ error: "Organization access denied" }, 403)
    ;[zenodoToken, githubToken] = await Promise.all([
      resolveTenantProviderToken(supabase, orgId, "zenodo", process.env.ZENODO_ACCESS_TOKEN || process.env.ZENODO_TOKEN),
      resolveTenantProviderToken(supabase, orgId, "github", process.env.GITHUB_ACCESS_TOKEN || process.env.GITHUB_TOKEN),
    ])
  }
  const searchQuery = deriveSearchQuery(query, activeFile, activeSource)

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
    status: { zenodo: zenodoTwoPass.status, github: githubTwoPass.status },
    zenodo: zenodoTwoPass.items,
    github: githubTwoPass.items,
    combined,
  })
}

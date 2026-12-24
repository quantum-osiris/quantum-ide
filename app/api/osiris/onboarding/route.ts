import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import { ensureUserWorkspaceProvisioned } from "@/lib/osiris/onboarding-server"
import type { OnboardingSteps } from "@/lib/osiris/onboarding"
import { VAULT_PROVIDER_IDS } from "@/lib/osiris/oauth-providers"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 4_096
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

const PatchOnboardingSchema = z.object({
  ranSimulation: z.boolean().optional(),
  usedCopilot: z.boolean().optional(),
  connectedProvider: z.boolean().optional(),
  dismissed: z.boolean().optional(),
})

interface StoredOnboardingMeta {
  ranSimulation?: boolean
  usedCopilot?: boolean
  connectedProvider?: boolean
  dismissed?: boolean
}

function readStoredMeta(userMetadata: unknown): StoredOnboardingMeta {
  if (!userMetadata || typeof userMetadata !== "object") return {}
  const raw = (userMetadata as Record<string, unknown>).osiris_onboarding
  if (!raw || typeof raw !== "object") return {}
  const m = raw as Record<string, unknown>
  return {
    ranSimulation: m.ranSimulation === true,
    usedCopilot: m.usedCopilot === true,
    connectedProvider: m.connectedProvider === true,
    dismissed: m.dismissed === true,
  }
}

export async function GET() {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  const storedMeta = readStoredMeta(user.user_metadata)

  let { data: membership } = await supabase
    .from("organization_members")
    .select("org_id")
    .eq("user_id", user.id)
    .order("joined_at", { ascending: true })
    .limit(1)
    .maybeSingle()

  // Auto-provision default org + workspace + starter project idempotently so
  // signed-in users never land on a page with null orgId/workspaceId.
  if (!membership?.org_id) {
    try {
      const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
        id: user.id,
        email: user.email,
      })
      membership = { org_id: provisioned.orgId }
    } catch {
      return jsonNoStore({
        ok: true,
        onboarded: false,
        orgId: null,
        workspaceId: null,
        projectId: null,
        dismissed: Boolean(storedMeta.dismissed),
        steps: {
          ranSimulation: Boolean(storedMeta.ranSimulation),
          usedCopilot: Boolean(storedMeta.usedCopilot),
          connectedProvider: Boolean(storedMeta.connectedProvider),
        } satisfies OnboardingSteps,
      })
    }
  }

  const orgId = String(membership.org_id)
  const [wsRes, projRes, runRes, copilotRes, secretRes] = await Promise.all([
    supabase
      .from("workspaces")
      .select("id")
      .eq("org_id", orgId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("projects")
      .select("id")
      .eq("org_id", orgId)
      .eq("archived", false)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    supabase.from("cli_runs").select("id").eq("org_id", orgId).limit(1).maybeSingle(),
    supabase.from("copilot_sessions").select("id").eq("org_id", orgId).limit(1).maybeSingle(),
    supabase
      .from("tenant_provider_secrets")
      .select("id")
      .eq("org_id", orgId)
      .in("provider", VAULT_PROVIDER_IDS)
      .is("revoked_at", null)
      .limit(1)
      .maybeSingle(),
  ])

  let resolvedWorkspaceId = wsRes.data?.id ? String(wsRes.data.id) : null
  let resolvedProjectId = projRes.data?.id ? String(projRes.data.id) : null

  if (!resolvedWorkspaceId || !resolvedProjectId) {
    try {
      const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
        id: user.id,
        email: user.email,
      })
      resolvedWorkspaceId = provisioned.workspaceId
      resolvedProjectId = provisioned.projectId
    } catch {
      /* non-fatal */
    }
  }

  const steps: OnboardingSteps = {
    ranSimulation: Boolean(storedMeta.ranSimulation || runRes.data?.id),
    usedCopilot: Boolean(storedMeta.usedCopilot || copilotRes.data?.id),
    connectedProvider: Boolean(storedMeta.connectedProvider || secretRes.data?.id),
  }

  return jsonNoStore({
    ok: true,
    onboarded: true,
    email: user.email ?? null,
    orgId,
    workspaceId: resolvedWorkspaceId,
    projectId: resolvedProjectId,
    dismissed: Boolean(storedMeta.dismissed),
    steps,
  })
}

export async function POST() {
  const supabase = await workspaceClient({ writable: true })
  if (!supabase) {
    return jsonNoStore({ error: "Workspace store not configured", error_code: "WORKSPACE_UNCONFIGURED" }, 503)
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) return jsonNoStore({ error: "Unauthorized" }, 401)

  try {
    const provisioned = await ensureUserWorkspaceProvisioned(supabase, {
      id: user.id,
      email: user.email,
    })
    const storedMeta = readStoredMeta(user.user_metadata)
    return jsonNoStore({
      ok: true,
      onboarded: true,
      created: provisioned.created,
      orgId: provisioned.orgId,
      workspaceId: provisioned.workspaceId,
      projectId: provisioned.projectId,
      starterFiles: provisioned.starterFiles,
      dismissed: Boolean(storedMeta.dismissed),
      steps: {
        ranSimulation: Boolean(storedMeta.ranSimulation),
        usedCopilot: Boolean(storedMeta.usedCopilot),
        connectedProvider: Boolean(storedMeta.connectedProvider),
      } satisfies OnboardingSteps,
    })
  } catch (err) {
    return jsonNoStore(
      { error: err instanceof Error ? err.message : "Failed to provision starter workspace" },
      500,
    )
  }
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

  const parsed = PatchOnboardingSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid onboarding update", details: parsed.error.flatten() }, 400)
  }

  const current = readStoredMeta(user.user_metadata)
  const next: StoredOnboardingMeta = {
    ranSimulation: parsed.data.ranSimulation ?? current.ranSimulation ?? false,
    usedCopilot: parsed.data.usedCopilot ?? current.usedCopilot ?? false,
    connectedProvider: parsed.data.connectedProvider ?? current.connectedProvider ?? false,
    dismissed: parsed.data.dismissed ?? current.dismissed ?? false,
  }

  const { error: updateErr } = await supabase.auth.updateUser({
    data: { osiris_onboarding: next },
  })
  if (updateErr) {
    return jsonNoStore({ error: updateErr.message }, 500)
  }

  return jsonNoStore({
    ok: true,
    dismissed: Boolean(next.dismissed),
    steps: {
      ranSimulation: Boolean(next.ranSimulation),
      usedCopilot: Boolean(next.usedCopilot),
      connectedProvider: Boolean(next.connectedProvider),
    } satisfies OnboardingSteps,
  })
}

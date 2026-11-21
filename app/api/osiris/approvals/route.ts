import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import { workspaceClient } from "@/lib/osiris-hosted-workspace/session"
import {
  DEFAULT_APPROVAL_TTL_SECONDS,
  hashCommandArgs,
  issueApprovalToken,
} from "@/lib/osiris/approval-token"
import {
  COMMAND_TIERS,
  OsirisCliCommandSchema,
  commandShots,
  isHardwareCommand,
} from "@/lib/osiris/cli-contracts"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_APPROVAL_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

const ApprovalRequestSchema = z.object({
  orgId: z.string().uuid(),
  command: OsirisCliCommandSchema,
})

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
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

  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_APPROVAL_BODY_BYTES) {
    return jsonNoStore({ error: "Request body exceeds limit" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = ApprovalRequestSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid approval request", details: parsed.error.flatten() }, 400)
  }

  const { orgId, command } = parsed.data
  const tier = COMMAND_TIERS[command.cmd]

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership) {
    return jsonNoStore({ error: "Organization access denied" }, 403)
  }

  if (tier === 3 && !["owner", "admin", "operator"].includes(membership.role)) {
    return jsonNoStore(
      { error: `Tier 3 approval for '${command.cmd}' requires owner, admin, or operator role.` },
      403,
    )
  }

  const secret = process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim()
  if (!secret || secret.length < 24) {
    return jsonNoStore(
      {
        error: "OSIRIS_APPROVAL_HMAC_SECRET is not configured on this server.",
        error_code: "BACKEND_REQUIRED",
      },
      503,
    )
  }

  const argsHash = hashCommandArgs(command)
  const { token, claims } = issueApprovalToken(
    {
      orgId,
      userId: user.id,
      command: command.cmd,
      argsHash,
      ttlSeconds: DEFAULT_APPROVAL_TTL_SECONDS,
    },
    secret,
  )

  const shots = commandShots(command)
  const hardware = isHardwareCommand(command)

  return jsonNoStore({
    approvalToken: token,
    jti: claims.jti,
    tier,
    command: command.cmd,
    argsHash,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
    estimate: {
      shots,
      hardware,
      estimatedUsd: hardware ? Number(((shots / 1000) * 0.35).toFixed(2)) : 0,
    },
  })
}

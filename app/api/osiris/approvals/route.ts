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
import {
  ZENODO_PUBLISH_COMMAND,
  zenodoApprovalArgsHash,
} from "@/lib/osiris/zenodo-deposit"
import {
  COUNCIL_APPROVAL_COMMAND,
  councilApprovalArgsHash,
  estimateCouncilBudget,
} from "@/lib/osiris/council-runner"
import {
  HARD_MAX_QUANTINUUM_SHOTS,
  QUANTINUUM_APPROVAL_COMMAND,
  QuantinuumTargetSchema,
  quantinuumApprovalArgsHash,
} from "@/lib/osiris/providers/quantinuum"
import {
  GITHUB_PR_EXPORT_COMMAND,
  GitHubBranchSchema,
  GitHubRepoSchema,
  SafeArtifactStemSchema,
  githubPrExportApprovalArgsHash,
} from "@/lib/osiris/github-sync"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_APPROVAL_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

const CliApprovalSchema = z.object({
  orgId: z.string().uuid(),
  command: OsirisCliCommandSchema,
})

const ZenodoApprovalSchema = z.object({
  orgId: z.string().uuid(),
  zenodoPublish: z.object({
    projectId: z.string().uuid(),
    dispositionId: z.string().uuid().optional(),
    environment: z.enum(["sandbox", "production"]).default("production"),
    publishImmediately: z.boolean().default(true),
    title: z.string().min(4).max(250),
  }),
})

const CouncilApprovalSchema = z.object({
  orgId: z.string().uuid(),
  councilRun: z.object({
    objective: z.string().min(8).max(4000),
    maxIterations: z.number().int().min(1).max(5).default(3),
    tokenBudget: z.number().int().min(500).max(100_000).default(12_000),
    shots: z.number().int().min(64).max(16_384).default(1024),
  }),
})

const QuantinuumApprovalSchema = z.object({
  orgId: z.string().uuid(),
  quantinuumSubmit: z.object({
    target: QuantinuumTargetSchema,
    sourceSha256: z.string().regex(/^[0-9a-f]{64}$/),
    shots: z.number().int().min(1).max(HARD_MAX_QUANTINUUM_SHOTS),
    maxHqc: z.number().min(0).max(500).default(50),
  }),
})

const GitHubPrExportApprovalSchema = z.object({
  orgId: z.string().uuid(),
  githubPrExport: z.object({
    repo: GitHubRepoSchema,
    baseBranch: GitHubBranchSchema.default("main"),
    headBranch: GitHubBranchSchema,
    artifactBasePath: SafeArtifactStemSchema,
    receiptSha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
})

const ApprovalRequestSchema = z.union([
  CliApprovalSchema,
  ZenodoApprovalSchema,
  CouncilApprovalSchema,
  QuantinuumApprovalSchema,
  GitHubPrExportApprovalSchema,
])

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

  const data = parsed.data
  const { orgId } = data
  const zenodoReq = "zenodoPublish" in data ? data.zenodoPublish : null
  const councilReq = "councilRun" in data ? data.councilRun : null
  const quantinuumReq = "quantinuumSubmit" in data ? data.quantinuumSubmit : null
  const githubPrReq = "githubPrExport" in data ? data.githubPrExport : null
  const cliCmd = "command" in data ? data.command : null
  const tier = zenodoReq || councilReq || quantinuumReq || githubPrReq ? 3 : COMMAND_TIERS[cliCmd!.cmd]
  const commandName = zenodoReq
    ? ZENODO_PUBLISH_COMMAND
    : councilReq
      ? COUNCIL_APPROVAL_COMMAND
      : quantinuumReq
        ? QUANTINUUM_APPROVAL_COMMAND
        : githubPrReq
          ? GITHUB_PR_EXPORT_COMMAND
          : cliCmd!.cmd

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
      { error: `Tier 3 approval for '${commandName}' requires owner, admin, or operator role.` },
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

  const argsHash = zenodoReq
    ? zenodoApprovalArgsHash(zenodoReq)
    : councilReq
      ? councilApprovalArgsHash({ orgId, ...councilReq })
      : quantinuumReq
        ? quantinuumApprovalArgsHash({ orgId, ...quantinuumReq })
        : githubPrReq
          ? githubPrExportApprovalArgsHash(githubPrReq)
          : hashCommandArgs(cliCmd!)

  const { token, claims } = issueApprovalToken(
    {
      orgId,
      userId: user.id,
      command: commandName,
      argsHash,
      ttlSeconds: DEFAULT_APPROVAL_TTL_SECONDS,
    },
    secret,
  )

  const councilEst = councilReq ? estimateCouncilBudget(councilReq) : null
  const shots = cliCmd ? commandShots(cliCmd) : quantinuumReq?.shots ?? councilEst?.estimatedShots ?? 0
  const hardware = cliCmd ? isHardwareCommand(cliCmd) : Boolean(quantinuumReq)

  return jsonNoStore({
    approvalToken: token,
    jti: claims.jti,
    tier,
    command: commandName,
    argsHash,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
    estimate: {
      shots,
      hardware,
      estimatedUsd: hardware
        ? Number(((shots / 1000) * 0.35).toFixed(2))
        : councilEst?.estimatedUsd ?? 0,
      maxTokens: councilEst?.maxTokens,
      permanentDoi: Boolean(zenodoReq && zenodoReq.environment === "production"),
    },
  })
}

import { createHash, randomUUID } from "node:crypto"
import { generateText } from "ai"
import { NextResponse, type NextRequest } from "next/server"
import { serviceRequest, service, consumeApproval } from "@/lib/neon/services"
import { resolveCopilotModel } from "@/lib/osiris/ai-model-resolver"
import { verifyApprovalToken } from "@/lib/osiris/approval-token"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  COUNCIL_APPROVAL_COMMAND,
  CouncilLaunchSchema,
  councilApprovalArgsHash,
  estimateCouncilBudget,
  runAutonomousCouncil,
} from "@/lib/osiris/council-runner"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 65_536
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET(request: NextRequest) {
  return serviceRequest(request, async ({ user, supabase }) => {
    const url = new URL(request.url)
    const orgId = url.searchParams.get("orgId") ?? ""
    const runId = url.searchParams.get("runId") ?? ""

    if (!UUID_RE.test(orgId)) {
      return jsonNoStore({ error: "Valid orgId query parameter is required" }, 400)
    }

    if (!supabase)
      return service(user.id, orgId, "member", async (tx) => {
        if (runId && !UUID_RE.test(runId)) return jsonNoStore({ error: "Invalid runId UUID" }, 400)
        const runs = await tx.query(
          `select id,org_id,workspace_id,project_id,objective,status,max_iterations,iterations_completed,
        token_budget,tokens_used,final_disposition_id,proposed_patch,receipt_hash,created_at,completed_at
        from qal.council_runs where org_id=$1 order by created_at desc limit 25`,
          [orgId],
        )
        const turns = runId
          ? (
              await tx.query(
                `select id,council_run_id,turn_index,agent_role,verdict,summary,content,tool_calls,
        tokens_used,artifact_sha256,created_at from qal.council_turns where org_id=$1 and council_run_id=$2 order by turn_index`,
                [orgId, runId],
              )
            ).rows
          : undefined
        return jsonNoStore({ ok: true, runs: runs.rows, turns })
      })
    const { data: runs, error: runsErr } = await supabase
      .from("council_runs")
      .select(
        "id, org_id, workspace_id, project_id, objective, status, max_iterations, iterations_completed, token_budget, tokens_used, final_disposition_id, proposed_patch, receipt_hash, created_at, completed_at",
      )
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(25)

    if (runsErr) {
      return jsonNoStore({ error: "Failed to load council runs", detail: runsErr.message }, 500)
    }

    if (!runId) {
      return jsonNoStore({ ok: true, runs: runs ?? [] })
    }

    if (!UUID_RE.test(runId)) {
      return jsonNoStore({ error: "Invalid runId UUID" }, 400)
    }

    const { data: turns, error: turnsErr } = await supabase
      .from("council_turns")
      .select(
        "id, council_run_id, turn_index, agent_role, verdict, summary, content, tool_calls, tokens_used, artifact_sha256, created_at",
      )
      .eq("org_id", orgId)
      .eq("council_run_id", runId)
      .order("turn_index", { ascending: true })

    if (turnsErr) {
      return jsonNoStore({ error: "Failed to load council turns", detail: turnsErr.message }, 500)
    }

    return jsonNoStore({ ok: true, runs: runs ?? [], turns: turns ?? [] })
  })
}

export async function POST(request: NextRequest) {
  return serviceRequest(request, async ({ user, supabase }) => {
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

    const parsed = CouncilLaunchSchema.safeParse(body)
    if (!parsed.success) {
      return jsonNoStore({ error: "Invalid council launch request", details: parsed.error.flatten() }, 400)
    }

    const input = parsed.data
    const argsHash = councilApprovalArgsHash({
      orgId: input.orgId,
      objective: input.objective,
      maxIterations: input.maxIterations,
      tokenBudget: input.tokenBudget,
      shots: input.shots,
    })
    const estimate = estimateCouncilBudget({
      maxIterations: input.maxIterations,
      tokenBudget: input.tokenBudget,
      shots: input.shots,
    })

    // Tier 3 governance check: verify owner/admin/operator role + single-use signed approvalToken.
    const { data: membership } = !supabase
      ? await service(user.id, input.orgId, "operator", async (tx) => ({
          data: (await tx.query("select qal.role_in($1) as role", [input.orgId])).rows[0],
        }))
      : await supabase
          .from("organization_members")
          .select("role")
          .eq("org_id", input.orgId)
          .eq("user_id", user.id)
          .single()

    if (!membership || !["owner", "admin", "operator"].includes(membership.role)) {
      return jsonNoStore(
        { error: "Forbidden: launching autonomous council runs requires owner, admin, or operator role" },
        403,
      )
    }

    const hmacSecret = process.env.OSIRIS_APPROVAL_HMAC_SECRET?.trim()
    if (!input.approvalToken) {
      return jsonNoStore(
        {
          error: "Tier 3 approvalToken is required before launching an autonomous multi-agent council run.",
          tier: 3,
          requiresApproval: true,
          command: COUNCIL_APPROVAL_COMMAND,
          argsHash,
          estimate,
        },
        409,
      )
    }

    if (!hmacSecret || hmacSecret.length < 24) {
      return jsonNoStore(
        { error: "OSIRIS_APPROVAL_HMAC_SECRET is not configured on this server", error_code: "BACKEND_REQUIRED" },
        503,
      )
    }

    const verified = verifyApprovalToken(
      input.approvalToken,
      { orgId: input.orgId, userId: user.id, command: COUNCIL_APPROVAL_COMMAND, argsHash },
      hmacSecret,
    )
    if (!verified.ok) {
      return jsonNoStore(
        {
          error: verified.reason,
          tier: 3,
          requiresApproval: true,
          command: COUNCIL_APPROVAL_COMMAND,
          argsHash,
          estimate,
        },
        409,
      )
    }

    if (!supabase)
      return service(user.id, input.orgId, "operator", async (tx) => {
        await consumeApproval(tx, input.orgId, verified.claims, COUNCIL_APPROVAL_COMMAND, argsHash)
        const outcome = runAutonomousCouncil(input)
        const councilRunId = randomUUID()
        const {
          rows: [{ id: dispositionId }],
        } = await tx.query(
          `insert into qal.osiris_dispositions(org_id,project_id,council_task_id,objective_sha256,objective_excerpt,decision,
          reason,aiden_verdict,allow_cloud,receipt_kind,receipt_hash,executed,created_by)
          values($1,$2,$3,$4,$5,$6,$7,$8,false,'agents.council',$9,false,qal.actor()) returning id`,
          [
            input.orgId,
            input.projectId ?? null,
            `council-${councilRunId}`,
            outcome.objectiveSha256,
            input.objective.slice(0, 280),
            outcome.dispositionDecision,
            `[SIM] IRIS=${outcome.irisVerdict} hardware=false`,
            outcome.aidenVerdict,
            outcome.receiptHash,
          ],
        )
        await tx.query(
          `insert into qal.council_runs(id,org_id,workspace_id,project_id,objective,status,max_iterations,
        token_budget,created_by,iterations_completed,tokens_used,final_disposition_id,proposed_patch,receipt_hash,completed_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,qal.actor(),$9,$10,$11,$12,$13,now())`,
          [
            councilRunId,
            input.orgId,
            input.workspaceId ?? null,
            input.projectId ?? null,
            input.objective,
            outcome.status,
            input.maxIterations,
            input.tokenBudget,
            outcome.iterationsCompleted,
            outcome.tokensUsed,
            dispositionId,
            outcome.proposedPatch || null,
            outcome.receiptHash,
          ],
        )
        await tx.query(
          `insert into qal.council_turns(org_id,council_run_id,turn_index,agent_role,verdict,summary,content,tool_calls,tokens_used,artifact_sha256)
        select $1,$2,t."turnIndex",t."agentRole",t.verdict,t.summary,t.content,t."toolCalls",t."tokensUsed",t."artifactSha256"
        from jsonb_to_recordset($3) t("turnIndex" int,"agentRole" text,verdict text,summary text,content text,"toolCalls" jsonb,"tokensUsed" int,"artifactSha256" text)`,
          [input.orgId, councilRunId, JSON.stringify(outcome.turns)],
        )
        return jsonNoStore({ ok: true, councilRunId, dispositionId, streamChannel: null, outcome }, 201)
      })
    const { error: replayErr } = await supabase.from("approval_tokens_used").insert({
      jti: verified.claims.jti,
      org_id: input.orgId,
      user_id: user.id,
      command: COUNCIL_APPROVAL_COMMAND,
      args_hash: argsHash,
      expires_at: new Date(verified.claims.exp * 1000).toISOString(),
    })
    if (replayErr) {
      return jsonNoStore(
        { error: "Approval token has already been used or could not be recorded", tier: 3, requiresApproval: true },
        409,
      )
    }

    const councilRunId = randomUUID()
    const { error: createErr } = await supabase.from("council_runs").insert({
      id: councilRunId,
      org_id: input.orgId,
      workspace_id: input.workspaceId ?? null,
      project_id: input.projectId ?? null,
      objective: input.objective,
      status: "running",
      max_iterations: input.maxIterations,
      token_budget: input.tokenBudget,
      created_by: user.id,
    })

    if (createErr) {
      return jsonNoStore({ error: "Failed to initialize council run", detail: createErr.message }, 403)
    }

    const outcome = runAutonomousCouncil(input)

    // Enrich AURA & IRIS synthesis with live AI reasoning when an LLM gateway is configured,
    // while keeping AIDEN's compiler/simulator verification & IRIS claims-firewall strictly deterministic.
    try {
      const resolvedModel = await resolveCopilotModel(supabase, input.orgId)
      if (resolvedModel && outcome.turns.length >= 3) {
        const auraTurn = outcome.turns.find((t) => t.agentRole === "AURA")
        const aidenTurn = outcome.turns.find((t) => t.agentRole === "AIDEN")
        const irisTurn = outcome.turns.find((t) => t.agentRole === "IRIS")
        if (auraTurn && aidenTurn && irisTurn) {
          const aiBrief = await generateText({
            model: resolvedModel.model,
            maxOutputTokens: 360,
            system:
              "You are the Quantum Agent Lab verification council. Provide a concise 4-bullet technical audit of the compiled circuit and simulation below. Never invent hardware results; keep SIMULATED (hardware=false) explicit.",
            prompt: `Objective: ${input.objective}\n\nAIDEN compiler/sim report:\n${aidenTurn.content}\n\nProposed patch:\n${outcome.proposedPatch.slice(0, 1800)}`,
          })
          if (aiBrief.text.trim()) {
            irisTurn.content = `${irisTurn.content}\n\n[LLM Audit · ${resolvedModel.modelId}]\n${aiBrief.text.trim()}`
            irisTurn.artifactSha256 = createHash("sha256").update(irisTurn.content, "utf8").digest("hex")
          }
        }
      }
    } catch {
      // Deterministic council outcome remains intact if external LLM gateway is rate-limited
    }

    // Broadcast turns over private org-scoped Realtime channel + persist to council_turns.
    const channel = supabase.channel(`council-stream:${input.orgId}:${councilRunId}`, {
      config: { private: true },
    })
    let channelReady = false

    try {
      await new Promise<void>((resolve) => {
        channel.subscribe((st) => {
          if (st === "SUBSCRIBED") {
            channelReady = true
            resolve()
          } else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT" || st === "CLOSED") {
            resolve()
          }
        })
      })

      if (outcome.turns.length > 0) {
        await supabase.from("council_turns").insert(
          outcome.turns.map((turn) => ({
            org_id: input.orgId,
            council_run_id: councilRunId,
            turn_index: turn.turnIndex,
            agent_role: turn.agentRole,
            verdict: turn.verdict,
            summary: turn.summary,
            content: turn.content,
            tool_calls: turn.toolCalls,
            tokens_used: turn.tokensUsed,
            artifact_sha256: turn.artifactSha256,
          })),
        )

        if (channelReady) {
          for (const turn of outcome.turns) {
            await channel.send({
              type: "broadcast",
              event: "council_turn",
              payload: { councilRunId, ...turn },
            })
          }
        }
      }

      // Write immutable osiris_dispositions record (executed=false; never spoofs VERIFIED).
      const dispositionProjectId = input.projectId ?? councilRunId
      const { data: dispRow } = await supabase
        .from("osiris_dispositions")
        .insert({
          org_id: input.orgId,
          project_id: dispositionProjectId,
          council_task_id: `council-${councilRunId}`,
          objective_sha256: outcome.objectiveSha256,
          objective_excerpt: input.objective.slice(0, 280),
          decision: outcome.dispositionDecision,
          reason: `AURA->AIDEN->IRIS (${outcome.iterationsCompleted}/${input.maxIterations} iter, IRIS=${outcome.irisVerdict}, SIMULATED hardware=false)`,
          aiden_verdict: outcome.aidenVerdict,
          allow_cloud: false,
          receipt_kind: "agents.council",
          receipt_hash: outcome.receiptHash,
          executed: false,
          created_by: user.id,
        })
        .select("id")
        .maybeSingle()

      await supabase
        .from("council_runs")
        .update({
          status: outcome.status,
          iterations_completed: outcome.iterationsCompleted,
          tokens_used: outcome.tokensUsed,
          final_disposition_id: dispRow?.id ?? null,
          proposed_patch: outcome.proposedPatch || null,
          receipt_hash: outcome.receiptHash,
          updated_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
        })
        .eq("id", councilRunId)
        .eq("org_id", input.orgId)

      if (channelReady) {
        await channel.send({
          type: "broadcast",
          event: "council_complete",
          payload: {
            councilRunId,
            status: outcome.status,
            dispositionId: dispRow?.id ?? null,
            irisVerdict: outcome.irisVerdict,
            tokensUsed: outcome.tokensUsed,
          },
        })
      }

      return jsonNoStore(
        {
          ok: true,
          councilRunId,
          dispositionId: dispRow?.id ?? null,
          streamChannel: `council-stream:${input.orgId}:${councilRunId}`,
          outcome,
        },
        201,
      )
    } finally {
      await supabase.removeChannel(channel)
    }
  })
}

export async function DELETE(request: NextRequest) {
  return serviceRequest(request, async ({ user, supabase }) => {
    const url = new URL(request.url)
    const orgId = url.searchParams.get("orgId") ?? ""
    const runId = url.searchParams.get("runId") ?? ""
    if (!UUID_RE.test(orgId) || !UUID_RE.test(runId)) {
      return jsonNoStore({ error: "Valid orgId and runId query parameters are required" }, 400)
    }

    if (!supabase)
      return service(user.id, orgId, "write", async (tx) => {
        const {
          rows: [run],
        } = await tx.query(
          `update qal.council_runs set status='cancelled',updated_at=now(),completed_at=now()
        where org_id=$1 and id=$2 and status in ('queued','running','awaiting_approval') returning id,status`,
          [orgId, runId],
        )
        return run ? jsonNoStore({ ok: true, run }) : jsonNoStore({ error: "Active council run not found" }, 404)
      })
    const { data, error } = await supabase
      .from("council_runs")
      .update({ status: "cancelled", updated_at: new Date().toISOString(), completed_at: new Date().toISOString() })
      .eq("id", runId)
      .eq("org_id", orgId)
      .in("status", ["queued", "running", "awaiting_approval"])
      .select("id, status")
      .maybeSingle()

    if (error) {
      return jsonNoStore({ error: "Unable to cancel council run", detail: error.message }, 403)
    }
    if (!data) {
      return jsonNoStore({ error: "Active council run not found" }, 404)
    }

    return jsonNoStore({ ok: true, run: data })
  })
}

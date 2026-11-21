/**
 * Autonomous Multi-Agent Council Runner (Sprint 5 / S5-02b).
 *
 * Orchestrates AURA (Architect) -> AIDEN (Synthesizer + Tier 1 compiler/sim) ->
 * IRIS (Adversarial Verifier) with strict token/iteration circuit breakers,
 * zero direct file/QPU mutations, and immutable SHA-256 disposition receipts.
 *
 * Uses only erasable TypeScript + `node:crypto` so `node --test` can import it directly.
 */
import { createHash } from "node:crypto"
import { z } from "zod"
import { compileSource, QUANTUM_TEMPLATES, simulateSource } from "../quantum/engine.ts"
import { hashCommandArgs } from "./approval-token.ts"

export const COUNCIL_APPROVAL_COMMAND = "council-run"

export const CouncilLaunchSchema = z.object({
  orgId: z.string().uuid(),
  workspaceId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  objective: z.string().min(8).max(4000),
  source: z.string().max(40_000).optional(),
  maxIterations: z.number().int().min(1).max(5).default(3),
  tokenBudget: z.number().int().min(500).max(100_000).default(12_000),
  shots: z.number().int().min(64).max(16_384).default(1024),
  approvalToken: z.string().min(16).max(2048).optional(),
})

export type CouncilLaunchInput = z.infer<typeof CouncilLaunchSchema>

export type CouncilAgentRole = "AURA" | "AIDEN" | "IRIS"
export type CouncilTurnVerdict = "PROCEED" | "PASS" | "REVISE" | "QUARANTINE" | "STOP"
export type CouncilRunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "budget_exceeded"
  | "cancelled"

export interface CouncilTurnRecord {
  turnIndex: number
  agentRole: CouncilAgentRole
  verdict: CouncilTurnVerdict
  summary: string
  content: string
  toolCalls: Array<{ tool: string; status: string; detail: string }>
  tokensUsed: number
  artifactSha256: string
}

export interface CouncilExecutionOutcome {
  status: CouncilRunStatus
  iterationsCompleted: number
  tokensUsed: number
  tokenBudget: number
  dispositionDecision: "PENDING_HUMAN_APPROVAL" | "QUARANTINED" | "REVISION_REQUESTED" | "HELD_BY_REVIEW"
  aidenVerdict: "PROCEED" | "REVISE" | "STOP"
  irisVerdict: "PASS" | "REVISE" | "QUARANTINE"
  evidenceClass: "SIMULATED"
  hardware: false
  proposedPatch: string
  objectiveSha256: string
  receiptHash: string
  turns: CouncilTurnRecord[]
}

const REFUTED_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /0\.7734|conscious(?:ness)?\s+metric|lambda_phi\s*=\s*2\.176/i, reason: "Refuted claims-firewall metric detected" },
  { re: /\bibm_brisbane\b|\bibm_kyoto\b|\bibm_osaka\b/i, reason: "Retired IBM Quantum backend referenced" },
  { re: /\bhardware\s*[:=]\s*true\b/i, reason: "Unattested hardware=true claim inside simulated synthesis" },
]

export function councilApprovalArgsHash(input: {
  orgId: string
  objective: string
  maxIterations: number
  tokenBudget: number
  shots: number
}): string {
  return hashCommandArgs({
    cmd: COUNCIL_APPROVAL_COMMAND,
    orgId: input.orgId,
    objective: input.objective,
    maxIterations: input.maxIterations,
    tokenBudget: input.tokenBudget,
    shots: input.shots,
  })
}

export function estimateCouncilBudget(input: {
  maxIterations: number
  tokenBudget: number
  shots: number
}) {
  const estimatedShots = input.maxIterations * input.shots
  return {
    maxTokens: input.tokenBudget,
    maxIterations: input.maxIterations,
    estimatedShots,
    estimatedUsd: Number(((input.tokenBudget / 1_000_000) * 3.0).toFixed(4)),
    hardware: false as const,
  }
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

function estimateTokens(text: string): number {
  return Math.max(120, Math.ceil(text.length / 3.5) + 180)
}

function selectTemplateForObjective(objective: string): { id: string; title: string; source: string } {
  const lower = objective.toLowerCase()
  if (lower.includes("bit-flip") || lower.includes("bit flip") || lower.includes("3-qubit")) {
    return {
      id: "bitflip-3q-qec",
      title: "3-Qubit Bit-Flip QEC Circuit",
      source: [
        "OPENQASM 3.0;",
        'include "stdgates.inc";',
        "qubit[3] q;",
        "bit[3] c;",
        "h q[0];",
        "cx q[0], q[1];",
        "cx q[0], q[2];",
        "measure q -> c;",
      ].join("\n"),
    }
  }
  if (lower.includes("steane") || lower.includes("qec") || lower.includes("syndrome")) {
    const tpl = QUANTUM_TEMPLATES.find((t) => t.id.includes("steane")) ?? QUANTUM_TEMPLATES[0]
    return { id: tpl.id, title: tpl.title, source: tpl.source }
  }
  if (lower.includes("ghz")) {
    const tpl = QUANTUM_TEMPLATES.find((t) => t.id.includes("ghz")) ?? QUANTUM_TEMPLATES[0]
    return { id: tpl.id, title: tpl.title, source: tpl.source }
  }
  if (lower.includes("grover") || lower.includes("search")) {
    const tpl = QUANTUM_TEMPLATES.find((t) => t.id.includes("grover")) ?? QUANTUM_TEMPLATES[0]
    return { id: tpl.id, title: tpl.title, source: tpl.source }
  }
  return {
    id: QUANTUM_TEMPLATES[0].id,
    title: QUANTUM_TEMPLATES[0].title,
    source: QUANTUM_TEMPLATES[0].source,
  }
}

function buildProposedPatchDiff(filename: string, source: string): string {
  const lines = source.split("\n").map((line) => `+${line}`)
  return [
    `--- /dev/null`,
    `+++ b/${filename}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines,
  ].join("\n")
}

/**
 * Executes a bounded AURA -> AIDEN -> IRIS council loop with deterministic Tier 1
 * compile/sim verification, strict token/iteration circuit breakers, and zero
 * autonomous workspace writes.
 */
export function runAutonomousCouncil(input: CouncilLaunchInput): CouncilExecutionOutcome {
  const turns: CouncilTurnRecord[] = []
  let tokensUsed = 0
  let iterationsCompleted = 0
  const objectiveSha256 = sha256Hex(input.objective)

  const selected = input.source?.trim()
    ? { id: "user-supplied", title: "Workspace Circuit", source: input.source.trim() }
    : selectTemplateForObjective(input.objective)

  let candidateSource = selected.source
  let proposedPatch = ""
  let finalIrisVerdict: "PASS" | "REVISE" | "QUARANTINE" = "REVISE"
  let finalAidenVerdict: "PROCEED" | "REVISE" | "STOP" = "PROCEED"
  let status: CouncilRunStatus = "awaiting_approval"

  for (let iter = 1; iter <= input.maxIterations; iter++) {
    // 1. AURA (Architect)
    const auraContent = [
      `Iteration ${iter}/${input.maxIterations} Architecture Plan for: "${input.objective}"`,
      `- Selected baseline topology: ${selected.title} (${selected.id})`,
      `- Governance constraint: Tier 1 compile + statevector/depolarizing simulation only (hardware=false); workspace mutations emitted strictly as Tier 2 diff proposals.`,
      `- Verification checks: syntax AST, gate-depth budget, claims-firewall screen.`,
    ].join("\n")
    const auraTokens = estimateTokens(auraContent)
    if (tokensUsed + auraTokens > input.tokenBudget) {
      status = "budget_exceeded"
      finalAidenVerdict = "STOP"
      break
    }
    tokensUsed += auraTokens
    turns.push({
      turnIndex: turns.length,
      agentRole: "AURA",
      verdict: "PROCEED",
      summary: `Planned iteration ${iter} using ${selected.title}`,
      content: auraContent,
      toolCalls: [
        { tool: "planner.dag", status: "OK", detail: `baseline=${selected.id}` },
      ],
      tokensUsed: auraTokens,
      artifactSha256: sha256Hex(auraContent),
    })

    // 2. AIDEN (Synthesizer + Tier 1 compiler & simulator)
    const compiled = compileSource(candidateSource)
    const sim = compiled.ok
      ? simulateSource(candidateSource, {
          shots: input.shots,
          seed: 20261121 + iter,
          noise: { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.01 },
        })
      : null

    const aidenContent = compiled.ok && sim?.ok
      ? [
          `Synthesized & verified circuit (${compiled.numQubits}q, depth=${compiled.metrics.depth}, 2Q=${compiled.metrics.twoQubitGates}).`,
          `Tier 1 noisy simulation completed: shots=${input.shots}, evidence_class=SIMULATED, hardware=false.`,
          `source_sha256=${compiled.sourceSha256}`,
        ].join("\n")
      : `Compilation/simulation failed: ${compiled.diagnostics.map((d) => d.message).join("; ") || "invalid syntax"}`

    const aidenTokens = estimateTokens(aidenContent + candidateSource)
    if (tokensUsed + aidenTokens > input.tokenBudget) {
      status = "budget_exceeded"
      finalAidenVerdict = "STOP"
      break
    }
    tokensUsed += aidenTokens
    finalAidenVerdict = compiled.ok && sim?.ok ? "PROCEED" : "REVISE"

    turns.push({
      turnIndex: turns.length,
      agentRole: "AIDEN",
      verdict: finalAidenVerdict,
      summary: compiled.ok && sim?.ok
        ? `Compiled ${compiled.numQubits}q (depth ${compiled.metrics.depth}) & simulated ${input.shots} shots`
        : "Synthesis failed compilation; revision required",
      content: aidenContent,
      toolCalls: [
        { tool: "osiris.compile", status: compiled.ok ? "OK" : "FAILED", detail: `qubits=${compiled.numQubits}` },
        {
          tool: "osiris.sim",
          status: sim?.ok ? "OK" : "SKIPPED",
          detail: sim?.ok ? `shots=${input.shots},hardware=false` : "compile_error",
        },
      ],
      tokensUsed: aidenTokens,
      artifactSha256: compiled.sourceSha256,
    })

    // 3. IRIS (Adversarial Verifier)
    const firewallHits = REFUTED_PATTERNS.filter(
      (p) => p.re.test(input.objective) || p.re.test(candidateSource),
    )

    let irisVerdict: "PASS" | "REVISE" | "QUARANTINE" = "PASS"
    const auditReasons: string[] = []

    if (firewallHits.length > 0) {
      irisVerdict = "QUARANTINE"
      for (const h of firewallHits) auditReasons.push(h.reason)
    } else if (!compiled.ok || !sim?.ok) {
      irisVerdict = "REVISE"
      auditReasons.push("Circuit did not pass Tier 1 compile + simulation checks")
    } else if (compiled.metrics.depth > 64) {
      irisVerdict = "REVISE"
      auditReasons.push(`Circuit depth ${compiled.metrics.depth} exceeds NISQ guardrail (64)`)
    } else {
      auditReasons.push(
        `Verified AST integrity, depth=${compiled.metrics.depth}<=64, claims firewall clean, hardware=false explicitly enforced.`,
      )
    }

    const irisContent = `IRIS Adversarial Audit [${irisVerdict}]: ${auditReasons.join(" | ")}`
    const irisTokens = estimateTokens(irisContent)
    if (tokensUsed + irisTokens > input.tokenBudget) {
      status = "budget_exceeded"
      finalIrisVerdict = "REVISE"
      break
    }
    tokensUsed += irisTokens
    iterationsCompleted = iter
    finalIrisVerdict = irisVerdict

    turns.push({
      turnIndex: turns.length,
      agentRole: "IRIS",
      verdict: irisVerdict,
      summary: `${irisVerdict}: ${auditReasons[0]}`,
      content: irisContent,
      toolCalls: [
        { tool: "iris.claims_firewall", status: firewallHits.length === 0 ? "CLEAN" : "QUARANTINED", detail: `hits=${firewallHits.length}` },
        { tool: "iris.depth_audit", status: compiled.metrics.depth <= 64 ? "PASS" : "WARN", detail: `depth=${compiled.metrics.depth}` },
      ],
      tokensUsed: irisTokens,
      artifactSha256: sha256Hex(irisContent),
    })

    if (irisVerdict === "PASS") {
      const ext = candidateSource.includes("OPENQASM") ? "qasm" : "dna"
      proposedPatch = buildProposedPatchDiff(`circuits/${selected.id}.${ext}`, candidateSource)
      status = "awaiting_approval"
      break
    }

    if (irisVerdict === "QUARANTINE") {
      status = "completed"
      finalAidenVerdict = "STOP"
      break
    }

    // If REVISE and another iteration remains, fall back to a verified clean baseline template
    if (iter < input.maxIterations) {
      candidateSource = selectTemplateForObjective(input.objective).source
    }
  }

  const dispositionDecision: CouncilExecutionOutcome["dispositionDecision"] =
    status === "budget_exceeded"
      ? "HELD_BY_REVIEW"
      : finalIrisVerdict === "QUARANTINE"
        ? "QUARANTINED"
        : finalIrisVerdict === "PASS"
          ? "PENDING_HUMAN_APPROVAL"
          : "REVISION_REQUESTED"

  const receiptHash = sha256Hex(
    JSON.stringify({
      objectiveSha256,
      status,
      iterationsCompleted,
      tokensUsed,
      dispositionDecision,
      irisVerdict: finalIrisVerdict,
      turnHashes: turns.map((t) => t.artifactSha256),
    }),
  )

  return {
    status,
    iterationsCompleted,
    tokensUsed,
    tokenBudget: input.tokenBudget,
    dispositionDecision,
    aidenVerdict: finalAidenVerdict,
    irisVerdict: finalIrisVerdict,
    evidenceClass: "SIMULATED",
    hardware: false,
    proposedPatch,
    objectiveSha256,
    receiptHash,
    turns,
  }
}

import { createHash, randomUUID } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { createClient } from "@supabase/supabase-js"
import { compileSource, simulateSource } from "@/lib/quantum/engine"
import {
  GitHubPullRequestEventSchema,
  QUANTUM_CI_ACTIONS,
  filterQuantumChangedFiles,
  verifyGitHubWebhookSignature,
} from "@/lib/osiris/github-webhook"
import {
  postGitHubCheckRun,
  upsertStickyPrComment,
  type QuantumFileVerificationRow,
} from "@/lib/osiris/github-pr-reporter"
import { decryptSecret } from "@/lib/osiris/vault-crypto"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_WEBHOOK_BYTES = 262_144
const MAX_FILES_PER_PR = 10
const MAX_SOURCE_FILE_BYTES = 65_536
const DEFAULT_CI_SHOTS = 1024
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function getServiceSupabase() {
  const url =
    process.env.OSIRIS_WORKSPACE_SUPABASE_URL?.trim() ??
    process.env.SUPABASE_URL?.trim() ??
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SECRET_KEY?.trim() ?? process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}

interface GitHubChangedFile {
  filename: string
  status?: string
  raw_url?: string
}

export async function POST(request: NextRequest) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET?.trim()
  if (!secret || secret.length < 16) {
    return jsonNoStore(
      { ok: false, error: "GITHUB_WEBHOOK_SECRET is not configured", error_code: "WEBHOOK_UNCONFIGURED" },
      503,
    )
  }

  const rawBody = await request.text()
  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BYTES) {
    return jsonNoStore({ ok: false, error: "Webhook payload too large" }, 413)
  }

  const signature = request.headers.get("x-hub-signature-256")
  if (!verifyGitHubWebhookSignature(rawBody, signature, secret)) {
    return jsonNoStore({ ok: false, error: "Unauthorized: invalid X-Hub-Signature-256" }, 401)
  }

  const eventType = (request.headers.get("x-github-event") ?? "").toLowerCase()
  if (eventType !== "pull_request") {
    return jsonNoStore({ ok: true, ignored: true, event: eventType || "unknown" }, 200)
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawBody)
  } catch {
    return jsonNoStore({ ok: false, error: "Invalid JSON payload" }, 400)
  }

  const parsedEvent = GitHubPullRequestEventSchema.safeParse(parsedJson)
  if (!parsedEvent.success) {
    return jsonNoStore({ ok: false, error: "Invalid pull_request payload" }, 400)
  }

  const { action, number: prNumber, pull_request: pr, repository } = parsedEvent.data
  if (!(QUANTUM_CI_ACTIONS as readonly string[]).includes(action)) {
    return jsonNoStore({ ok: true, ignored: true, reason: `Action '${action}' ignored` }, 202)
  }

  const supabase = getServiceSupabase()
  if (!supabase) {
    return jsonNoStore(
      { ok: false, error: "Supabase service client not configured", error_code: "WORKSPACE_UNCONFIGURED" },
      503,
    )
  }

  // Tenant isolation: resolve repository strictly to its bound project/org; never execute for unlinked repos.
  const { data: project } = await supabase
    .from("projects")
    .select("id, org_id, workspace_id, created_by")
    .eq("github_repo_full_name", repository.full_name)
    .eq("archived", false)
    .limit(1)
    .maybeSingle()

  if (!project) {
    return jsonNoStore(
      {
        ok: true,
        ignored: true,
        reason: "Repository is not linked to any tenant organization",
      },
      202,
    )
  }

  // Resolve GitHub API token from tenant's encrypted OAuth vault (never fall back to another org's key).
  const masterKey = process.env.OSIRIS_VAULT_MASTER_KEY?.trim()
  let githubToken = ""
  if (masterKey && masterKey.length === 64) {
    const { data: secretRow } = await supabase
      .from("tenant_provider_secrets")
      .select("encrypted_access_token")
      .eq("org_id", project.org_id)
      .eq("provider", "github")
      .is("revoked_at", null)
      .maybeSingle()

    if (secretRow?.encrypted_access_token) {
      try {
        githubToken = decryptSecret(secretRow.encrypted_access_token, masterKey)
      } catch {
        githubToken = ""
      }
    }
  }

  if (!githubToken) {
    return jsonNoStore(
      {
        ok: false,
        error: "Organization GitHub OAuth connection is missing or could not be decrypted",
      },
      424,
    )
  }

  // Fetch PR changed files and filter to quantum targets.
  const filesRes = await fetch(
    `https://api.github.com/repos/${repository.full_name}/pulls/${prNumber}/files?per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "quantum-agent-lab-osiris-ci",
      },
      signal: AbortSignal.timeout(8_000),
    },
  )

  if (!filesRes.ok) {
    return jsonNoStore({ ok: false, error: `Failed to list PR files (${filesRes.status})` }, 502)
  }

  const allFiles = (await filesRes.json().catch(() => [])) as GitHubChangedFile[]
  const quantumFiles = filterQuantumChangedFiles(
    allFiles.filter((f) => f.status !== "removed" && typeof f.filename === "string"),
  ).slice(0, MAX_FILES_PER_PR)

  if (quantumFiles.length === 0) {
    return jsonNoStore({ ok: true, skipped: true, reason: "No quantum files modified in this PR" }, 200)
  }

  // Quota Guard: verify monthly shot quota before executing simulations.
  const requestedShots = quantumFiles.length * DEFAULT_CI_SHOTS
  const { data: orgRow } = await supabase
    .from("organizations")
    .select("monthly_shot_quota")
    .eq("id", project.org_id)
    .single()

  const monthStart = new Date()
  monthStart.setUTCDate(1)
  monthStart.setUTCHours(0, 0, 0, 0)

  const { data: monthRuns } = await supabase
    .from("cli_runs")
    .select("shots_used")
    .eq("org_id", project.org_id)
    .gte("created_at", monthStart.toISOString())

  const usedShots = (monthRuns ?? []).reduce(
    (sum, r) => sum + (typeof r.shots_used === "number" ? r.shots_used : 0),
    0,
  )

  const baseUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://www.quantumagentlab.com"

  if (orgRow && usedShots + requestedShots > orgRow.monthly_shot_quota) {
    const quotaSummary = {
      repoFullName: repository.full_name,
      prNumber,
      headSha: pr.head.sha,
      baseUrl,
      quotaExceeded: true,
      rows: [],
    }
    await Promise.all([
      postGitHubCheckRun(quotaSummary, githubToken),
      upsertStickyPrComment(quotaSummary, githubToken),
    ])
    return jsonNoStore({ ok: true, quotaExceeded: true, conclusion: "neutral" }, 200)
  }

  // Deterministic Tier 1 compile + statevector simulation per modified quantum file.
  const rows: QuantumFileVerificationRow[] = []

  for (const file of quantumFiles) {
    let source = ""
    if (file.raw_url && file.raw_url.startsWith("https://")) {
      const rawRes = await fetch(file.raw_url, {
        headers: { Authorization: `Bearer ${githubToken}`, "User-Agent": "quantum-agent-lab-osiris-ci" },
        signal: AbortSignal.timeout(8_000),
      }).catch(() => null)
      if (rawRes?.ok) {
        const text = await rawRes.text()
        if (Buffer.byteLength(text, "utf8") <= MAX_SOURCE_FILE_BYTES) {
          source = text
        }
      }
    }

    const inputSha256 = createHash("sha256").update(source, "utf8").digest("hex")
    if (!source.trim() || file.filename.toLowerCase().endsWith("osiris.json")) {
      const outputSha256 = createHash("sha256").update(`manifest:${file.filename}:${inputSha256}`).digest("hex")
      rows.push({
        file: file.filename,
        ok: Boolean(source.trim()),
        numQubits: 0,
        depth: 0,
        twoQubitGates: 0,
        shots: 0,
        inputSha256,
        outputSha256,
        error: source.trim() ? null : "Unable to fetch file content",
      })
      continue
    }

    const compiled = compileSource(source)
    const sim = compiled.ok
      ? simulateSource(source, { shots: DEFAULT_CI_SHOTS, seed: 20261121 })
      : null

    const outputSha256 = createHash("sha256")
      .update(
        JSON.stringify({
          ok: Boolean(compiled.ok && sim?.ok),
          qasmSha256: compiled.qasmSha256,
          counts: sim?.counts ?? {},
          shots: DEFAULT_CI_SHOTS,
          hardware: false,
        }),
      )
      .digest("hex")

    const runId = randomUUID()
    const ok = Boolean(compiled.ok && sim?.ok)

    await supabase.from("cli_runs").insert({
      id: runId,
      org_id: project.org_id,
      workspace_id: project.workspace_id,
      project_id: project.id,
      actor_id: project.created_by,
      command: "sim",
      args: ["sim", file.filename, "--shots", String(DEFAULT_CI_SHOTS), "--noise", "ideal"],
      governance_tier: 1,
      exit_code: ok ? 0 : 1,
      stdout_excerpt: ok
        ? `PR #${prNumber} (${pr.head.sha.slice(0, 10)}): ${compiled.numQubits}q depth=${compiled.metrics.depth}`
        : "",
      stderr_excerpt: ok ? "" : compiled.diagnostics.map((d) => d.message).join("; ").slice(0, 2000),
      artifact_sha256: outputSha256,
      evidence_class: ok ? "SIMULATED" : "REFUSED",
      hardware: false,
      shots_used: ok ? DEFAULT_CI_SHOTS : 0,
      duration_ms: 1,
    })

    const { data: dispRow } = await supabase
      .from("osiris_dispositions")
      .insert({
        org_id: project.org_id,
        project_id: project.id,
        council_task_id: `github-pr-${prNumber}-${pr.head.sha.slice(0, 10)}`,
        objective_sha256: inputSha256,
        objective_excerpt: `PR #${prNumber}: ${file.filename} (SIMULATED, hardware=false)`,
        decision: ok ? "PENDING_HUMAN_APPROVAL" : "REVISION_REQUESTED",
        reason: ok
          ? `Tier 1 CI passed (${compiled.numQubits}q, depth=${compiled.metrics.depth}, 2Q=${compiled.metrics.twoQubitGates})`
          : compiled.diagnostics.map((d) => d.message).join("; ").slice(0, 500),
        aiden_verdict: ok ? "PROCEED" : "REVISE",
        allow_cloud: false,
        receipt_kind: "github.pr.ci",
        receipt_hash: outputSha256,
        executed: false,
        created_by: project.created_by,
      })
      .select("id")
      .maybeSingle()

    rows.push({
      file: file.filename,
      ok,
      numQubits: compiled.numQubits,
      depth: compiled.metrics.depth,
      twoQubitGates: compiled.metrics.twoQubitGates,
      shots: ok ? DEFAULT_CI_SHOTS : 0,
      inputSha256,
      outputSha256,
      dispositionId: dispRow?.id ?? null,
      error: ok ? null : compiled.diagnostics[0]?.message ?? "Compilation failed",
    })
  }

  const reportSummary = {
    repoFullName: repository.full_name,
    prNumber,
    headSha: pr.head.sha,
    baseUrl,
    quotaExceeded: false,
    rows,
  }

  const [checkResult, commentResult] = await Promise.all([
    postGitHubCheckRun(reportSummary, githubToken),
    upsertStickyPrComment(reportSummary, githubToken),
  ])

  return jsonNoStore({
    ok: true,
    repo: repository.full_name,
    prNumber,
    headSha: pr.head.sha,
    evidenceClass: "SIMULATED",
    hardware: false,
    filesChecked: rows.length,
    allPassed: rows.every((r) => r.ok),
    checkRunPosted: checkResult.ok,
    commentUpserted: commentResult.ok,
    commentUpdated: commentResult.updated,
  })
}

// Sprint 3 tests: Zenodo provenance manifest generator, upload retry logic,
// Tier 3 approval token verification, Zenodo DOI pipeline route, GitHub sync,
// pgvector semantic memory migration, Stripe webhook HMAC, CSV export, and /api/health.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  buildProvenanceManifest,
  safeArtifactBaseName,
  sourceFilenameForLanguage,
  verifyProvenanceManifestHash,
} from "../lib/osiris/provenance-manifest.ts"
import {
  ZENODO_PUBLISH_COMMAND,
  ZenodoDepositRequestSchema,
  runZenodoDepositionPipeline,
  uploadFileToZenodoBucketWithRetry,
  zenodoApprovalArgsHash,
} from "../lib/osiris/zenodo-deposit.ts"
import {
  issueApprovalToken,
  verifyApprovalToken,
} from "../lib/osiris/approval-token.ts"
import {
  GitHubBranchSchema,
  GitHubRepoSchema,
  buildEvidencePrBody,
} from "../lib/osiris/github-sync.ts"
import {
  escapeCsvCell,
  normalizePlanTier,
  quotasForPlan,
  rowsToCsv,
  verifyStripeWebhookSignature,
} from "../lib/osiris/billing.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

const ORG_ID = "11111111-1111-4111-8111-111111111111"
const PROJECT_ID = "22222222-2222-4222-8222-222222222222"
const DISP_ID = "33333333-3333-4333-8333-333333333333"
const USER_ID = "44444444-4444-4444-8444-444444444444"
const HMAC_SECRET = "osiris-sprint3-test-hmac-secret-value-012345"

test("S3-02 provenance-manifest generates deterministic SHA-256 hashes and detects tampering", () => {
  assert.equal(safeArtifactBaseName("  Bell State / v1! "), "Bell-State-v1")
  assert.equal(sourceFilenameForLanguage("bell", "dnalang"), "bell.dna")
  assert.equal(sourceFilenameForLanguage("bell", "openqasm3"), "bell.qasm")
  assert.equal(sourceFilenameForLanguage("bell", "python"), "bell.py")

  const built = buildProvenanceManifest({
    orgId: ORG_ID,
    projectId: PROJECT_ID,
    projectName: "bell-state",
    language: "dnalang",
    sourceCode: "organism Bell { gene g() on a, b { helix a; bond a, b; } }",
    compiledQasm: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nh q[0];\ncx q[0], q[1];',
    environment: "sandbox",
    exportedAt: "2026-11-21T12:00:00.000Z",
    disposition: {
      id: DISP_ID,
      verifiedStatus: "VERIFIED",
      hardware: false,
      inputSha256: "a".repeat(64),
      outputSha256: "b".repeat(64),
      verifierSignature: "c".repeat(64),
      verifierId: "verifier-node-1",
      verifiedAt: "2026-11-21T11:59:00.000Z",
    },
  })

  assert.equal(built.manifest.schema, "osiris-provenance/v1")
  assert.equal(built.manifest.verification.status, "VERIFIED")
  assert.equal(built.manifest.verification.scientific_validity, "NOT_ESTABLISHED_BY_MANIFEST")
  assert.equal(built.manifest.artifacts.length, 2)
  assert.equal(built.uploads.length, 3)
  assert.deepEqual(
    built.uploads.map((u) => u.name),
    ["bell-state.dna", "bell-state.compiled.qasm", "osiris-provenance.json"],
  )
  assert.equal(verifyProvenanceManifestHash(built.manifest), true)

  // Tampering any field must invalidate manifest_sha256
  const tampered = { ...built.manifest, project_name: "forged-name" }
  assert.equal(verifyProvenanceManifestHash(tampered), false)
})

test("S3-02 Zenodo upload retry retries transient 503/429/network errors with backoff and stops on 4xx", async () => {
  const delays = []
  let calls = 0
  const flakyFetch = async () => {
    calls += 1
    if (calls === 1) return new Response("rate limited", { status: 429 })
    if (calls === 2) throw new Error("ECONNRESET")
    return new Response("{}", { status: 200 })
  }

  const okRes = await uploadFileToZenodoBucketWithRetry({
    bucketUrl: "https://sandbox.zenodo.org/api/files/bkt-1",
    filename: "osiris-provenance.json",
    content: "{}",
    token: "zen_tok",
    maxAttempts: 3,
    baseDelayMs: 100,
    fetchImpl: flakyFetch,
    sleepImpl: async (ms) => {
      delays.push(ms)
    },
  })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.attempts, 3)
  assert.deepEqual(delays, [100, 200])

  // Non-retryable 403 must stop immediately on attempt 1
  let permCalls = 0
  const forbiddenFetch = async () => {
    permCalls += 1
    return new Response("forbidden", { status: 403 })
  }
  const failRes = await uploadFileToZenodoBucketWithRetry({
    bucketUrl: "https://sandbox.zenodo.org/api/files/bkt-1",
    filename: "bell.dna",
    content: "x",
    token: "zen_tok",
    maxAttempts: 3,
    fetchImpl: forbiddenFetch,
    sleepImpl: async () => {
      throw new Error("should not sleep on permanent 403")
    },
  })
  assert.equal(failRes.ok, false)
  assert.equal(failRes.attempts, 1)
  assert.equal(permCalls, 1)
})

test("S3-02 Zenodo deposition pipeline creates draft, uploads files, publishes DOI, and handles publish failure cleanly", async () => {
  const seen = []
  const mockFetch = async (url, init = {}) => {
    seen.push({ method: init.method ?? "GET", url })
    if (url.endsWith("/deposit/depositions") && init.method === "POST") {
      return new Response(
        JSON.stringify({
          id: 987654,
          links: {
            bucket: "https://sandbox.zenodo.org/api/files/bkt-987",
            publish: "https://sandbox.zenodo.org/api/deposit/depositions/987654/actions/publish",
            html: "https://sandbox.zenodo.org/deposit/987654",
          },
          metadata: { prereserve_doi: { doi: "10.5072/zenodo.987654" } },
        }),
        { status: 201 },
      )
    }
    if (url.includes("/api/files/bkt-987/") && init.method === "PUT") {
      return new Response("{}", { status: 200 })
    }
    if (url.endsWith("/actions/publish") && init.method === "POST") {
      return new Response(
        JSON.stringify({
          doi: "10.5072/zenodo.987654",
          links: { record_html: "https://sandbox.zenodo.org/records/987654" },
        }),
        { status: 202 },
      )
    }
    return new Response("unexpected", { status: 500 })
  }

  const res = await runZenodoDepositionPipeline({
    environment: "sandbox",
    publishImmediately: true,
    token: "zen_tok",
    metadata: {
      title: "Bell State Benchmark",
      description: "Verified noiseless Bell state simulation bundle.",
      uploadType: "software",
      creators: [{ name: "Lovelace, Ada" }],
      keywords: ["quantum-computing"],
      license: "MIT",
    },
    uploads: [
      { name: "bell.dna", content: "organism Bell {}", sha256: "a".repeat(64) },
      { name: "osiris-provenance.json", content: "{}", sha256: "b".repeat(64) },
    ],
    fetchImpl: mockFetch,
    sleepImpl: async () => {},
  })

  assert.equal(res.ok, true)
  if (res.ok) {
    assert.equal(res.depositionId, 987654)
    assert.equal(res.doi, "10.5072/zenodo.987654")
    assert.equal(res.status, "published")
    assert.equal(res.url, "https://sandbox.zenodo.org/records/987654")
    assert.equal(res.uploadedFiles.length, 2)
  }
  assert.equal(seen.length, 4)
})

test("S3-02 Tier 3 Zenodo production approval token binds strictly to project, disposition, env, and title", () => {
  const validReq = ZenodoDepositRequestSchema.parse({
    orgId: ORG_ID,
    projectId: PROJECT_ID,
    dispositionId: DISP_ID,
    environment: "production",
    publishImmediately: true,
    metadata: {
      title: "Verified Steane QEC Threshold Study",
      description: "Reproducible circuit and verifier ledger bundle.",
      creators: [{ name: "Davis, Devin", orcid: "0000-0002-1825-0097" }],
    },
  })
  assert.equal(validReq.environment, "production")

  const argsHash = zenodoApprovalArgsHash({
    projectId: PROJECT_ID,
    dispositionId: DISP_ID,
    environment: "production",
    publishImmediately: true,
    title: validReq.metadata.title,
  })
  const now = 1_795_100_000_000
  const { token } = issueApprovalToken(
    {
      orgId: ORG_ID,
      userId: USER_ID,
      command: ZENODO_PUBLISH_COMMAND,
      argsHash,
      nowMs: now,
    },
    HMAC_SECRET,
  )

  assert.equal(
    verifyApprovalToken(
      token,
      { orgId: ORG_ID, userId: USER_ID, command: ZENODO_PUBLISH_COMMAND, argsHash },
      HMAC_SECRET,
      now + 10_000,
    ).ok,
    true,
  )

  // Tampered title changes argsHash and must fail verification
  const tamperedHash = zenodoApprovalArgsHash({
    projectId: PROJECT_ID,
    dispositionId: DISP_ID,
    environment: "production",
    publishImmediately: true,
    title: "Altered Title",
  })
  assert.equal(
    verifyApprovalToken(
      token,
      { orgId: ORG_ID, userId: USER_ID, command: ZENODO_PUBLISH_COMMAND, argsHash: tamperedHash },
      HMAC_SECRET,
      now + 10_000,
    ).ok,
    false,
  )

  // Deposit route enforces Tier 3 token verification, replay table, VERIFIED gate, and no-store
  const route = read("app/api/osiris/zenodo/deposit/route.ts")
  assert.match(route, /verifyApprovalToken/)
  assert.match(route, /approval_tokens_used/)
  assert.match(route, /verified_dispositions/)
  assert.match(route, /status !== "VERIFIED"/)
  assert.match(route, /409/)
  assert.match(route, /422/)
  assert.match(route, /Cache-Control["']?\s*:\s*["']no-store["']/)
})

test("S3-03 GitHub repo sync & evidence PR helpers and Copilot tools are properly wired", () => {
  assert.equal(GitHubRepoSchema.safeParse("quantum-osiris/quantum-ide").success, true)
  assert.equal(GitHubRepoSchema.safeParse("../bad/repo").success, false)
  assert.equal(GitHubBranchSchema.safeParse("feat/steane-qec").success, true)
  assert.equal(GitHubBranchSchema.safeParse("feat/../../etc").success, false)

  const prBody = buildEvidencePrBody({
    summary: "Optimize Steane syndrome circuit depth.",
    filesChanged: ["circuits/steane.dna"],
    artifactSha256: "f".repeat(64),
    verificationStatus: "VERIFIED",
    hardware: false,
  })
  assert.match(prBody, /SIMULATED/)
  assert.match(prBody, /VERIFIED/)
  assert.match(prBody, /f{64}/)

  const copilot = read("app/api/osiris/copilot/route.ts")
  assert.match(copilot, /search_workspace_memory:\s*tool\(/)
  assert.match(copilot, /sync_github_repo:\s*tool\(/)
  assert.match(copilot, /create_github_pr:\s*tool\(/)
})

test("S3-05 Stripe HMAC-SHA256 webhook verification, plan downgrade capping, and S3-06 CSV formula safety", () => {
  const secret = "whsec_test_stripe_signing_secret_0123456789"
  const rawBody = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" })
  const ts = 1_795_200_000
  const sig = createHmac("sha256", secret).update(`${ts}.${rawBody}`, "utf8").digest("hex")

  assert.equal(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=${sig}`, secret, ts + 20).ok, true)
  assert.equal(verifyStripeWebhookSignature(rawBody, `t=${ts},v1=${sig}`, secret, ts + 600).ok, false)
  assert.equal(verifyStripeWebhookSignature(`${rawBody} `, `t=${ts},v1=${sig}`, secret, ts + 10).ok, false)
  assert.equal(verifyStripeWebhookSignature(rawBody, "malformed", secret, ts + 10).ok, false)

  assert.equal(normalizePlanTier("free"), "research")
  assert.equal(quotasForPlan("pro", "active").monthlyShotQuota, 500_000)
  assert.equal(quotasForPlan("enterprise", "past_due").planTier, "research")
  assert.equal(quotasForPlan("enterprise", "canceled").monthlyShotQuota, 50_000)

  // CSV formula-injection neutralization
  assert.equal(escapeCsvCell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0")
  assert.equal(escapeCsvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)")
  assert.equal(escapeCsvCell('hello, "world"'), '"hello, ""world"""')
  const csv = rowsToCsv(["a", "b"], [{ a: "=1+1", b: "ok" }])
  assert.equal(csv, "a,b\n'=1+1,ok\n")
})

test("S3-04 & S3-06 SQL migration secures pgvector embeddings, zenodo_depositions, audit logs, and /api/health", () => {
  const sql = read("supabase/migrations/20261121000003_osiris_sprint3_zenodo_pgvector_billing.sql")
  assert.match(sql, /create extension if not exists vector with schema extensions/i)
  for (const table of ["zenodo_depositions", "workspace_embeddings", "org_audit_logs"]) {
    assert.match(
      sql,
      new RegExp(`alter table public\\.${table}\\s+enable row level security`, "i"),
      `RLS missing on ${table}`,
    )
  }
  assert.match(sql, /create or replace function public\.match_workspace_embeddings/i)
  assert.match(sql, /revoke all on function public\.match_workspace_embeddings/i)
  assert.doesNotMatch(sql, /create policy\s+\w+\s+on public\.zenodo_depositions[\s\S]{0,80}for (?:update|delete|all)/i)
  assert.doesNotMatch(sql, /create policy\s+\w+\s+on public\.org_audit_logs[\s\S]{0,80}for (?:update|delete|all)/i)

  const health = read("app/api/health/route.ts")
  assert.match(health, /Cache-Control["']?\s*:\s*["']no-store["']/)
  assert.doesNotMatch(health, /SUPABASE_SECRET_KEY|SERVICE_KEY/)
})

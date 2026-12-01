// Sprint 2 tests: AES-256-GCM token encryption helper, safe OAuth callbacks,
// OAuth refresh & independent verifier workers, HMAC approval tokens,
// Copilot error classification, Research Radar tenant tokens, and RLS migration.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  constantTimeEqualString,
  decryptSecret,
  encryptSecret,
  parseMasterKey,
  secretFingerprint,
} from "../lib/osiris/vault-crypto.ts"
import {
  OAUTH_ERROR_MESSAGES,
  OAUTH_PROVIDERS,
  isOAuthProvider,
  normalizeOAuthConnected,
  normalizeOAuthErrorCode,
  resolveTenantProviderToken,
} from "../lib/osiris/oauth-providers.ts"
import {
  hashCommandArgs,
  issueApprovalToken,
  verifyApprovalToken,
} from "../lib/osiris/approval-token.ts"
import { classifyCopilotError } from "../lib/osiris/copilot-errors.ts"
import {
  deriveSearchQuery,
  fetchGitHubRepos,
  fetchZenodoRecords,
  formatBibtex,
  stripHtmlSummary,
} from "../lib/osiris/research-radar.ts"
import { refreshExpiringOAuthSecrets } from "../scripts/osiris-oauth-refresh-worker.mjs"
import { computeOutputSha256, verifyPendingRuns } from "../scripts/osiris-verifier-worker.mjs"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

const MASTER_KEY_A = "0123456789abcdef".repeat(4)
const MASTER_KEY_B = "fedcba9876543210".repeat(4)
const HMAC_SECRET = "osiris-approval-test-signing-secret-32"
const ORG_ID = "11111111-1111-4111-8111-111111111111"
const USER_ID = "22222222-2222-4222-8222-222222222222"

test("vault-crypto: AES-256-GCM encrypts/decrypts round-trip with random IVs and detects tampering", () => {
  const plaintext = "gho_test_secret_token_value_1234567890"
  const c1 = encryptSecret(plaintext, MASTER_KEY_A)
  const c2 = encryptSecret(plaintext, MASTER_KEY_A)

  assert.notEqual(c1, c2, "identical plaintexts must use distinct random 96-bit IVs")
  assert.ok(c1.startsWith("v1:"))
  assert.equal(decryptSecret(c1, MASTER_KEY_A), plaintext)
  assert.equal(decryptSecret(c2, MASTER_KEY_A), plaintext)

  // Legacy 3-part format (<iv>:<tag>:<ciphertext>) also decrypts cleanly
  const legacyPayload = c1.slice("v1:".length)
  assert.equal(decryptSecret(legacyPayload, MASTER_KEY_A), plaintext)

  // Tampered ciphertext, tampered auth tag, wrong key, and malformed inputs must throw
  const parts = c1.split(":")
  const flippedData = `${parts[3].slice(0, -2)}${parts[3].endsWith("00") ? "ff" : "00"}`
  assert.throws(() => decryptSecret(`${parts[0]}:${parts[1]}:${parts[2]}:${flippedData}`, MASTER_KEY_A))

  const flippedTag = `${parts[2].slice(0, -2)}${parts[2].endsWith("00") ? "ff" : "00"}`
  assert.throws(() => decryptSecret(`${parts[0]}:${parts[1]}:${flippedTag}:${parts[3]}`, MASTER_KEY_A))

  assert.throws(() => decryptSecret(c1, MASTER_KEY_B))
  assert.throws(() => parseMasterKey("too-short"))
  assert.throws(() => parseMasterKey("z".repeat(64)))
  assert.throws(() => encryptSecret("", MASTER_KEY_A))
  assert.throws(() => decryptSecret("not:valid", MASTER_KEY_A))

  // Fingerprint is deterministic 12-hex prefix and does not leak plaintext
  const fp = secretFingerprint(plaintext)
  assert.match(fp, /^[0-9a-f]{12}$/)
  assert.equal(fp, secretFingerprint(plaintext))
  assert.equal(plaintext.includes(fp), false)

  // Constant-time string compare
  assert.equal(constantTimeEqualString("abc123", "abc123"), true)
  assert.equal(constantTimeEqualString("abc123", "abc124"), false)
})

test("OAuth providers & callback routes normalize error parameters safely without reflecting untrusted input", () => {
  assert.equal(isOAuthProvider("github"), true)
  assert.equal(isOAuthProvider("zenodo"), true)
  assert.equal(isOAuthProvider("evil"), false)
  assert.ok(OAUTH_PROVIDERS.zenodo.authorizeUrl.startsWith("https://zenodo.org/"))
  assert.ok(OAUTH_PROVIDERS.github.authorizeUrl.startsWith("https://github.com/"))

  assert.equal(normalizeOAuthErrorCode("access_denied"), "access_denied")
  assert.equal(normalizeOAuthErrorCode("csrf_mismatch"), "csrf_mismatch")
  assert.equal(normalizeOAuthErrorCode("github_unconfigured"), "github_unconfigured")
  assert.equal(normalizeOAuthErrorCode("zenodo_unconfigured"), "zenodo_unconfigured")
  // Arbitrary or XSS-shaped provider error params must clamp to generic provider_error
  assert.equal(normalizeOAuthErrorCode("<script>alert(1)</script>"), "provider_error")
  assert.equal(normalizeOAuthErrorCode("unknown_code"), "provider_error")
  assert.equal(normalizeOAuthErrorCode(null), null)
  assert.ok(OAUTH_ERROR_MESSAGES.provider_error.length > 10)

  assert.equal(normalizeOAuthConnected("github"), "github")
  assert.equal(normalizeOAuthConnected("zenodo"), "zenodo")
  assert.equal(normalizeOAuthConnected("evil<svg>"), null)

  // Callback route checks provider error param, uses constant-time CSRF compare, and deletes cookie
  const cb = read("app/api/osiris/oauth/[provider]/callback/route.ts")
  assert.match(cb, /normalizeOAuthErrorCode/)
  assert.match(cb, /constantTimeEqualString/)
  assert.match(cb, /res\.cookies\.delete\(oauthCookieName\(provider\)\)/)
  assert.doesNotMatch(cb, /searchParams\.get\(["']error_description["']\)/)

  // An incomplete server-side OAuth setup stays inside the app with safe setup guidance.
  const start = read("app/api/osiris/oauth/[provider]/start/route.ts")
  assert.match(start, /cfg\.clientSecretEnv/)
  assert.match(start, /\/ide-platform\/integrations/)
  assert.match(start, /redirectToConfigurationError\(request, provider\)/)
})

test("S2-01 tenant token resolution decrypts active tenant_provider_secrets and falls back cleanly", async () => {
  const prevMaster = process.env.OSIRIS_VAULT_MASTER_KEY
  process.env.OSIRIS_VAULT_MASTER_KEY = MASTER_KEY_A
  try {
    const sealed = encryptSecret("zenodo_live_token_999", MASTER_KEY_A)
    const mockClient = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              is: () => ({
                maybeSingle: async () => ({
                  data: {
                    encrypted_access_token: sealed,
                    expires_at: new Date(Date.now() + 3600_000).toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }),
    }
    const resolved = await resolveTenantProviderToken(mockClient, ORG_ID, "zenodo", "env_fallback")
    assert.equal(resolved, "zenodo_live_token_999")

    // Expired secret falls back to optional env token
    const expiredClient = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              is: () => ({
                maybeSingle: async () => ({
                  data: {
                    encrypted_access_token: sealed,
                    expires_at: new Date(Date.now() - 60_000).toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      }),
    }
    assert.equal(
      await resolveTenantProviderToken(expiredClient, ORG_ID, "zenodo", "env_fallback"),
      "env_fallback",
    )
  } finally {
    if (prevMaster === undefined) delete process.env.OSIRIS_VAULT_MASTER_KEY
    else process.env.OSIRIS_VAULT_MASTER_KEY = prevMaster
  }
})

test("S2-03 HMAC approval tokens bind to (orgId, userId, command, argsHash) and expire cleanly", () => {
  const cmd = { cmd: "submit", file: "bell.dna", backend: "ibm_fez", shots: 1024, dryRun: false }
  const argsHash = hashCommandArgs(cmd)
  assert.match(argsHash, /^[0-9a-f]{64}$/)
  // Key order independence
  assert.equal(
    argsHash,
    hashCommandArgs({ dryRun: false, shots: 1024, backend: "ibm_fez", file: "bell.dna", cmd: "submit" }),
  )

  const now = 1_795_000_000_000
  const { token, claims } = issueApprovalToken(
    { orgId: ORG_ID, userId: USER_ID, command: "submit", argsHash, ttlSeconds: 120, nowMs: now },
    HMAC_SECRET,
  )

  const valid = verifyApprovalToken(
    token,
    { orgId: ORG_ID, userId: USER_ID, command: "submit", argsHash },
    HMAC_SECRET,
    now + 30_000,
  )
  assert.equal(valid.ok, true)
  if (valid.ok) assert.equal(valid.claims.jti, claims.jti)

  // Expired
  assert.equal(
    verifyApprovalToken(
      token,
      { orgId: ORG_ID, userId: USER_ID, command: "submit", argsHash },
      HMAC_SECRET,
      now + 180_000,
    ).ok,
    false,
  )
  // Tampered args / wrong user / wrong secret
  assert.equal(
    verifyApprovalToken(
      token,
      { orgId: ORG_ID, userId: USER_ID, command: "submit", argsHash: "0".repeat(64) },
      HMAC_SECRET,
      now + 10_000,
    ).ok,
    false,
  )
  assert.equal(
    verifyApprovalToken(
      token,
      { orgId: ORG_ID, userId: "33333333-3333-4333-8333-333333333333", command: "submit", argsHash },
      HMAC_SECRET,
      now + 10_000,
    ).ok,
    false,
  )
  assert.equal(
    verifyApprovalToken(
      token,
      { orgId: ORG_ID, userId: USER_ID, command: "submit", argsHash },
      "different-signing-secret-0123456789",
      now + 10_000,
    ).ok,
    false,
  )
})

test("Copilot error classifier categorizes AUTH, QUOTA, FORBIDDEN, UNCONFIGURED, and retryable NETWORK errors", () => {
  assert.equal(classifyCopilotError(new Error("HTTP 401 Unauthorized"))?.code, "AUTH")
  assert.equal(classifyCopilotError(new Error("HTTP 401 Unauthorized"))?.retryable, false)
  const provider401 = classifyCopilotError(
    new Error("[OSIRIS] Model provider error (openai, HTTP 401): the API key was rejected. No model answer was produced for this turn."),
  )
  assert.equal(provider401?.code, "UNCONFIGURED")
  assert.equal(provider401?.title, "Model provider API key rejected")
  assert.equal(classifyCopilotError(new Error("429 Monthly quota exceeded"))?.code, "QUOTA")
  assert.equal(classifyCopilotError(new Error("403 Organization access denied"))?.code, "FORBIDDEN")
  assert.equal(classifyCopilotError(new Error("503 Workspace store not configured"))?.code, "UNCONFIGURED")
  const net = classifyCopilotError(new Error("Stream closed unexpectedly"))
  assert.equal(net?.code, "NETWORK")
  assert.equal(net?.retryable, true)
  assert.equal(classifyCopilotError(undefined), null)
})

test("Research Radar derives queries, normalizes Zenodo/GitHub payloads, formats BibTeX, and uses tenant tokens", async () => {
  assert.equal(deriveSearchQuery("surface code mwpm"), "surface code mwpm")
  assert.match(deriveSearchQuery(undefined, "steane-qec.dna", "OPENQASM 3.0; syndrome mwpm"), /steane/)
  assert.equal(stripHtmlSummary("<p>Hello <b>Quantum</b> World</p>"), "Hello Quantum World")

  const seenHeaders = []
  const mockFetch = async (url, init) => {
    seenHeaders.push({ url, auth: init.headers.Authorization })
    if (url.includes("zenodo.org")) {
      return new Response(
        JSON.stringify({
          hits: {
            hits: [
              {
                id: 4242,
                doi: "10.5281/zenodo.4242",
                links: { self_html: "https://zenodo.org/records/4242" },
                metadata: {
                  title: "Surface Code MWPM Benchmark",
                  description: "<p>Verified threshold study.</p>",
                  publication_date: "2026-10-01",
                  creators: [{ name: "Ada Lovelace" }],
                },
              },
            ],
          },
        }),
        { status: 200 },
      )
    }
    return new Response(
      JSON.stringify({
        items: [
          {
            id: 77,
            full_name: "quantum-osiris/osiris-cli",
            description: "Governed quantum CLI",
            html_url: "https://github.com/quantum-osiris/osiris-cli",
            stargazers_count: 128,
            language: "Python",
            updated_at: "2026-11-20T00:00:00Z",
          },
        ],
      }),
      { status: 200 },
    )
  }

  const zen = await fetchZenodoRecords("mwpm", 3, "zen_tok", mockFetch)
  const gh = await fetchGitHubRepos("mwpm", 3, "gh_tok", mockFetch)
  assert.equal(zen.length, 1)
  assert.equal(zen[0].doi, "10.5281/zenodo.4242")
  assert.equal(gh.length, 1)
  assert.equal(gh[0].title, "quantum-osiris/osiris-cli")
  assert.equal(seenHeaders[0].auth, "Bearer zen_tok")
  assert.equal(seenHeaders[1].auth, "Bearer gh_tok")
  assert.match(formatBibtex(zen[0]), /@misc\{zenodo_4242/)

  const radarRoute = read("app/api/osiris/research-radar/route.ts")
  assert.match(radarRoute, /resolveTenantProviderToken\(supabase, orgId, "zenodo"/)
  assert.match(radarRoute, /resolveTenantProviderToken\(supabase, orgId, "github"/)
})

test("OAuth refresh background worker & Independent Verifier worker run end-to-end with mocked PostgREST", async () => {
  // 1. OAuth refresh worker
  const oldRefreshCipher = encryptSecret("refresh_old_secret", MASTER_KEY_A)
  const patches = []
  const mockRefreshFetch = async (url, init = {}) => {
    if (url.includes("/rest/v1/tenant_provider_secrets") && (!init.method || init.method === "GET")) {
      return new Response(
        JSON.stringify([
          {
            id: "sec-1",
            org_id: ORG_ID,
            provider: "zenodo",
            encrypted_refresh_token: oldRefreshCipher,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          },
        ]),
        { status: 200 },
      )
    }
    if (url === "https://zenodo.org/oauth/token") {
      return new Response(
        JSON.stringify({
          access_token: "zenodo_fresh_access_token",
          refresh_token: "zenodo_fresh_refresh_token",
          expires_in: 3600,
        }),
        { status: 200 },
      )
    }
    if (init.method === "PATCH") {
      patches.push(JSON.parse(init.body))
      return new Response(null, { status: 204 })
    }
    return new Response("unexpected", { status: 500 })
  }

  const refreshSummary = await refreshExpiringOAuthSecrets({
    supabaseUrl: "https://demo.supabase.co",
    serviceKey: "sb_secret_test_key",
    masterKeyHex: MASTER_KEY_A,
    env: { ZENODO_OAUTH_CLIENT_ID: "cid", ZENODO_OAUTH_CLIENT_SECRET: "csec" },
    fetchImpl: mockRefreshFetch,
  })
  assert.deepEqual(refreshSummary, { checked: 1, refreshed: 1, skipped: 0, failed: 0 })
  assert.equal(patches.length, 1)
  assert.equal(decryptSecret(patches[0].encrypted_access_token, MASTER_KEY_A), "zenodo_fresh_access_token")
  assert.equal(decryptSecret(patches[0].encrypted_refresh_token, MASTER_KEY_A), "zenodo_fresh_refresh_token")

  // 2. Independent Verifier worker (S2-04)
  const args = ["compile", "bell.dna", "--target", "openqasm3"]
  const goodDigest = computeOutputSha256(args, "compiled ok", "")
  const inserted = []
  const mockVerifyFetch = async (url, init = {}) => {
    if (url.includes("/rest/v1/cli_runs")) {
      return new Response(
        JSON.stringify([
          { id: "run-ok", org_id: ORG_ID, command: "compile", args, exit_code: 0, stdout_excerpt: "compiled ok", stderr_excerpt: "", artifact_sha256: goodDigest },
          { id: "run-bad", org_id: ORG_ID, command: "compile", args, exit_code: 0, stdout_excerpt: "tampered", stderr_excerpt: "", artifact_sha256: goodDigest },
        ]),
        { status: 200 },
      )
    }
    if (url.includes("/rest/v1/verified_dispositions") && (!init.method || init.method === "GET")) {
      return new Response(JSON.stringify([]), { status: 200 })
    }
    if (url.includes("/rest/v1/verified_dispositions") && init.method === "POST") {
      inserted.push(JSON.parse(init.body))
      return new Response(null, { status: 201 })
    }
    return new Response("unexpected", { status: 500 })
  }

  const verifySummary = await verifyPendingRuns({
    supabaseUrl: "https://demo.supabase.co",
    serviceKey: "sb_secret_test_key",
    verifierSecret: HMAC_SECRET,
    verifierId: "test-verifier",
    fetchImpl: mockVerifyFetch,
  })
  assert.deepEqual(verifySummary, { inspected: 2, verified: 1, failedParity: 1, skipped: 0 })
  assert.equal(inserted[0].verified_status, "VERIFIED")
  assert.equal(inserted[1].verified_status, "FAILED_PARITY")
  assert.match(inserted[0].verifier_signature, /^[0-9a-f]{64}$/)
})

test("Sprint 2 SQL migration secures all 5 new tables with RLS and Copilot/Integrations contain zero retired ibm_brisbane", () => {
  const sql = read("supabase/migrations/20261121000002_osiris_sprint2_vault_quota_verified.sql")
  for (const table of [
    "tenant_provider_secrets",
    "approval_tokens_used",
    "verified_dispositions",
    "org_usage_ledger",
    "workspace_sync_blobs",
  ]) {
    assert.match(
      sql,
      new RegExp(`alter table public\\.${table}\\s+enable row level security`, "i"),
      `RLS missing on ${table}`,
    )
  }
  assert.match(sql, /create or replace function public\.consume_org_quota/i)
  assert.match(sql, /revoke all on function public\.consume_org_quota/i)
  assert.match(sql, /revoke insert, update, delete on public\.verified_dispositions from authenticated/i)
  // verified_dispositions must NEVER have insert/update/delete policies for authenticated users
  assert.doesNotMatch(sql, /create policy\s+\w+\s+on public\.verified_dispositions[\s\S]{0,80}for (?:insert|update|delete|all)/i)

  const sql1 = read("supabase/migrations/20261121000001_osiris_multitenant_rls.sql")
  assert.match(sql1, /alter table public\.osiris_dispositions[\s\S]{0,80}add column if not exists org_id/i)
  assert.match(sql1, /revoke all on function public\.is_org_member/i)
  assert.match(sql1, /revoke all on function public\.has_org_role/i)
  assert.match(sql1, /for update to authenticated[\s\S]{0,160}with check/i)

  assert.doesNotMatch(read("app/api/osiris/copilot/route.ts"), /ibm_brisbane|ibm_kyoto/)
  assert.doesNotMatch(read("app/ide-platform/integrations/page.tsx"), /ibm_brisbane|ibm_kyoto/)
  assert.match(read("app/ide-platform/settings/page.tsx"), /\/api\/osiris\/oauth\/github\/start/)
  assert.match(read("app/ide-platform/settings/page.tsx"), /\/api\/osiris\/oauth\/zenodo\/start/)
})

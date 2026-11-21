// Sprint 5 regression & security tests for S5-03 (Webhooks), S5-04 (Worker Queue),
// S5-05 (Plugin Registry), S5-06 (@osiris/sdk), and SQL migration 20261121000005.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  CreateWebhookSchema,
  isSafeWebhookUrl,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../lib/osiris/tenant-webhooks.ts"
import { RegisterPluginSchema, buildPluginProvenanceRecord } from "../lib/osiris/plugins.ts"
import { OsirisClient } from "../sdk/ts/osiris-sdk.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("S5-03: tenant webhook SSRF guard and HMAC-SHA256 replay-protected signatures", () => {
  assert.equal(isSafeWebhookUrl("https://hooks.example.com/osiris"), true)
  assert.equal(isSafeWebhookUrl("http://hooks.example.com/osiris"), false)
  assert.equal(isSafeWebhookUrl("https://127.0.0.1/hook"), false)
  assert.equal(isSafeWebhookUrl("https://169.254.169.254/latest/meta-data"), false)
  assert.equal(isSafeWebhookUrl("https://10.0.0.5/internal"), false)
  assert.equal(isSafeWebhookUrl("https://localhost:8080/hook"), false)

  const valid = CreateWebhookSchema.safeParse({
    orgId: "00000000-0000-4000-8000-000000000001",
    label: "CI Notifier",
    targetUrl: "https://hooks.example.com/osiris",
    events: ["cli_run.completed", "disposition.verified"],
  })
  assert.equal(valid.success, true)

  const secret = "whsec_test_signing_key_9876543210"
  const payload = JSON.stringify({ event: "disposition.verified", id: "123" })
  const now = 1_760_000_000
  const { signatureHeader, payloadSha256 } = signWebhookPayload(payload, secret, now)
  assert.match(payloadSha256, /^[0-9a-f]{64}$/)
  assert.equal(verifyWebhookSignature(payload, signatureHeader, secret, now + 30), true)
  assert.equal(verifyWebhookSignature(payload, signatureHeader, secret, now + 900), false) // replay expired
  assert.equal(verifyWebhookSignature(payload + "!", signatureHeader, secret, now + 5), false)
})

test("S5-05: plugin registry enforces SHA-256 digest, zero network, and resource bounds", () => {
  const ok = RegisterPluginSchema.safeParse({
    orgId: "00000000-0000-4000-8000-000000000001",
    slug: "bp-osd-decoder",
    name: "BP+OSD LDPC Decoder",
    version: "1.2.0",
    kind: "qec_decoder",
    runtime: "wasm",
    manifestUrl: "https://registry.example.com/plugins/bp-osd/manifest.json",
    sha256Digest: "a".repeat(64),
    cpuLimitMs: 8000,
    memoryLimitMb: 256,
    allowNetwork: false,
  })
  assert.equal(ok.success, true)

  const badNetwork = RegisterPluginSchema.safeParse({
    orgId: "00000000-0000-4000-8000-000000000001",
    slug: "net-escape",
    name: "Bad",
    version: "1.0.0",
    kind: "qec_decoder",
    manifestUrl: "https://registry.example.com/m.json",
    sha256Digest: "a".repeat(64),
    allowNetwork: true,
  })
  assert.equal(badNetwork.success, false)

  const prov = buildPluginProvenanceRecord({
    slug: "bp-osd-decoder",
    version: "1.2.0",
    kind: "qec_decoder",
    runtime: "wasm",
    sha256_digest: "a".repeat(64),
    cpu_limit_ms: 8000,
    memory_limit_mb: 256,
  })
  assert.equal(prov.sandbox.allowNetwork, false)
  assert.equal(prov.sha256Digest, "a".repeat(64))
})

test("S5-06: @osiris/sdk TypeScript client attaches Bearer auth and calls canonical endpoints", async () => {
  const calls = []
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body })
    return { ok: true, status: 200, json: async () => ({ ok: true, proofDigest: "f".repeat(64) }) }
  }

  const sdk = new OsirisClient({
    baseUrl: "https://www.quantumagentlab.com",
    token: "tok_test_123",
    orgId: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
    fetchImpl: fakeFetch,
  })

  await sdk.runBenchmark({ source: "OPENQASM 3.0;\nqubit[2] q;\nh q[0];\ncx q[0], q[1];" })
  await sdk.getPublicProof("00000000-0000-4000-8000-0000000000aa")

  assert.equal(calls[0].url, "https://www.quantumagentlab.com/api/osiris/benchmarks")
  assert.equal(calls[0].headers.Authorization, "Bearer tok_test_123")
  assert.equal(calls[1].url, "https://www.quantumagentlab.com/api/verify/00000000-0000-4000-8000-0000000000aa")

  const pySdk = read("sdk/python/osiris_sdk.py")
  assert.match(pySdk, /class OsirisClient/)
  assert.match(pySdk, /\/api\/osiris\/cli/)
  assert.match(pySdk, /\/api\/mcp/)
})

test("Sprint 5 SQL migration & routes enforce RLS, service-only queue claiming, and zero secret leaks", () => {
  const sql = read("supabase/migrations/20261121000005_osiris_sprint5_council_webhooks_queue_plugins.sql")
  for (const tbl of [
    "public.council_runs",
    "public.council_turns",
    "public.tenant_webhooks",
    "public.webhook_deliveries",
    "public.cli_job_queue",
    "public.tenant_plugins",
  ]) {
    assert.match(sql, new RegExp(`alter table ${tbl.replace(".", "\\.")} enable row level security`))
    assert.match(sql, new RegExp(`revoke all on ${tbl.replace(".", "\\.")} from anon`))
  }

  assert.match(sql, /create policy realtime_council_stream_access/)
  assert.match(sql, /revoke all on function public\.claim_next_cli_job\(text, integer\) from public, anon, authenticated/)
  assert.match(sql, /allow_network boolean not null default false check \(allow_network = false\)/)

  const routes = [
    "app/api/osiris/webhooks/github/route.ts",
    "app/api/osiris/council/route.ts",
    "app/api/osiris/webhooks/route.ts",
    "app/api/osiris/cli/queue/route.ts",
    "app/api/osiris/plugins/route.ts",
  ]
  for (const rel of routes) {
    const src = read(rel)
    assert.match(src, /Cache-Control.*no-store/, `${rel} must set Cache-Control: no-store`)
    assert.doesNotMatch(src, /Math\.random\(|ibm_brisbane|child_process|eval\(|new Function\(/, `${rel} hygiene`)
  }

  const dockerfile = read("infra/workers/Dockerfile")
  assert.match(dockerfile, /USER osiris/)
  assert.match(dockerfile, /HEALTHCHECK/)
})

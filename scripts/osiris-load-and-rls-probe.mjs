#!/usr/bin/env node
/**
 * Reproducible Cross-Tenant Fail-Closed & Concurrent Latency Probe (Sprint 7 / S7-05).
 *
 * Verifies:
 *   1. Protected `/api/osiris/*` endpoints fail closed with HTTP 401 when unauthenticated.
 *   2. Public endpoints (`/api/health`, `/api/osiris/marketplace`, `/api/osiris/benchmarks`,
 *      `/api/verify/11111111-1111-4111-8111-111111111111`) sustain concurrent requests with
 *      low p95 latency and zero 5xx responses.
 *   3. Optional live Supabase RLS anon isolation check when `SUPABASE_URL` &
 *      `SUPABASE_PUBLISHABLE_KEY` are set in environment.
 *
 * Usage:
 *   node scripts/osiris-load-and-rls-probe.mjs [--url https://www.quantumagentlab.com] [--concurrency 10]
 */

const args = process.argv.slice(2)
const urlIdx = args.indexOf("--url")
const concIdx = args.indexOf("--concurrency")
const BASE_URL = (urlIdx >= 0 && args[urlIdx + 1] ? args[urlIdx + 1] : "https://www.quantumagentlab.com").replace(/\/$/, "")
const CONCURRENCY = Math.min(25, Math.max(1, concIdx >= 0 && args[concIdx + 1] ? Number(args[concIdx + 1]) : 8))

const DUMMY_UUID = "00000000-0000-4000-8000-000000000000"
const DEMO_PROOF_UUID = "11111111-1111-4111-8111-111111111111"

const PROTECTED_GETS = [
  `/api/osiris/cli?orgId=${DUMMY_UUID}`,
  `/api/osiris/cli/queue?orgId=${DUMMY_UUID}`,
  `/api/osiris/copilot/sessions?orgId=${DUMMY_UUID}`,
  `/api/osiris/council?orgId=${DUMMY_UUID}`,
  `/api/osiris/webhooks?orgId=${DUMMY_UUID}`,
  `/api/osiris/plugins?orgId=${DUMMY_UUID}`,
  `/api/osiris/audit/export?orgId=${DUMMY_UUID}`,
  `/api/osiris/org/governance?orgId=${DUMMY_UUID}`,
  `/api/osiris/sync?orgId=${DUMMY_UUID}&workspaceId=${DUMMY_UUID}`,
]

const PROTECTED_POSTS = [
  `/api/osiris/providers/test`,
  `/api/osiris/providers/quantinuum/test`,
  `/api/osiris/providers/quantinuum/submit`,
]

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return Math.round(sorted[idx])
}

async function timedFetch(url, init = {}) {
  const t0 = performance.now()
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) })
  await res.arrayBuffer()
  return { status: res.status, ms: performance.now() - t0 }
}

async function main() {
  let failures = 0
  console.log(`[probe] target=${BASE_URL} concurrency=${CONCURRENCY}`)

  // 1. Fail-closed 401 checks
  for (const ep of PROTECTED_GETS) {
    const r = await timedFetch(`${BASE_URL}${ep}`)
    if (r.status !== 401) {
      console.error(`  FAIL GET ${ep} -> ${r.status} (expected 401)`)
      failures++
    }
  }
  for (const ep of PROTECTED_POSTS) {
    const r = await timedFetch(`${BASE_URL}${ep}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgId: DUMMY_UUID }),
    })
    if (r.status !== 401) {
      console.error(`  FAIL POST ${ep} -> ${r.status} (expected 401)`)
      failures++
    }
  }
  console.log(`[probe] fail-closed auth checks: ${PROTECTED_GETS.length + PROTECTED_POSTS.length - failures}/${PROTECTED_GETS.length + PROTECTED_POSTS.length} passed`)

  // 2. Concurrent public API latency sweep
  const targets = [
    { label: "GET /api/health", fn: () => timedFetch(`${BASE_URL}/api/health`) },
    { label: "GET /api/osiris/marketplace", fn: () => timedFetch(`${BASE_URL}/api/osiris/marketplace`) },
    { label: "GET /api/verify/demo", fn: () => timedFetch(`${BASE_URL}/api/verify/${DEMO_PROOF_UUID}`) },
    {
      label: "POST /api/osiris/benchmarks",
      fn: () =>
        timedFetch(`${BASE_URL}/api/osiris/benchmarks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nh q[0];\ncx q[0], q[1];',
            shots: 256,
            seed: 42,
            backends: ["statevector", "qccd", "quantinuum_h2_1", "ibm_fez"],
          }),
        }),
    },
  ]

  for (const t of targets) {
    const results = await Promise.all(Array.from({ length: CONCURRENCY }, () => t.fn()))
    const times = results.map((r) => r.ms).sort((a, b) => a - b)
    const bad = results.filter((r) => r.status !== 200)
    if (bad.length > 0) failures += bad.length
    console.log(
      `  ${t.label.padEnd(28)} ok=${results.length - bad.length}/${results.length} p50=${percentile(times, 50)}ms p95=${percentile(times, 95)}ms p99=${percentile(times, 99)}ms`,
    )
  }

  // 3. Optional Supabase anon RLS check
  const sbUrl = process.env.SUPABASE_URL?.trim()
  const sbKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim()
  if (sbUrl && sbKey) {
    const privateTables = [
      "organizations",
      "tenant_provider_secrets",
      "council_runs",
      "tenant_webhooks",
      "cli_job_queue",
      "tenant_plugins",
      "benchmark_runs",
    ]
    let rlsOk = 0
    for (const tbl of privateTables) {
      const r = await timedFetch(`${sbUrl.replace(/\/$/, "")}/rest/v1/${tbl}?select=id&limit=1`, {
        headers: { apikey: sbKey },
      })
      if (r.status === 401) rlsOk++
      else {
        console.error(`  FAIL Supabase anon SELECT ${tbl} -> ${r.status} (expected 401)`)
        failures++
      }
    }
    console.log(`[probe] Supabase anon RLS isolation: ${rlsOk}/${privateTables.length} passed`)
  }

  if (failures > 0) {
    console.error(`[probe] FAILED with ${failures} violation(s)`)
    process.exit(1)
  }
  console.log("[probe] ALL CHECKS PASSED")
}

main().catch((err) => {
  console.error("[probe] fatal:", err)
  process.exit(1)
})

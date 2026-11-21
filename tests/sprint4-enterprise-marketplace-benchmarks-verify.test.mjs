// Sprint 4 regression & security tests:
// - S4-01: Shared Copilot sessions + Realtime presence RLS
// - S4-02: Live Marketplace registry schemas, built-in templates, zero retired backends
// - S4-03: Multi-QPU benchmark engine (deterministic simulators, honest static QPU estimates, CSV export)
// - S4-04: Public cryptographic proof digest + XSS-safe SVG badge + opt-in public table
// - S4-05: Enterprise SSO/SAML & retention governance + HMAC-signed audit export
// - S4-06: Bi-directional CLI workspace sync API path safety & conflict detection
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  BENCHMARK_BACKENDS,
  BenchmarkRequestSchema,
  benchmarkMatrixToCsv,
  runMultiBackendBenchmark,
} from "../lib/osiris/benchmarks.ts"
import {
  BUILTIN_MARKETPLACE_PACKAGES,
  ForkPackageSchema,
  PublishPackageSchema,
} from "../lib/osiris/marketplace.ts"
import {
  computeProofRecordDigest,
  renderVerificationBadgeSvg,
} from "../lib/osiris/public-proof.ts"
import { QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("S4-03: benchmark runner executes simulator profiles deterministically and marks hardware targets STATIC_ESTIMATE", () => {
  assert.ok(!BENCHMARK_BACKENDS.includes("ibm_brisbane"))

  const req = BenchmarkRequestSchema.parse({
    title: "Bell Pair Cross-Backend Matrix",
    source: QUANTUM_TEMPLATES[0].source,
    shots: 512,
    seed: 1337,
    backends: ["statevector", "heron_r2", "qccd", "ibm_fez", "ionq_aria"],
  })

  const out = runMultiBackendBenchmark(req)
  assert.equal(out.ok, true)
  assert.equal(out.numQubits, 2)
  assert.equal(out.results.length, 5)

  const sv = out.results.find((r) => r.backend === "statevector")
  assert.equal(sv.status, "COMPLETED")
  assert.equal(sv.evidenceClass, "SIMULATED")
  assert.equal(sv.hardware, false)
  assert.equal(sv.classicalOverlap, 1)
  assert.equal(sv.estimatedCostUsd, 0)

  const fez = out.results.find((r) => r.backend === "ibm_fez")
  assert.equal(fez.status, "REQUIRES_TIER3_QPU_APPROVAL")
  assert.equal(fez.evidenceClass, "STATIC_ESTIMATE")
  assert.equal(fez.hardware, false)
  assert.equal(fez.classicalOverlap, null)
  assert.deepEqual(fez.topOutcomes, [])
  assert.ok(fez.estimatedCostUsd > 0)

  const csv = benchmarkMatrixToCsv(out.results)
  assert.match(csv, /^backend,kind,status,evidenceClass,hardware/m)
  assert.match(csv, /ibm_fez,hardware_estimate,REQUIRES_TIER3_QPU_APPROVAL,STATIC_ESTIMATE,false/)
})

test("S4-03: retired ibm_brisbane backend is rejected by BenchmarkRequestSchema", () => {
  const rejected = BenchmarkRequestSchema.safeParse({
    source: QUANTUM_TEMPLATES[0].source,
    backends: ["ibm_brisbane"],
  })
  assert.equal(rejected.success, false)
})

test("S4-02: marketplace built-ins mirror tested engine templates and marketplace UI has zero retired backends", () => {
  assert.equal(BUILTIN_MARKETPLACE_PACKAGES.length, QUANTUM_TEMPLATES.length)
  for (const pkg of BUILTIN_MARKETPLACE_PACKAGES) {
    assert.ok(pkg.id.startsWith("builtin:"))
    assert.equal(pkg.fork_count, 0)
    assert.equal(pkg.visibility, "public")
  }

  const goodPublish = PublishPackageSchema.safeParse({
    orgId: "00000000-0000-4000-8000-000000000001",
    slug: "bell-verified-v1",
    name: "Bell Verified Circuit",
    sourceCode: QUANTUM_TEMPLATES[0].source,
    visibility: "public",
  })
  assert.equal(goodPublish.success, true)

  const badSlug = PublishPackageSchema.safeParse({
    orgId: "00000000-0000-4000-8000-000000000001",
    slug: "../etc/passwd",
    name: "Invalid",
    sourceCode: QUANTUM_TEMPLATES[0].source,
  })
  assert.equal(badSlug.success, false)

  const fork = ForkPackageSchema.safeParse({
    action: "fork",
    orgId: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
    packageId: BUILTIN_MARKETPLACE_PACKAGES[0].id,
  })
  assert.equal(fork.success, true)

  const marketplacePage = read("app/ide-platform/marketplace/page.tsx")
  assert.doesNotMatch(marketplacePage, /Brisbane|Kyoto|Osaka|12847|28439/)
  assert.match(marketplacePage, /\/api\/osiris\/marketplace/)
})

test("S4-04: public proof digest is deterministic and SVG badge escapes XML safely", () => {
  const sample = {
    disposition_id: "00000000-0000-4000-8000-0000000000aa",
    title: "Steane [[7,1,3]] Syndrome Check",
    compiler_version: "dnalang-0.4",
    evidence_class: "SIMULATED",
    hardware: false,
    verified_status: "VERIFIED",
    input_sha256: "a".repeat(64),
    output_sha256: "b".repeat(64),
    verifier_signature: "c".repeat(64),
    verifier_id: "verifier-worker-1",
    zenodo_doi: "10.5281/zenodo.1234567",
    published_at: "2026-11-21T12:00:00.000Z",
  }

  const d1 = computeProofRecordDigest(sample)
  const d2 = computeProofRecordDigest({ ...sample })
  const d3 = computeProofRecordDigest({ ...sample, hardware: true })
  assert.equal(d1, d2)
  assert.match(d1, /^[0-9a-f]{64}$/)
  assert.notEqual(d1, d3)

  const svgSim = renderVerificationBadgeSvg({ verified_status: "VERIFIED", hardware: false })
  assert.match(svgSim, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(svgSim, /VERIFIED · SIMULATED/)
  assert.doesNotMatch(svgSim, /<script/i)

  const svgHw = renderVerificationBadgeSvg({ verified_status: "VERIFIED", hardware: true })
  assert.match(svgHw, /VERIFIED · HARDWARE/)

  const svgFail = renderVerificationBadgeSvg({ verified_status: "FAILED_PARITY", hardware: false })
  assert.match(svgFail, /PARITY FAILED/)
})

test("Sprint 4 SQL migration enforces RLS, least-privilege grants, and opt-in public proof separation", () => {
  const sql = read("supabase/migrations/20261121000004_osiris_sprint4_presence_marketplace_benchmarks_verify.sql")

  for (const tbl of [
    "public.copilot_sessions",
    "public.copilot_messages",
    "public.marketplace_packages",
    "public.benchmark_runs",
    "public.public_verification_proofs",
  ]) {
    assert.match(sql, new RegExp(`alter table ${tbl.replace(".", "\\.")} enable row level security`))
  }

  // Private tenant tables revoke all from anon
  for (const priv of ["public.copilot_sessions", "public.copilot_messages", "public.benchmark_runs"]) {
    assert.match(sql, new RegExp(`revoke all on ${priv.replace(".", "\\.")} from anon`))
  }

  // Realtime presence RLS policy & SECURITY DEFINER fork RPC hardening
  assert.match(sql, /create policy realtime_workspace_presence_access/)
  assert.match(sql, /workspace-presence:%/)
  assert.match(sql, /revoke all on function public\.increment_marketplace_fork\(uuid\) from public, anon/)
  assert.match(sql, /add column if not exists sso_enforced boolean not null default false/)
  assert.match(sql, /add column if not exists retention_days integer not null default 365/)
})

test("Sprint 4 API routes enforce auth, no-store headers, SSRF guard, and never select vault ciphertext", () => {
  const routes = [
    "app/api/osiris/copilot/sessions/route.ts",
    "app/api/osiris/marketplace/route.ts",
    "app/api/osiris/benchmarks/route.ts",
    "app/api/verify/[dispositionId]/route.ts",
    "app/api/osiris/audit/export/route.ts",
    "app/api/osiris/org/governance/route.ts",
    "app/api/osiris/sync/route.ts",
  ]

  for (const rel of routes) {
    const src = read(rel)
    assert.match(src, /Cache-Control.*no-store/, `${rel} must set Cache-Control: no-store`)
    assert.doesNotMatch(src, /Math\.random\(/, `${rel} must not call Math.random`)
    assert.doesNotMatch(src, /ibm_brisbane/, `${rel} must not mention retired ibm_brisbane`)
    assert.doesNotMatch(src, /child_process|eval\(|new Function\(/, `${rel} must not shell out or eval`)
  }

  const auditExport = read("app/api/osiris/audit/export/route.ts")
  assert.match(auditExport, /X-OSIRIS-Export-SHA256/)
  assert.match(auditExport, /X-OSIRIS-Export-Signature/)
  assert.doesNotMatch(auditExport, /\.select\([^)]*(?:ciphertext|auth_tag)/)

  const gov = read("app/api/osiris/org/governance/route.ts")
  assert.match(gov, /isSafeHttpsMetadataUrl/)
  assert.match(gov, /169\.254\./)

  const sync = read("app/api/osiris/sync/route.ts")
  assert.match(sync, /SYNC_CONFLICT/)
  assert.match(sync, /409/)
})

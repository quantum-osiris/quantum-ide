// Sprint 1 (S1-01, S1-02 & Live Terminal) security, schema, streaming, and RLS regression tests.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import {
  ACTIVE_QPU_BACKENDS,
  COMMAND_TIERS,
  CliRequestSchema,
  OsirisCliCommandSchema,
  SafePath,
  assertSafeTenantWorkspacePath,
  buildCliArgv,
  cliStreamChannel,
  commandShots,
  isHardwareCommand,
} from "../lib/osiris/cli-contracts.ts"
import { dispatchWorkerCli } from "../lib/osiris/cli-worker-client.ts"
import { parseAnsi, stripAnsi } from "../lib/osiris/ansi-parser.ts"
import { isProtectedWorkspacePath } from "../lib/osiris-hosted-workspace/config.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

const ORG_ID = "11111111-1111-4111-8111-111111111111"
const WS_ID = "22222222-2222-4222-8222-222222222222"
const RUN_ID = "33333333-3333-4333-8333-333333333333"

function walkTs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) walkTs(full, out)
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

test("S1-01: apikey.json is untracked, hardcoded Supabase ref is removed, and proxy covers protected routes", () => {
  assert.equal(existsSync(path.join(ROOT, "apikey.json")), false, "apikey.json must not exist in the repo")
  const gitignore = read(".gitignore")
  assert.match(gitignore, /^apikey\.json$/m)

  for (const dir of ["lib", "app"]) {
    for (const full of walkTs(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, full)
      const src = readFileSync(full, "utf8")
      assert.doesNotMatch(src, /eirdsaeutzkzepibnfxf/, `Hardcoded Supabase ref found in ${rel}`)
    }
  }

  const proxy = read("proxy.ts")
  for (const route of [
    "/mission-control/workspace/:path*",
    "/mission-control/developer/:path*",
    "/ide-platform/:path*",
    "/workspace/:path*",
    "/api/osiris/:path*",
  ]) {
    assert.ok(proxy.includes(route), `proxy.ts matcher missing ${route}`)
  }

  for (const route of [
    "/mission-control/workspace",
    "/mission-control/workspace/projects/123",
    "/mission-control/developer",
    "/ide-platform",
    "/ide-platform/editor",
    "/ide-platform/integrations",
    "/ide-platform/settings",
    "/workspace/project/123",
  ]) {
    assert.equal(isProtectedWorkspacePath(route), true, `${route} must require authentication`)
  }
  for (const route of [
    "/auth",
    "/benchmarks",
    "/ide-platform/terminal",
    "/ide-platform/quantinuum",
    "/mission-control/workspace/sign-in",
    "/mission-control",
    "/api/osiris/auth/providers",
  ]) {
    assert.equal(isProtectedWorkspacePath(route), false, `${route} must remain public at the page gate`)
  }

  const proxyImplementation = read("lib/osiris-hosted-workspace/proxy.ts")
  assert.match(proxyImplementation, /client\.auth\.getClaims\(\)/)
  assert.match(proxyImplementation, /isProtectedWorkspacePath/)
  assert.match(proxyImplementation, /NextResponse\.redirect/)
  assert.match(proxyImplementation, /Cache-Control", "private, no-store"/)
})

test("S1-01: Supabase multi-tenant RLS migration secures all 8 tables, immutable ledgers, and private Realtime channels", () => {
  const sql = read("supabase/migrations/20261121000001_osiris_multitenant_rls.sql")

  for (const table of [
    "organizations",
    "organization_members",
    "workspaces",
    "projects",
    "tasks",
    "cli_runs",
    "osiris_dispositions",
    "tenant_api_keys",
  ]) {
    assert.match(
      sql,
      new RegExp(`alter table public\\.${table}\\s+enable row level security`, "i"),
      `RLS not enabled on public.${table}`,
    )
  }

  assert.match(sql, /create or replace function public\.is_org_member\(target_org_id uuid\)/i)
  assert.match(sql, /create or replace function public\.has_org_role\(target_org_id uuid, allowed_roles text\[\]\)/i)
  assert.match(sql, /security definer/i)
  assert.match(sql, /alter publication supabase_realtime add table public\.cli_runs/i)
  assert.match(sql, /create policy realtime_org_channel_access[\s\S]*on realtime\.messages/i)
  assert.match(sql, /realtime\.topic\(\) like 'cli-stream:%'/i)

  // Immutable append-only audit ledgers must never grant update/delete policies to authenticated tenants
  assert.doesNotMatch(sql, /create policy\s+\w+\s+on public\.cli_runs[\s\S]{0,80}for (?:update|delete|all)/i)
  assert.doesNotMatch(sql, /create policy\s+\w+\s+on public\.osiris_dispositions[\s\S]{0,80}for (?:update|delete|all)/i)
})

test("S1-02: cli-contracts enforces SafePath, governance tiers, active QPU backends, and strict argv tokenization", () => {
  assert.equal(ACTIVE_QPU_BACKENDS.includes("ibm_brisbane"), false)
  assert.deepEqual([...ACTIVE_QPU_BACKENDS], ["ibm_fez", "ibm_marrakesh", "ibm_torino", "ionq_aria", "braket_sv1"])

  // Reject path traversal & shell injection attempts
  for (const bad of [
    "../secret.dna",
    "circuits/../../etc/passwd",
    "/etc/passwd",
    "bell.dna; rm -rf /",
    "bell.dna && whoami",
    "dir\\file.dna",
    "./bell.dna",
    "bell.dna/",
    "",
  ]) {
    assert.equal(SafePath.safeParse(bad).success, false, `Expected SafePath to reject ${JSON.stringify(bad)}`)
  }
  assert.equal(SafePath.safeParse("circuits/bell_state-v1.dna").success, true)

  // Governance tiers
  assert.equal(COMMAND_TIERS.compile, 1)
  assert.equal(COMMAND_TIERS.sim, 1)
  assert.equal(COMMAND_TIERS["qec-decode"], 1)
  assert.equal(COMMAND_TIERS.init, 2)
  assert.equal(COMMAND_TIERS.plan, 2)
  assert.equal(COMMAND_TIERS.verify, 2)
  assert.equal(COMMAND_TIERS.submit, 3)
  assert.equal(COMMAND_TIERS["agent-council"], 3)

  // Parse & tokenize Tier 1 sim command
  const simCmd = OsirisCliCommandSchema.parse({ cmd: "sim", file: "circuits/bell.dna", shots: 2048, noiseModel: "heron_r2", seed: 42 })
  assert.deepEqual(buildCliArgv(simCmd), ["sim", "circuits/bell.dna", "--shots", "2048", "--noise", "heron_r2", "--seed", "42"])
  assert.equal(commandShots(simCmd), 2048)
  assert.equal(isHardwareCommand(simCmd), false)

  // Hardware submit: dryRun=true uses 0 hardware shots and hardware=false; dryRun=false flags hardware=true
  const drySubmit = OsirisCliCommandSchema.parse({ cmd: "submit", file: "bell.dna", backend: "ibm_fez", shots: 1024, dryRun: true })
  assert.equal(commandShots(drySubmit), 0)
  assert.equal(isHardwareCommand(drySubmit), false)
  assert.ok(buildCliArgv(drySubmit).includes("--dry-run"))

  const liveSubmit = OsirisCliCommandSchema.parse({ cmd: "submit", file: "bell.dna", backend: "ibm_fez", shots: 1024, dryRun: false })
  assert.equal(commandShots(liveSubmit), 1024)
  assert.equal(isHardwareCommand(liveSubmit), true)
  assert.equal(buildCliArgv(liveSubmit).includes("--dry-run"), false)

  // Retired backend rejected
  assert.equal(
    OsirisCliCommandSchema.safeParse({ cmd: "submit", file: "bell.dna", backend: "ibm_brisbane", shots: 1024 }).success,
    false,
  )

  // Full request schema + channel helper + tenant path jail
  const req = CliRequestSchema.parse({
    runId: RUN_ID,
    orgId: ORG_ID,
    workspaceId: WS_ID,
    command: { cmd: "compile", file: "bell.dna" },
  })
  assert.equal(req.approvedByHuman, false)
  assert.equal(cliStreamChannel(ORG_ID, RUN_ID), `cli-stream:${ORG_ID}:${RUN_ID}`)

  const jailed = assertSafeTenantWorkspacePath("/var/lib/osiris/workspaces", ORG_ID, WS_ID)
  assert.equal(jailed, `/var/lib/osiris/workspaces/${ORG_ID}/${WS_ID}`)
  assert.throws(() => assertSafeTenantWorkspacePath("/var/lib/osiris/workspaces", "../escape", WS_ID))
})

test("S1-02: dispatchWorkerCli fails closed without OSIRIS_CLI_WORKER_URL and streams NDJSON chunks with SHA-256 digest", async () => {
  // Fail-closed when workerUrl is absent
  const refused = await dispatchWorkerCli({
    orgId: ORG_ID,
    workspaceId: WS_ID,
    runId: RUN_ID,
    command: { cmd: "compile", file: "bell.dna", target: "openqasm3" },
    workerUrl: null,
  })
  assert.equal(refused.ok, false)
  assert.equal(refused.errorCode, "BACKEND_REQUIRED")
  assert.match(refused.artifactSha256, /^[0-9a-f]{64}$/)

  // Mocked streaming NDJSON worker response
  const received = []
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"stream":"stdout","text":"\\u001b[32mCompiled bell.dna\\u001b[0m\\n","seq":1}\n'))
      controller.enqueue(encoder.encode('{"stream":"stderr","text":"warn: ideal simulator\\n","seq":2}\n'))
      controller.enqueue(encoder.encode('{"type":"done","exitCode":0}\n'))
      controller.close()
    },
  })

  const seenRequests = []
  const mockFetch = async (url, init) => {
    seenRequests.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "application/x-ndjson" },
    })
  }

  const res = await dispatchWorkerCli({
    orgId: ORG_ID,
    workspaceId: WS_ID,
    runId: RUN_ID,
    command: { cmd: "compile", file: "bell.dna", target: "openqasm3" },
    workerUrl: "https://worker.internal",
    workerToken: "secret-worker-token-value",
    // file commands must deliver the exact saved bytes (input identity); the worker never uses its own copies
    inputs: [{ path: "bell.dna", sha256: "0".repeat(64), content: "organism Bell {}" }],
    onChunk: (chunk) => {
      received.push(chunk)
    },
    fetchImpl: mockFetch,
  })

  assert.equal(res.ok, true)
  assert.equal(res.exitCode, 0)
  assert.equal(received.length, 2)
  assert.equal(received[0].stream, "stdout")
  assert.equal(received[1].stream, "stderr")
  assert.match(res.stdout, /Compiled bell\.dna/)
  assert.match(res.stderr, /ideal simulator/)
  assert.match(res.artifactSha256, /^[0-9a-f]{64}$/)
  assert.equal(seenRequests[0].url, "https://worker.internal/v1/cli/run")
  assert.equal(seenRequests[0].headers["X-OSIRIS-Worker-Token"], "secret-worker-token-value")
  assert.deepEqual(seenRequests[0].body.argv, ["compile", "bell.dna", "--target", "openqasm3"])
  assert.equal(seenRequests[0].body.inputs[0].path, "bell.dna")
})

test("S1-02 API route enforces auth (401), body size (413), quota (429), Tier 2/3 approval (409), private Broadcast, and no-store", () => {
  const route = read("app/api/osiris/cli/route.ts")
  assert.match(route, /workspaceClient\(/)
  assert.match(route, /MAX_CLI_BODY_BYTES/)
  assert.match(route, /413/)
  assert.match(route, /401/)
  assert.match(route, /429/)
  assert.match(route, /requiresApproval:\s*true/)
  assert.match(route, /409/)
  assert.match(route, /config:\s*\{\s*private:\s*true\s*\}/)
  assert.match(route, /Cache-Control["']?\s*:\s*["']no-store["']/)
  assert.match(route, /UNVERIFIED_CLI_OUTPUT/)
  assert.doesNotMatch(route, /verificationStatus:\s*["']VERIFIED["']/)
})

test("ANSI SGR parser safely handles colors, bold/dim, resets, stderr defaults, and stripAnsi()", () => {
  const spans = parseAnsi("\x1b[1;32mPASS\x1b[0m normal \x1b[2;33mwarn\x1b[39m tail")
  assert.deepEqual(spans, [
    { text: "PASS", color: "#34d399", bold: true, dim: false },
    { text: " normal ", color: undefined, bold: false, dim: false },
    { text: "warn", color: "#fbbf24", bold: false, dim: true },
    { text: " tail", color: undefined, bold: false, dim: true },
  ])

  const stderrSpans = parseAnsi("err \x1b[36mcyan\x1b[0m back", "#f87171")
  assert.equal(stderrSpans[0].color, "#f87171")
  assert.equal(stderrSpans[1].color, "#22d3ee")
  assert.equal(stderrSpans[2].color, "#f87171")

  assert.equal(stripAnsi("\x1b[1;32mPASS\x1b[0m \x1b[31mFAIL\x1b[0m"), "PASS FAIL")

  // Ensure live terminal never uses dangerouslySetInnerHTML
  const terminalComponent = read("components/workbench/osiris-live-terminal.tsx")
  assert.doesNotMatch(terminalComponent, /dangerouslySetInnerHTML/)
  assert.match(terminalComponent, /parseAnsi/)
  assert.match(terminalComponent, /stripAnsi/)
  assert.match(terminalComponent, /Artifact SHA-256/)
})

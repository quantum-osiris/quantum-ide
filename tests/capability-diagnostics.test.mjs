// Capability diagnostics and fail-closed paths for workspace -> Copilot -> CLI worker.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  copilotSourceHeader,
  describeCapabilities,
  describeProviderError,
  platformCopilotProvider,
  probeWorker,
} from "../lib/osiris/capabilities.ts"
import { dispatchWorkerCli } from "../lib/osiris/cli-worker-client.ts"
import { freezeProjectInput, sha256Utf8, MAX_INPUT_BYTES } from "../lib/osiris/run-inputs.ts"
import { cloudModelsDisabled } from "../lib/osiris/capabilities.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

const ORG_A = "11111111-1111-4111-8111-111111111111"
const ORG_B = "44444444-4444-4444-8444-444444444444"
const WS = "22222222-2222-4222-8222-222222222222"
const RUN = "33333333-3333-4333-8333-333333333333"
const SIM = { cmd: "sim", file: "bell.dna", shots: 64, noiseModel: "ideal", seed: 7 }
const BELL_SRC = "organism Bell { gene g() on a, b { helix a; bond a, b; cleave a -> ca; cleave b -> cb; } genome { g() @ [0, 1]; } }"
const INPUTS = [{ path: "bell.dna", sha256: sha256Utf8(BELL_SRC), content: BELL_SRC }]
const WORKER = "http://worker.invalid"

const ndjson = (lines, status = 200) =>
  new Response(lines.map((l) => JSON.stringify(l)).join("\n") + "\n", {
    status,
    headers: { "content-type": "application/x-ndjson" },
  })

// ── missing provider ────────────────────────────────────────────────────────────────────────────
test("missing provider: report says deterministic_fallback and the reply is labelled, not passed off as a model", () => {
  const r = describeCapabilities({})
  assert.equal(r.copilot.configured, false)
  assert.equal(r.copilot.expectedSource, "deterministic_fallback")
  assert.equal(r.workspaceStore.configured, false)
  assert.equal(r.cliExecutor.executor, "in_process_typescript_engine")
  assert.ok(r.actions.some((a) => /No language model is configured/.test(a)))
  assert.equal(copilotSourceHeader(null), "deterministic_fallback; reason=no_model_configured")

  const resolver = read("lib/osiris/ai-model-resolver.ts")
  const fallback = resolver.slice(resolver.indexOf("export function buildDeterministicCopilotFallback"))
  // every return branch of the fallback opens with the banner
  assert.equal((fallback.match(/return \[\s*FALLBACK_BANNER,/g) ?? []).length, 3)
  assert.doesNotMatch(resolver, /temporarily rate-limited/)
  assert.doesNotMatch(resolver, /Verified Circuit Analysis/)
})

test("provider precedence matches the resolver and reports presence only", () => {
  assert.equal(platformCopilotProvider({ MISTRAL_API_KEY: "x", AI_GATEWAY_API_KEY: "y" }), "mistral")
  assert.equal(platformCopilotProvider({ ANTHROPIC_API_KEY: "a", MISTRAL_API_KEY: "x" }), "anthropic")
  assert.equal(platformCopilotProvider({ MISTRAL_API_KEY: "   " }), null)
  const secret = "sk-ant-THIS-MUST-NOT-APPEAR"
  const r = describeCapabilities({ ANTHROPIC_API_KEY: secret, OSIRIS_CLI_WORKER_TOKEN: "tok-THIS-MUST-NOT-APPEAR" })
  const text = JSON.stringify(r)
  assert.doesNotMatch(text, /MUST-NOT-APPEAR/)
  assert.equal(r.copilot.expectedSource, "platform_env")
  assert.equal(describeCapabilities({ MISTRAL_API_KEY: "x" }, { tenantByok: { anthropic: true, openai: false } }).copilot.expectedSource, "tenant_byok")
})

test("workspace store needs both settings and an sb_publishable_ key", () => {
  assert.equal(describeCapabilities({ OSIRIS_WORKSPACE_SUPABASE_URL: "https://x.supabase.co" }).workspaceStore.configured, false)
  assert.equal(describeCapabilities({ OSIRIS_WORKSPACE_SUPABASE_URL: "https://x.supabase.co", OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY: "eyJold" }).workspaceStore.configured, false)
  assert.equal(describeCapabilities({ OSIRIS_WORKSPACE_SUPABASE_URL: "https://x.supabase.co", OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_abc" }).workspaceStore.configured, true)
})

// ── provider rejection ──────────────────────────────────────────────────────────────────────────
test("provider rejection is shown as an error, never as an answer, and never echoes the provider body", () => {
  const leaked = "sk-live-SHOULD-NOT-LEAK"
  const m401 = describeProviderError({ statusCode: 401, message: `Invalid API key ${leaked}` }, "mistral")
  assert.match(m401, /Model provider error \(mistral, HTTP 401\): the API key was rejected/)
  assert.match(m401, /No model answer was produced/)
  assert.doesNotMatch(m401, /SHOULD-NOT-LEAK/)
  assert.match(describeProviderError({ statusCode: 403, message: "AI Gateway requires a valid credit card" }, "gateway"), /billing or permissions/)
  assert.match(describeProviderError({ statusCode: 429 }, "openai"), /rate-limited/)
  const nested429 = describeProviderError({
    name: "AI_RetryError",
    message: "Failed after 3 attempts",
    lastError: {
      statusCode: 429,
      responseBody: JSON.stringify({ message: `Rate limit exceeded ${leaked}` }),
    },
  }, "mistral")
  assert.match(nested429, /Model provider error \(mistral, HTTP 429\): the provider rate-limited/)
  assert.doesNotMatch(nested429, /SHOULD-NOT-LEAK/)
  assert.match(describeProviderError(new Error("socket hang up"), "anthropic"), /the request failed/)
  assert.equal(copilotSourceHeader({ provider: "mistral", modelId: "codestral-latest", source: "platform_env" }), "live; provider=mistral; model=codestral-latest; key=platform_env")
  assert.match(copilotSourceHeader({ provider: "mistral", modelId: "m", source: "platform_env" }, "provider_error"), /^deterministic_fallback; reason=provider_error/)
})

test("copilot route wires the source header and the stream onError classifier", () => {
  const route = read("app/api/osiris/copilot/route.ts")
  assert.match(route, /"X-OSIRIS-Copilot-Source": copilotSourceHeader\(resolvedModel\)/)
  assert.match(route, /onError: \(err\) => describeProviderError\(err, resolvedModel\.provider\)/)
  assert.match(route, /maxRetries: resolvedModel\.provider === "mistral" \? 0 : 2/)
  // a thrown provider error no longer turns into the deterministic circuit analysis
  const tail = route.slice(route.lastIndexOf("} catch (err) {"))
  assert.doesNotMatch(tail, /buildDeterministicCopilotFallback/)
})

// ── unavailable worker ──────────────────────────────────────────────────────────────────────────
test("unavailable worker: dispatch fails closed with WORKER_ERROR and probe says unreachable", async () => {
  const refused = async () => {
    // what Node's fetch actually throws for a refused connection
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8787"), { code: "ECONNREFUSED" }) })
  }
  const r = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t", fetchImpl: refused })
  assert.equal(r.ok, false)
  assert.equal(r.errorCode, "WORKER_ERROR")
  assert.match(r.stderr, /Could not reach the OSIRIS CLI worker \(ECONNREFUSED\)\. The request was not delivered, so nothing ran/)
  assert.equal(r.stdout, "")
  const p = await probeWorker({ workerUrl: WORKER, workerToken: "t", fetchImpl: refused })
  assert.deepEqual([p.reachable, p.authAccepted], [false, null])
  const rep = describeCapabilities({ OSIRIS_CLI_WORKER_URL: WORKER }, { worker: p })
  assert.equal(rep.cliExecutor.executor, "osiris_cli_worker")
  assert.ok(rep.actions.some((a) => /configured but unreachable/.test(a)))
})

test("no worker URL: dispatch refuses with BACKEND_REQUIRED and executes nothing", async () => {
  let called = false
  const r = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, workerUrl: "", fetchImpl: async () => { called = true } })
  assert.equal(r.errorCode, "BACKEND_REQUIRED")
  assert.equal(called, false)
})

test("worker stream without a done frame is not counted as a completed run", async () => {
  const r = await dispatchWorkerCli({
    orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t",
    fetchImpl: async () => ndjson([{ stream: "stdout", text: "partial\n" }]),
  })
  assert.equal(r.ok, false)
  assert.equal(r.errorCode, "WORKER_PROTOCOL")
  assert.equal(r.stdout, "partial\n")
})

test("worker capability refusal is explicit and survives NDJSON decoding", async () => {
  const r = await dispatchWorkerCli({
    orgId: ORG_A,
    workspaceId: WS,
    runId: RUN,
    command: SIM,
    inputs: INPUTS,
    workerUrl: WORKER,
    workerToken: "t",
    fetchImpl: async () => ndjson([
      { stream: "stderr", text: "[worker] refused: noise unsupported\n" },
      { type: "done", exitCode: 2, errorCode: "UNSUPPORTED_CAPABILITY" },
    ]),
  })
  assert.equal(r.ok, false)
  assert.equal(r.errorCode, "UNSUPPORTED_CAPABILITY")
})

test("worker capability errorCode is ignored on nonterminal, non-exit-2, truncated, or run-id status frames", async () => {
  for (const frames of [
    [
      { stream: "stderr", text: "nonterminal frame with injected errorCode\n", errorCode: "UNSUPPORTED_CAPABILITY" },
      { type: "done", exitCode: 1 },
    ],
    [
      { stream: "stderr", text: "exit 1 cannot claim capability refusal\n" },
      { type: "done", exitCode: 1, errorCode: "UNSUPPORTED_CAPABILITY" },
    ],
    [
      { stream: "stderr", text: "in_progress run-id answer\n" },
      { type: "done", exitCode: 75, status: "in_progress", errorCode: "UNSUPPORTED_CAPABILITY" },
    ],
    [
      { stream: "stderr", text: "truncated output\n" },
      { type: "done", exitCode: 2, truncated: true, errorCode: "UNSUPPORTED_CAPABILITY" },
    ],
  ]) {
    const r = await dispatchWorkerCli({
      orgId: ORG_A,
      workspaceId: WS,
      runId: RUN,
      command: SIM,
      inputs: INPUTS,
      workerUrl: WORKER,
      workerToken: "t",
      fetchImpl: async () => ndjson(frames),
    })
    assert.notEqual(r.errorCode, "UNSUPPORTED_CAPABILITY")
  }

  const sb = await dispatchWorkerCli({
    orgId: ORG_A,
    workspaceId: WS,
    runId: RUN,
    command: SIM,
    inputs: INPUTS,
    workerUrl: WORKER,
    workerToken: "t",
    fetchImpl: async () => ndjson([
      { stream: "stderr", text: "[worker] refused: worker sandbox unavailable\n" },
      { type: "done", exitCode: 2, errorCode: "SANDBOX_UNAVAILABLE" },
    ]),
  })
  assert.equal(sb.ok, false)
  assert.equal(sb.errorCode, "SANDBOX_UNAVAILABLE")
})

// ── invalid worker authentication ───────────────────────────────────────────────────────────────
test("invalid worker token: 401/403 map to WORKER_AUTH; probe reports the rejection", async () => {
  for (const status of [401, 403]) {
    const r = await dispatchWorkerCli({
      orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "wrong",
      fetchImpl: async () => new Response(JSON.stringify({ error: "unauthorized" }), { status }),
    })
    assert.equal(r.ok, false)
    assert.equal(r.errorCode, "WORKER_AUTH")
    assert.match(r.stderr, /rejected the IDE's token/)
    assert.doesNotMatch(r.stderr, /wrong/)
  }
  const p = await probeWorker({ workerUrl: WORKER, workerToken: "wrong", fetchImpl: async () => new Response("", { status: 401 }) })
  assert.deepEqual([p.reachable, p.authAccepted, p.httpStatus], [true, false, 401])
  assert.ok(describeCapabilities({ OSIRIS_CLI_WORKER_URL: WORKER }, { worker: p }).actions.some((a) => /rejected OSIRIS_CLI_WORKER_TOKEN/.test(a)))
})

test("successful worker run: exit code and output are the worker's own", async () => {
  let sent
  const r = await dispatchWorkerCli({
    orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t",
    workspaceRoot: "/srv/ws",
    fetchImpl: async (url, init) => {
      sent = { url, headers: init.headers, body: JSON.parse(init.body) }
      return ndjson([{ stream: "stdout", text: '{"00": 33, "11": 31}\n' }, { type: "done", exitCode: 0 }])
    },
  })
  assert.equal(r.ok, true)
  assert.equal(r.exitCode, 0)
  assert.equal(sent.url, `${WORKER}/v1/cli/run`)
  assert.equal(sent.headers.Authorization, "Bearer t")
  assert.deepEqual(sent.body.argv, ["sim", "bell.dna", "--shots", "64", "--noise", "ideal", "--seed", "7"])
  assert.equal(sent.body.workspaceDir, `/srv/ws/${ORG_A}/${WS}`)
})

// ── cross-tenant access ─────────────────────────────────────────────────────────────────────────
test("cross-tenant: non-UUID or traversal tenant ids are refused before any request", async () => {
  let called = false
  const fetchImpl = async () => { called = true; return ndjson([{ type: "done", exitCode: 0 }]) }
  for (const orgId of [`../${ORG_B}`, `${ORG_A}/../${ORG_B}`, "", "not-a-uuid"]) {
    const r = await dispatchWorkerCli({ orgId, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t", fetchImpl })
    assert.equal(r.errorCode, "INVALID_WORKSPACE", orgId)
  }
  assert.equal(called, false)
  // tenant A's request names only tenant A's directory
  let body
  await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t", workspaceRoot: "/srv/ws",
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return ndjson([{ type: "done", exitCode: 0 }]) } })
  assert.ok(!body.workspaceDir.includes(ORG_B))
})

test("capabilities route requires a signed-in user and reads secrets by provider name only", () => {
  const route = read("app/api/osiris/capabilities/route.ts")
  assert.match(route, /error\.status === 401\) \{\s+return NextResponse\.json\(\{ error: "Unauthorized" \}, \{ status: 401/)
  assert.match(route, /store\.providers\(orgId, \["anthropic", "openai", "mistral", "google"\]\)/)
  // Both vault backends answer provider presence from the provider column alone.
  const store = readFileSync(new URL("../lib/osiris/vault-store.ts", import.meta.url), "utf8")
  assert.match(store, /\.select\("provider"\)/)
  assert.match(store, /select provider from qal\.tenant_provider_secrets|vaultProviders/)
  assert.doesNotMatch(route, /encrypted_access_token|resolveTenantProviderToken/)
})

// ── in-process executor honesty ─────────────────────────────────────────────────────────────────
test("in-process runner labels its executor, refuses qec-decode, and never substitutes another file", () => {
  const runner = read("lib/osiris/cli-runner.ts")
  assert.match(runner, /osiris-cli did not run/)
  assert.doesNotMatch(runner, /inferred_data_flip/)          // the fixed qec-decode answer is gone
  assert.doesNotMatch(runner, /lower\.includes\("ghz"\)/)    // no fuzzy template substitution
  assert.doesNotMatch(runner, /\?\? projects\.find/)          // no "any saved project" fallback
  assert.doesNotMatch(runner, /`\$ \$\{argv\.join\(" "\)\}`/) // no shell-prompt line implying osiris ran
})

// ── input identity: saved revision → exact bytes → worker ───────────────────────────────────────
test("worker file commands without delivered input are refused before any request", async () => {
  let called = false
  const r = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, workerUrl: WORKER, workerToken: "t",
    fetchImpl: async () => { called = true } })
  assert.equal(r.errorCode, "INPUT_REQUIRED")
  assert.equal(called, false)
  // an input for a different path does not count either
  const r2 = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, workerUrl: WORKER, workerToken: "t",
    inputs: [{ ...INPUTS[0], path: "other.dna" }], fetchImpl: async () => { called = true } })
  assert.equal(r2.errorCode, "INPUT_REQUIRED")
  assert.equal(called, false)
})

test("delivered bytes and their sha256 are sent, and the result carries the input hash", async () => {
  let body
  const r = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t",
    fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return ndjson([{ type: "done", exitCode: 0 }]) } })
  assert.equal(body.inputs[0].content, BELL_SRC)
  assert.equal(body.inputs[0].sha256, sha256Utf8(BELL_SRC))
  assert.equal(r.inputSha256, sha256Utf8(BELL_SRC))
})

test("freezeProjectInput binds a run to the saved row and never substitutes", () => {
  const want = { orgId: ORG_A, workspaceId: WS, file: "bell.dna" }
  const row = { id: "p1", org_id: ORG_A, workspace_id: WS, source_code: BELL_SRC, archived: false }
  const ok = freezeProjectInput(row, want)
  assert.equal(ok.ok, true)
  assert.equal(ok.input.content, BELL_SRC)
  assert.equal(ok.input.sha256, sha256Utf8(BELL_SRC))
  // revision B gives a different identity
  assert.notEqual(freezeProjectInput({ ...row, source_code: BELL_SRC + "\n// B" }, want).input.sha256, ok.input.sha256)
  assert.equal(freezeProjectInput(null, want).errorCode, "INPUT_NOT_FOUND")
  assert.equal(freezeProjectInput({ ...row, archived: true }, want).errorCode, "INPUT_NOT_FOUND")
  assert.equal(freezeProjectInput({ ...row, org_id: ORG_B }, want).errorCode, "INPUT_WORKSPACE_MISMATCH")
  assert.equal(freezeProjectInput({ ...row, workspace_id: RUN }, want).errorCode, "INPUT_WORKSPACE_MISMATCH")
  assert.equal(freezeProjectInput({ ...row, source_code: "   " }, want).errorCode, "INPUT_EMPTY")
  assert.equal(freezeProjectInput({ ...row, source_code: "x".repeat(MAX_INPUT_BYTES + 1) }, want).errorCode, "INPUT_TOO_LARGE")
})

test("CLI route reads the saved project under RLS at submission and refuses instead of falling back", () => {
  const route = read("app/api/osiris/cli/route.ts")
  assert.match(route, /\.from\("projects"\)\s*\.select\("id, org_id, workspace_id, source_code, archived, language"\)\s*\.eq\("id", projectId\)\s*\.eq\("org_id", orgId\)/)
  assert.match(route, /if \(!frozen\.ok\) \{\s*return jsonNoStore/)
  assert.match(route, /result\.errorCode === "INPUT_REQUIRED"/)
})

test("workbench: Run on worker sends the project id, refuses unsaved edits, and the browser path is labelled", () => {
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /projectId: activeCloudProjectId/)
  assert.match(wb, /savedSource === null \|\| source !== savedSource/)
  assert.match(read("components/workbench/workbench-catalog.ts"), /osiris-cli did not run/)
  assert.doesNotMatch(wb, /\$ osiris sim/)
  assert.doesNotMatch(wb, /\$ osiris compile/)
})

// ── no-cloud mode ────────────────────────────────────────────────────────────────────────────────
test("OSIRIS_NO_CLOUD disables every provider even when keys are present", () => {
  const keys = { ANTHROPIC_API_KEY: "a", OPENAI_API_KEY: "o", MISTRAL_API_KEY: "m", AI_GATEWAY_API_KEY: "g" }
  for (const v of ["1", "true", "YES"]) {
    assert.equal(cloudModelsDisabled({ OSIRIS_NO_CLOUD: v }), true)
    assert.equal(platformCopilotProvider({ ...keys, OSIRIS_NO_CLOUD: v }), null)
    const rep = describeCapabilities({ ...keys, OSIRIS_NO_CLOUD: v }, { tenantByok: { anthropic: true, openai: true } })
    assert.equal(rep.copilot.expectedSource, "deterministic_fallback")
    assert.ok(rep.actions.some((a) => /OSIRIS_NO_CLOUD/.test(a)))
  }
  assert.equal(cloudModelsDisabled({ OSIRIS_NO_CLOUD: "0" }), false)
  assert.equal(platformCopilotProvider({ ...keys, OSIRIS_NO_CLOUD: "0" }), "anthropic")
  assert.equal(copilotSourceHeader(null, "cloud_disabled"), "deterministic_fallback; reason=cloud_disabled")
  // the resolver checks it before decrypting tenant keys or building any provider client
  const resolver = read("lib/osiris/ai-model-resolver.ts")
  const body = resolver.slice(resolver.indexOf("export async function resolveCopilotModel"))
  assert.ok(body.indexOf("cloudModelsDisabled(process.env)") < body.indexOf("resolveTenantProviderToken"))
  assert.ok(body.indexOf("cloudModelsDisabled(process.env)") < body.indexOf("createAnthropic"))
})

test("copilot sends the active circuit to the model even when no filename is given", () => {
  const route = read("app/api/osiris/copilot/route.ts")
  assert.match(route, /const contextBlock = activeFile \|\| activeSource\?\.trim\(\)/)
  assert.match(route, /system: SYSTEM_PROMPT \+ contextBlock/)
})

test("a failure after the request may have arrived is reported as unknown, never as 'nothing ran'", async () => {
  const cases = {
    reset: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }) },
    uncoded: async () => { throw new TypeError("fetch failed") },
    midStream: async () => new Response(new ReadableStream({ start(c) {
      c.enqueue(new TextEncoder().encode(JSON.stringify({ stream: "stdout", text: "[executor] ...\n" }) + "\n"))
      c.error(Object.assign(new Error("terminated"), { code: "UND_ERR_SOCKET" }))
    } }), { status: 200, headers: { "content-type": "application/x-ndjson" } }),
    noDoneFrame: async () => ndjson([{ stream: "stdout", text: "partial\n" }]),
  }
  for (const [name, fetchImpl] of Object.entries(cases)) {
    const r = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t", fetchImpl })
    assert.equal(r.ok, false, name)
    assert.doesNotMatch(r.stderr, /nothing ran|Nothing was executed/i, name)
    assert.match(r.stderr, new RegExp(`Execution status unknown: check run ${RUN} before retrying`), name)
    if (name !== "noDoneFrame") assert.equal(r.errorCode, "WORKER_STATUS_UNKNOWN", name)
  }
  const t = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t",
    fetchImpl: async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }) } })
  assert.equal(t.errorCode, "TIMEOUT")
  assert.match(t.stderr, /Execution status unknown/)
})

test("saved-project runs must name the revision the browser saved; a mismatch is refused, not run", () => {
  const route = read("app/api/osiris/cli/route.ts")
  const freeze = route.indexOf("freezeProjectInput(projectRow")
  const need = route.indexOf('"INPUT_HASH_REQUIRED"')
  const mismatch = route.indexOf('"INPUT_REVISION_MISMATCH"')
  const assign = route.indexOf("inputs = [frozen.input]")
  assert.ok(freeze > 0 && freeze < need && need < mismatch && mismatch < assign)
  assert.match(route, /expectedInputSha256 !== frozen\.input\.sha256/)
  assert.match(route, /executionStatus:/)
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /crypto\.subtle\.digest\("SHA-256", new TextEncoder\(\)\.encode\(savedSource\)\)/)
  assert.match(wb, /expectedInputSha256,/)
  assert.match(wb, /Execution status unknown: check run \$\{runId\}/)
})

// ── run-id idempotency (server side) ────────────────────────────────────────────────────────────
import { matchStoredRun, recordedInputHashes, shouldPersist, executionStatusOf } from "../lib/osiris/run-identity.ts"

test("a stored run matches only the same tenant, project, command, argv and worker-verified input hash", () => {
  const h = sha256Utf8(BELL_SRC)
  const argv = ["sim", "bell.dna", "--shots", "64", "--noise", "ideal", "--seed", "7"]
  const row = { id: RUN, org_id: ORG_A, workspace_id: WS, project_id: "p1", command: "sim", args: argv,
    stdout_excerpt: `[executor] x\n[input] bell.dna sha256=${h} (recomputed by worker)\n{"00": 30, "11": 34}\n` }
  const req = { orgId: ORG_A, workspaceId: WS, projectId: "p1", command: "sim", argv, inputSha256: h }
  assert.deepEqual(recordedInputHashes(row.stdout_excerpt), [h])
  assert.equal(matchStoredRun(row, req), "same")
  assert.equal(matchStoredRun(row, { ...req, inputSha256: sha256Utf8("other") }), "conflict")
  assert.equal(matchStoredRun(row, { ...req, argv: [...argv.slice(0, 3), "65", ...argv.slice(4)] }), "conflict")
  assert.equal(matchStoredRun(row, { ...req, orgId: ORG_B }), "conflict")
  assert.equal(matchStoredRun(row, { ...req, projectId: "p2" }), "conflict")
  // a stored row that never recorded which bytes it ran cannot stand in for a request that names an input
  assert.equal(matchStoredRun({ ...row, stdout_excerpt: "" }, req), "conflict")
  // a hash merely quoted in program output does not count: only the worker's exact header line
  assert.deepEqual(recordedInputHashes(`echo sha256=${h}`), [])
})

test("only terminal results are recorded; uncertain outcomes and run-id answers are not", () => {
  const base = { ok: false, stdout: "", stderr: "", durationMs: 1, artifactSha256: "0".repeat(64), truncated: false, timedOut: false }
  const cases = [
    [{ ...base, ok: true, exitCode: 0 }, "completed", true],
    [{ ...base, exitCode: 2 }, "completed", true],
    [{ ...base, exitCode: 0, ok: true, workerStatus: "replayed" }, "completed", true],
    [{ ...base, exitCode: 75, workerStatus: "in_progress" }, "running", false],
    [{ ...base, exitCode: 2, workerStatus: "conflict" }, "refused", false],
    [{ ...base, exitCode: 70, workerStatus: "interrupted" }, "unknown", false],
    [{ ...base, exitCode: -1, errorCode: "WORKER_ERROR" }, "not_delivered", false],
    [{ ...base, exitCode: -1, errorCode: "WORKER_STATUS_UNKNOWN" }, "unknown", false],
    [{ ...base, exitCode: -1, errorCode: "TIMEOUT" }, "unknown", false],
    [{ ...base, exitCode: -1, errorCode: "WORKER_PROTOCOL" }, "unknown", false],
    [{ ...base, exitCode: -1, errorCode: "INVALID_WORKSPACE" }, "refused", true],
  ]
  for (const [r, status, persist] of cases) {
    assert.equal(executionStatusOf(r), status, JSON.stringify(r))
    assert.equal(shouldPersist(r), persist, JSON.stringify(r))
  }
})

test("worker run-id status is read from the done frame", async () => {
  for (const [frame, want] of [[{ type: "done", exitCode: 0, replayed: true }, "replayed"], [{ type: "done", exitCode: 75, status: "in_progress" }, "in_progress"],
    [{ type: "done", exitCode: 70, status: "interrupted" }, "interrupted"], [{ type: "done", exitCode: 2, status: "conflict" }, "conflict"], [{ type: "done", exitCode: 0 }, undefined]]) {
    const r = await dispatchWorkerCli({ orgId: ORG_A, workspaceId: WS, runId: RUN, command: SIM, inputs: INPUTS, workerUrl: WORKER, workerToken: "t", fetchImpl: async () => ndjson([frame]) })
    assert.equal(r.workerStatus, want)
  }
})

test("CLI route: stored run looked up under RLS before freezing; no row for uncertain outcomes; duplicate insert re-reads", () => {
  const route = read("app/api/osiris/cli/route.ts")
  const lookup = route.indexOf('.from("cli_runs").select(STORED_RUN_COLUMNS).eq("id", runId)')
  assert.ok(lookup > 0 && lookup < route.indexOf("freezeProjectInput(projectRow"))
  assert.ok(route.indexOf("if (!shouldPersist(result))") < route.indexOf('.from("cli_runs")\n      .insert('))
  assert.match(route, /insertErr\?\.code === "23505"/)
  assert.match(route, /"RUN_ID_UNAVAILABLE"/)
  assert.doesNotMatch(route.slice(route.indexOf('"RUN_ID_UNAVAILABLE"') - 400, route.indexOf('"RUN_ID_UNAVAILABLE"')), /stdout|org_id:/)
})

test("labels found in browser acceptance: file name follows saved language, worker log tab, real Copilot model status", () => {
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.match(wb, /import \{ projectFilename \} from "@\/lib\/osiris\/language-files"/)
  assert.equal((wb.match(/syncCircuitToProject\(data\.project\)/g) ?? []).length, 2) // after PATCH and after POST saves
  assert.match(wb, /terminalLabel\.startsWith\("worker "\) \? "Run Log" : "Simulation Log"/)
  const panel = read("components/workbench/osiris-copilot-panel.tsx")
  assert.doesNotMatch(panel, /Cloud AI &amp; Tier 1 tools ready/)
  assert.match(panel, /fetch\("\/api\/osiris\/capabilities"/)
  assert.match(panel, /No language model: replies are the labelled local fallback/)
  assert.match(panel, /not yet verified/)
})

// ── file name follows the saved language (browser finding, runs 902c5f63/a715c2bb) ──────────────
import { projectFilename, extensionForLanguage } from "../lib/osiris/language-files.ts"

test("one rule maps a saved project's language to its file name, used by every project-loading path", () => {
  assert.equal(projectFilename("Quantum Circuit 1", "dnalang"), "quantum_circuit_1.dna")
  assert.equal(projectFilename("Quantum Circuit 1", "openqasm3"), "quantum_circuit_1.qasm")
  assert.equal(extensionForLanguage(undefined), "dna")
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.doesNotMatch(wb, /found\.language === "openqasm3" \? "qasm" : "dna"/)
  assert.doesNotMatch(wb, /function cloudFilename/)
  assert.equal((wb.match(/projectFilename\(/g) ?? []).length, 3) // deep link, select, after save
})

test("the server refuses an execution file name that disagrees with the saved language, both directions", () => {
  const want = (file) => ({ orgId: ORG_A, workspaceId: WS, file })
  const row = { id: "p1", org_id: ORG_A, workspace_id: WS, source_code: BELL_SRC, archived: false }
  // the browser-found case: New (OpenQASM starter) → DNA-Lang saved → stale .qasm name
  const stale = freezeProjectInput({ ...row, language: "dnalang" }, want("quantum_circuit_1.qasm"))
  assert.equal(stale.ok, false)
  assert.equal(stale.errorCode, "INPUT_FILENAME_MISMATCH")
  const good = freezeProjectInput({ ...row, language: "dnalang" }, want("quantum_circuit_1.dna"))
  assert.equal(good.ok, true)
  assert.equal(good.input.path, "quantum_circuit_1.dna")   // argv file and delivered path are the same name
  assert.equal(good.input.sha256, sha256Utf8(BELL_SRC))
  // reverse transition: saved as OpenQASM, stale .dna name
  assert.equal(freezeProjectInput({ ...row, language: "openqasm3", source_code: "OPENQASM 3.0;" }, want("c.dna")).errorCode, "INPUT_FILENAME_MISMATCH")
  assert.equal(freezeProjectInput({ ...row, language: "openqasm3", source_code: "OPENQASM 3.0;" }, want("c.qasm")).ok, true)
  assert.match(read("app/api/osiris/cli/route.ts"), /\.select\("id, org_id, workspace_id, source_code, archived, language"\)/)
})

test("run history shows run id, file, input hash, and never turns a missing exit code into exit=0", () => {
  const page = read("app/mission-control/workspace/page.tsx")
  assert.doesNotMatch(page, /exit_code \?\? 0/)
  assert.match(page, /"exit=not reported"/)
  assert.match(page, /data-run-id=\{r\.id\}/)
  assert.match(page, /recordedInputHashes\(/)
  assert.match(page, /"input sha256 not recorded"/)
})

// ── run ledger (migration v2): reserve before dispatch, outcomes through allowed transitions ──────
import { actionForExisting, ledgerEnabled, outcomeOf, requestSha256, reserveErrorResponse } from "../lib/osiris/run-ledger.ts"

test("the ledger is used only when explicitly enabled and a server secret is present", () => {
  assert.equal(ledgerEnabled({}), false)
  assert.equal(ledgerEnabled({ OSIRIS_RUN_LEDGER: "v2" }), false)
  assert.equal(ledgerEnabled({ SUPABASE_SECRET_KEY: "x" }), false)
  assert.equal(ledgerEnabled({ OSIRIS_RUN_LEDGER: "v2", SUPABASE_SECRET_KEY: "x" }), true)
})

test("request hash is canonical and covers tenant, project, command, argv and expected input", () => {
  const r = { orgId: ORG_A, workspaceId: WS, projectId: "p1", command: "sim", argv: ["sim", "a.dna"], expectedInputSha256: "e".repeat(64) }
  assert.equal(requestSha256(r), requestSha256({ ...r }))
  for (const change of [{ orgId: "other" }, { workspaceId: "w2" }, { projectId: null }, { argv: ["sim", "b.dna"] }, { expectedInputSha256: "f".repeat(64) }]) {
    assert.notEqual(requestSha256({ ...r, ...change }), requestSha256(r))
  }
})

test("an existing reservation: different request → conflict; terminal → replay; otherwise re-send", () => {
  const sha = "a".repeat(64)
  assert.deepEqual(actionForExisting({ request_sha256: "b".repeat(64), execution_status: "succeeded" }, sha), { kind: "conflict" })
  for (const s of ["succeeded", "failed", "rejected", "cancelled"]) assert.equal(actionForExisting({ request_sha256: sha, execution_status: s }, sha).kind, "replay")
  for (const s of ["queued", "not_dispatched", "unknown"]) assert.deepEqual(actionForExisting({ request_sha256: sha, execution_status: s }, sha), { kind: "dispatch", transitionFirst: true })
  for (const s of ["dispatched", "running"]) assert.deepEqual(actionForExisting({ request_sha256: sha, execution_status: s }, sha), { kind: "dispatch", transitionFirst: false })
})

test("outcomes: evidence only for success; not delivered, unknown and refusals are never labelled as results", () => {
  const ok = { ok: true, exitCode: 0, stdout: "", stderr: "", durationMs: 1, artifactSha256: "", truncated: false, timedOut: false }
  assert.deepEqual(outcomeOf(ok, false), { to: "succeeded", evidenceClass: "SIMULATED", errorCode: null })
  assert.equal(outcomeOf(ok, true).evidenceClass, "HARDWARE_SUBMITTED")
  assert.deepEqual(outcomeOf({ ...ok, ok: false, exitCode: 2 }, false), { to: "failed", evidenceClass: "NONE", errorCode: "EXIT_2" })
  assert.equal(outcomeOf({ ...ok, ok: false, exitCode: -1, errorCode: "WORKER_ERROR" }, false).to, "not_dispatched")
  assert.equal(outcomeOf({ ...ok, ok: false, exitCode: -1, errorCode: "WORKER_STATUS_UNKNOWN" }, false).to, "unknown")
  assert.equal(outcomeOf({ ...ok, ok: false, exitCode: -1, errorCode: "TIMEOUT" }, false).to, "unknown")
  assert.equal(outcomeOf({ ...ok, workerStatus: "in_progress", ok: false, exitCode: 75 }, false).to, "running")
  assert.equal(outcomeOf({ ...ok, workerStatus: "replayed" }, false).to, "succeeded")
  assert.deepEqual(outcomeOf({ ...ok, workerStatus: "interrupted", ok: false, exitCode: 70 }, false), { to: "failed", evidenceClass: "NONE", errorCode: "RUN_INTERRUPTED" })
  for (const r of [{ ...ok, ok: false, exitCode: -1, errorCode: "WORKER_ERROR" }, { ...ok, ok: false, exitCode: 3 }]) assert.equal(outcomeOf(r, false).evidenceClass, "NONE")
})

test("database refusals map to the same responses as before, and none claims something ran", () => {
  assert.equal(reserveErrorResponse('INPUT_REVISION_MISMATCH').status, 409)
  assert.equal(reserveErrorResponse('ACTOR_NOT_MEMBER').status, 403)
  assert.equal(reserveErrorResponse('INPUT_NOT_FOUND').status, 404)
  assert.equal(reserveErrorResponse('something else').errorCode, "RESERVATION_FAILED")
  for (const m of ["INPUT_REVISION_MISMATCH", "ACTOR_NOT_MEMBER", "INPUT_NOT_FOUND", "INPUT_HASH_REQUIRED", "x"]) assert.match(reserveErrorResponse(m).error, /nothing was (run|dispatched)/i)
})

test("route in ledger mode: lookup by (org, key), reserve and mark dispatched before the worker call, no direct insert", () => {
  const route = read("app/api/osiris/cli/route.ts")
  assert.match(route, /\.eq\("org_id", orgId\)\.eq\("idempotency_key", submissionKey\)/)
  const reserveAt = route.indexOf('ledger.rpc("reserve_cli_run"')
  const dispatchedAt = route.indexOf('await transition("dispatched")')
  const workerAt = route.indexOf("await executeOsirisCli(")
  assert.ok(reserveAt > 0 && dispatchedAt > reserveAt && workerAt > dispatchedAt, "reserve → dispatched → worker")
  assert.match(route, /from\("cli_run_inputs"\)\.select\("path, sha256, content"\)\.eq\("run_id", ledgerRunId\)/)
  assert.match(route, /if \(ledger\) return await finishWithLedger\(\)/)
  // the direct insert is reached only when the ledger is off
  assert.ok(route.indexOf("if (ledger) return await finishWithLedger()") < route.indexOf('.from("cli_runs")\n      .insert('))
})

// ── production finding 2026-11-22 (run e962de55): no worker → the saved project was looked up by name and not found ──
test("without a worker, the in-process engine runs the frozen saved revision, never a name lookup", () => {
  const runner = read("lib/osiris/cli-runner.ts")
  assert.match(runner, /return runInProcessTier1\(\{[\s\S]*?inputs: opts\.inputs,[\s\S]*?\}\)/)
  assert.match(runner, /const delivered = opts\.inputs\.find\(\(i\) => i\.path === cmd\.file\)/)
  assert.match(runner, /recomputed !== delivered\.sha256/)
  assert.match(runner, /\(recomputed by in-process engine\)/)
  // the name lookup is only the no-input path
  assert.ok(runner.indexOf("const delivered = opts.inputs.find") < runner.indexOf("source = await resolveWorkspaceFileSource("))
})

test("history and replay read the input hash recorded by either engine", () => {
  const h = "c".repeat(64)
  assert.deepEqual(recordedInputHashes(`[executor] x\n[input] a.dna sha256=${h} (recomputed by in-process engine)\n`), [h])
  assert.deepEqual(recordedInputHashes(`[input] a.dna sha256=${h} (recomputed by worker)\n`), [h])
  assert.deepEqual(recordedInputHashes(`[input] a.dna sha256=${h} (claimed by client)\n`), [])
})

// ── production finding 2026-11-22: signed in on the server, "sign in" in the browser ─────────────
test("the Supabase session cookie is readable by the browser client (server sign-in, OAuth and refresh alike)", () => {
  const cfg = read("lib/osiris-hosted-workspace/config.ts")
  assert.match(cfg, /httpOnly: false,/)
  assert.doesNotMatch(cfg, /httpOnly: true/)
  assert.match(cfg, /sameSite: "lax"/)
  assert.match(cfg, /secure: process\.env\.NODE_ENV === "production"/)
  // the server session, the proxy refresh and the OAuth callback all use these options
  assert.match(read("lib/osiris-hosted-workspace/session.ts"), /cookieOptions: config\.cookieOptions/)
  assert.match(read("lib/osiris-hosted-workspace/proxy.ts"), /cookieOptions: config\.cookieOptions/)
  assert.match(read("app/auth/callback/route.ts"), /workspaceClient\(\{ writable: true \}\)/)
})

// ── Mistral + Local Ollama (Gemma / Qwen) + osiris-cli integration contracts ────────────────────
import {
  classifyModelFamily,
  ollamaModelSupportsTools,
  probeOsirisIdeApi,
} from "../lib/osiris/capabilities.ts"

test("Mistral, Gemma, and Qwen models resolve cleanly and Copilot panel exposes model selector and osiris-cli badge", async () => {
  const resolver = read("lib/osiris/ai-model-resolver.ts")
  assert.match(resolver, /^import "server-only"/m)

  assert.equal(ollamaModelSupportsTools("gemma4:e4b"), true)
  assert.equal(ollamaModelSupportsTools("qwen3.5:4b"), true)
  assert.equal(ollamaModelSupportsTools("qwen3.5:9b"), true)
  assert.equal(ollamaModelSupportsTools("qwen2.5-coder:7b"), false)
  assert.equal(ollamaModelSupportsTools("qwen3:8b"), true)
  assert.equal(ollamaModelSupportsTools("gemma3:4b"), false)

  assert.equal(classifyModelFamily("codestral-latest", "mistral"), "mistral")
  assert.equal(classifyModelFamily("gemma4:e4b", "ollama"), "gemma")
  assert.equal(classifyModelFamily("qwen3.5:9b", "ollama"), "qwen")

  const ideProbeValid = await probeOsirisIdeApi(
    { OSIRIS_API_BASE_URL: "http://127.0.0.1:8765", OSIRIS_API_SESSION_TOKEN: "valid-tok" },
    async (url, init) => {
      assert.ok(String(url).endsWith("/api/v1/meta"))
      const tok = init?.headers?.["X-OSIRIS-Token"]
      if (tok === "valid-tok") {
        return new Response(JSON.stringify({ api_version: "1.7.0", service: "osiris-ide-api" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ error: { kind: "TOKEN_REQUIRED" }, api_version: "1.7.0" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })
    },
  )
  assert.equal(ideProbeValid.reachable, true)
  assert.equal(ideProbeValid.version, "1.7.0")
  assert.equal(ideProbeValid.authenticated, true)

  const ideProbeInvalid = await probeOsirisIdeApi(
    { OSIRIS_API_BASE_URL: "http://127.0.0.1:8765", OSIRIS_API_SESSION_TOKEN: "wrong-tok" },
    async () =>
      new Response(JSON.stringify({ error: { kind: "TOKEN_REQUIRED" }, api_version: "1.7.0" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  )
  assert.equal(ideProbeInvalid.reachable, true)
  assert.equal(ideProbeInvalid.authenticated, false)

  const ideProbeMissing = await probeOsirisIdeApi(
    { OSIRIS_API_BASE_URL: "http://127.0.0.1:8765" },
    async () =>
      new Response(JSON.stringify({ error: { kind: "TOKEN_REQUIRED" }, api_version: "1.7.0" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  )
  assert.equal(ideProbeMissing.reachable, true)
  assert.equal(ideProbeMissing.authenticated, false)

  const panel = read("components/workbench/osiris-copilot-panel.tsx")
  assert.match(panel, /data-testid="copilot-model-selector"/)
  assert.match(panel, /data-testid="osiris-cli-connection-badge"/)
  assert.match(panel, /gemma4:e4b/)
  assert.match(panel, /qwen3\.5:4b/)
  assert.match(panel, /codestral-latest/)
  assert.doesNotMatch(panel, /extractTextFallbackPatch/)

  const route = read("app/api/osiris/copilot/route.ts")
  assert.match(route, /prepareStep/)
  assert.match(route, /toolChoice: "required"/)
  assert.match(route, /runInProcessTier1/)
  assert.match(route, /analyzeAndOptimizeCircuit/)
})

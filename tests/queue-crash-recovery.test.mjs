/**
 * Milestone 3 — Gate C: crash-safe queue recovery through the REAL pathway.
 *
 * Everything below runs real processes, not mocks of the system under test:
 *  - the REAL queue consumer (`scripts/osiris-queue-worker.mjs`) as a subprocess,
 *  - the REAL Python sandbox worker (`worker/osiris_cli_worker.py`) with dnalang-core,
 *  - a minimal fake of the Supabase REST surface (claim RPC / PATCH / cli_runs) whose
 *    behaviors mirror the production DB contract so the consumer can be exercised offline.
 * Forced termination uses real SIGKILL at deterministic points (the sandbox worker's jobs
 * directory reveals execution start).
 *
 * Skips (never fails) when no Python interpreter with dnalang-core is available.
 */
import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { createServer } from "node:http"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const here = (p) => join(repoRoot, p)

const { classifyFrames, NODE_BETA_ENGINE } = await import("../scripts/osiris-queue-worker.mjs")
const { sha256Utf8 } = await import("../lib/osiris/run-inputs.ts")

const read = (p) => readFileSync(here(p), "utf8")
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Resolved once at module load so every skip predicate sees the same answer.
const PY = (() => {
  const candidates = [process.env.OSIRIS_TEST_PYTHON, "python3", "/home/osiris/osiris-assessment/venvs/osiris-cli/bin/python"].filter(Boolean)
  for (const py of candidates) {
    const r = spawnSync(py, ["-c", "import dnalang, sys; print(dnalang.__file__)"], { timeout: 30_000 })
    if (r.status === 0) return py
  }
  return null
})()

const BELL_SOURCE_A = `organism BellPair {
  gene entangle() on a, b {
    helix a;
    bond a, b;
    cleave a -> ca;
    cleave b -> cb;
  }
  genome {
    entangle() @ [0, 1];
  }
}`
const BELL_SOURCE_B = BELL_SOURCE_A.replace("    cleave b -> cb;\n", "")

function frozenArgs(file, source, shots) {
  const argv = ["sim", file, "--shots", String(shots), "--noise", "ideal", "--seed", "20261122"]
  return { argv, input: { path: file, sha256: sha256Utf8(source), content: source } }
}


// ── fake Supabase REST surface ──────────────────────────────────────────────────────────────
/**
 * Mirrors exactly what scripts/osiris-queue-worker.mjs is allowed to do against Supabase:
 * claim_next_cli_job (atomic in real Postgres via FOR UPDATE SKIP LOCKED), PATCH
 * cli_job_queue, POST cli_runs (unique ids), and the reconciliation SELECT of running jobs.
 */
function fakeSupabase() {
  const jobs = []
  const runs = []
  const server = createServer((req, res) => {
    const body = []
    req.on("data", (c) => body.push(c))
    req.on("end", () => {
      const raw = Buffer.concat(body).toString("utf8")
      const url = new URL(req.url, "http://x")
      const json = (code, obj) => {
        res.writeHead(code, { "Content-Type": "application/json" })
        res.end(JSON.stringify(obj))
      }
      if (req.method === "POST" && url.pathname === "/rest/v1/rpc/claim_next_cli_job") {
        const job = jobs.find((j) => j.status === "queued")
        if (!job) return json(200, [])
        job.status = "running"
        job.worker_id = JSON.parse(raw || "{}").p_worker_id ?? "unknown"
        job.attempt_count += 1
        job.started_at = new Date().toISOString()
        return json(200, [job])
      }
      if (req.method === "PATCH" && url.pathname === "/rest/v1/cli_job_queue") {
        const id = /id=eq\.([0-9a-f-]+)/.exec(url.search)?.[1]
        const job = jobs.find((j) => j.id === id)
        if (!job) return json(404, { error: "not found" })
        Object.assign(job, JSON.parse(raw || "{}"))
        return json(204, {})
      }
      if (req.method === "GET" && url.pathname === "/rest/v1/cli_job_queue") {
        let out = [...jobs]
        const status = /status=eq\.([a-z_]+)/.exec(url.search)?.[1]
        const startedLt = /started_at=lt\.([^&]+)/.exec(url.search)?.[1]
        if (status) out = out.filter((j) => j.status === status)
        if (startedLt) out = out.filter((j) => j.started_at && j.started_at < decodeURIComponent(startedLt))
        return json(200, out)
      }
      if (req.method === "POST" && url.pathname === "/rest/v1/cli_runs") {
        const row = JSON.parse(raw || "{}")
        if (runs.some((r) => r.id === row.id)) {
          return json(409, { error: "duplicate execution receipt for the same operation id" })
        }
        runs.push(row)
        return json(201, {})
      }
      json(404, { error: `fake supabase has no route for ${req.method} ${url.pathname}` })
    })
  })
  return { server, jobs, runs,
    async listen() {
      await new Promise((r) => this.server.listen(0, "127.0.0.1", r))
      return `http://127.0.0.1:${this.server.address().port}`
    },
    close() { this.server.close() },
  }
}

// ── real sandbox worker helpers ─────────────────────────────────────────────────────────────
function startSandbox(py, root) {
  const proc = spawn(py, [here("worker/osiris_cli_worker.py")], {
    env: {
      ...process.env,
      OSIRIS_WORKSPACE_ROOT: root,
      OSIRIS_WORKER_PORT: "0",
      OSIRIS_WORKER_BIND: "127.0.0.1",
      OSIRIS_CLI_WORKER_TOKEN: "gate-c-test-token",
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const baseP = new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("sandbox worker did not announce its port")), 30_000)
    let acc = ""
    proc.stderr.on("data", (d) => {
      acc += d.toString()
      const m = acc.match(/listening on \('127\.0\.0\.1', (\d+)\)/)
      if (m) {
        clearTimeout(t)
        res(`http://127.0.0.1:${m[1]}`)
      }
    })
  })
  return { proc, base: baseP }
}

function startConsumer({ supabaseUrl, sandboxUrl, mode }) {
  const args = [here("scripts/osiris-queue-worker.mjs"), ...(mode ? [mode] : [])]
  const proc = spawn(process.execPath, args, {
    env: {
      ...process.env,
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SECRET_KEY: "gate-c-service-key",
      OSIRIS_CLI_WORKER_URL: sandboxUrl,
      OSIRIS_CLI_WORKER_TOKEN: "gate-c-test-token",
      OSIRIS_LEASE_SECONDS: "5",
      OSIRIS_HEARTBEAT_MS: "1000",
      OSIRIS_QUEUE_POLL_MS: "1000",
      OSIRIS_QUEUE_WORKER_ID: `consumer-${crypto.randomUUID().slice(0, 8)}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let transcript = ""
  proc.stdout.on("data", (d) => (transcript += d.toString()))
  proc.stderr.on("data", (d) => (transcript += d.toString()))
  return { proc, transcript: () => transcript }
}

function makeJob(sb, overrides = {}) {
  const job = {
    id: crypto.randomUUID(),
    org_id: crypto.randomUUID(),
    workspace_id: crypto.randomUUID(),
    project_id: crypto.randomUUID(),
    command: "sim",
    args: frozenArgs("bell.dna", BELL_SOURCE_A, 100_000),
    governance_tier: 1,
    status: "queued",
    max_attempts: 3,
    attempt_count: 0,
    requested_by: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    ...overrides,
  }
  sb.jobs.push(job)
  return job
}

/** Wait until the sandbox worker has materialized inputs for runId (execution has begun). */
async function waitInputsDir(root, org, ws, runId, timeoutMs = 60_000) {
  const jobsDir = join(root, org, ws, "jobs", runId, "inputs")
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (existsSync(jobsDir)) return jobsDir
    await sleep(20)
  }
  throw new Error(`inputs for run ${runId} never materialized under ${jobsDir}`)
}
async function waitResultFile(root, org, ws, runId, timeoutMs = 60_000) {
  const f = join(root, org, ws, "jobs", runId, "result.ndjson")
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (existsSync(f)) return f
    await sleep(50)
  }
  throw new Error(`result.ndjson for run ${runId} never appeared`)
}
const executorHits = (text) => (text.match(/\[executor\]/g) ?? []).length

// ── CRITICAL TEST: kill the consumer after execution begins; restart reconciles by replay ──
test("consumer killed mid-execution: restart reconciles the original run once, no second execution", { timeout: 240_000}, async () => {
  if (!PY) return "skip: no Python with dnalang-core available (set OSIRIS_TEST_PYTHON)"
  const root = mkdtempSync(join(tmpdir(), "osiris-gatec-"))
  const sb = fakeSupabase()
  const sbUrl = await sb.listen()
  const sandbox = startSandbox(PY, root)
  const sandboxUrl = await sandbox.base
  let consumer
  try {
    const job = makeJob(sb)
    consumer = startConsumer({ supabaseUrl: sbUrl, sandboxUrl })

    // 1-3. Enqueue (frozen source) → claim → real dispatch. We detect execution start on disk.
    const inputsDir = await waitInputsDir(root, job.org_id, job.workspace_id, job.id)
    assert.ok(existsSync(inputsDir))

    // 4. Terminate the consumer with a real SIGKILL after execution has begun.
    consumer.proc.kill("SIGKILL")
    const killedTranscript = consumer.transcript()
    assert.match(killedTranscript, new RegExp(`claimed job=${job.id}`))
    assert.equal(sb.jobs.find((j) => j.id === job.id).status, "running")

    const preResult = existsSync(join(root, job.org_id, job.workspace_id, "jobs", job.id, "result.ndjson"))

    // 6. Restart (new consumer process — different worker id) and reconcile after the lease lapses.
    await sleep(5_400) // OSIRIS_LEASE_SECONDS=5 in this test
    const rec1 = startConsumer({ supabaseUrl: sbUrl, sandboxUrl, mode: "--reconcile-once" })
    const rec1Done = await new Promise((r) => rec1.proc.on("exit", r))
    assert.equal(rec1Done, 0)

    // 7. If the sandbox was still executing during pass 1, it reported in_progress and the
    //    job must still be running with NO second execution; finish this via replay.
    const midTranscript = rec1.transcript()
    if (!preResult && !/reconciled from the recorded result/.test(midTranscript)) {
      assert.match(midTranscript, /still owned by a live attempt|reconciled from the recorded result|completed during reconciliation/)
      if (/still owned by a live attempt/.test(midTranscript)) {
        assert.equal(sb.jobs.find((j) => j.id === job.id).status, "running")
        await waitResultFile(root, job.org_id, job.workspace_id, job.id)
        const rec2 = startConsumer({ supabaseUrl: sbUrl, sandboxUrl, mode: "--reconcile-once" })
        await new Promise((r) => rec2.proc.on("exit", r))
        assert.match(rec2.transcript(), /reconciled from the recorded result; the run was NOT executed again/)
      }
    }

    // 8-9. Terminal state: completed via the recorded result, with receipt and preserved digest.
    const final = sb.jobs.find((j) => j.id === job.id)
    assert.equal(final.status, "completed")
    assert.equal(final.exit_code, 0)
    const receipt = sb.runs.find((r) => r.id === job.id)
    assert.ok(receipt, "one cli_runs receipt must exist")
    assert.equal(receipt.args.engine, "OSIRIS_NODE_BETA")
    assert.equal(receipt.args.input_sha256, sha256Utf8(BELL_SOURCE_A)) // original source digest preserved
    assert.equal(receipt.exit_code, 0)

    // Duplicate execution count: the run executed exactly once.
    const allTranscripts = killedTranscript + rec1.transcript()
    const resultText = readFileSync(join(root, job.org_id, job.workspace_id, "jobs", job.id, "result.ndjson"), "utf8")
    const combined = allTranscripts + resultText + JSON.stringify(receipt.stdout_excerpt)
    // result.ndjson contains the single original [executor] frame; consumers never re-emit it.
    assert.equal(executorHits(resultText), 1, "the original execution's executor frame appears exactly once")
    assert.ok(final.artifact_sha256 && /^[0-9a-f]{64}$/.test(final.artifact_sha256))
    assert.equal(combined.includes("UNKNOWN_OUTCOME"), false)
  } finally {
    consumer?.proc.kill("SIGKILL")
    sandbox.proc.kill("SIGKILL")
    sb.close()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

// ── UNKNOWN outcome: consumer AND sandbox killed mid-execution ──────────────────────────────
test("consumer and sandbox killed mid-execution: outcome becomes UNKNOWN, never silently retried", { timeout: 240_000}, async () => {
  if (!PY) return "skip: no Python with dnalang-core available (set OSIRIS_TEST_PYTHON)"
  const root = mkdtempSync(join(tmpdir(), "osiris-gatec-unknown-"))
  const sb = fakeSupabase()
  const sbUrl = await sb.listen()
  const sandbox = startSandbox(PY, root)
  const sandboxUrl = await sandbox.base
  let consumer
  try {
    const job = makeJob(sb)
    consumer = startConsumer({ supabaseUrl: sbUrl, sandboxUrl })
    await waitInputsDir(root, job.org_id, job.workspace_id, job.id)

    // Kill both the consumer and the sandbox worker mid-flight: nothing recorded, boot next
    // restart differs → the sandbox worker itself declares the outcome unknown (exit 70).
    consumer.proc.kill("SIGKILL")
    sandbox.proc.kill("SIGKILL")
    assert.equal(existsSync(join(root, job.org_id, job.workspace_id, "jobs", job.id, "result.ndjson")), false)

    await sleep(5_400)
    const sandbox2 = startSandbox(PY, root) // same root, NEW boot id
    const sandboxUrl2 = await sandbox2.base
    try {
      const rec = startConsumer({ supabaseUrl: sbUrl, sandboxUrl: sandboxUrl2, mode: "--reconcile-once" })
      await new Promise((r) => rec.proc.on("exit", r))
      assert.doesNotMatch(rec.transcript(), /reconciled from the recorded result/)

      const final = sb.jobs.find((j) => j.id === job.id)
      assert.equal(final.status, "dead_letter")
      assert.match(final.error_message, /UNKNOWN_OUTCOME/)
      assert.equal(final.exit_code, 70)
      assert.equal(sb.runs.length, 0, "an unreconcilable run must never produce a success receipt")

      // Idempotence of the unknown verdict: another reconcile pass does not resurrect or rerun it.
      const rec2 = startConsumer({ supabaseUrl: sbUrl, sandboxUrl: sandboxUrl2, mode: "--reconcile-once" })
      await new Promise((r) => rec2.proc.on("exit", r))
      assert.equal(sb.jobs.find((j) => j.id === job.id).status, "dead_letter")
      assert.equal(sb.runs.length, 0)
    } finally {
      sandbox2.proc.kill("SIGKILL")
    }
  } finally {
    consumer?.proc.kill("SIGKILL")
    sandbox.proc.kill("SIGKILL")
    sb.close()
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

// ── idempotency: reused run id with a different payload is rejected; sandbox double-delivery ─
test("same idempotency key, changed payload: conflict; concurrent duplicate delivery: one execution", { timeout: 240_000}, async () => {
  if (!PY) return "skip: no Python with dnalang-core available (set OSIRIS_TEST_PYTHON)"
  const root = mkdtempSync(join(tmpdir(), "osiris-gatec-idem-"))
  const sandbox = startSandbox(PY, root)
  const base = await sandbox.base
  const post = (body) =>
    fetch(`${base}/v1/cli/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer gate-c-test-token" },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, frames: (await r.text()).split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return {} } }) }))
  const done = (frames) => frames.find((f) => f.type === "done")
  try {
    const runId = crypto.randomUUID()
    const org = crypto.randomUUID()
    const ws = crypto.randomUUID()
    const argsA = frozenArgs("bell.dna", BELL_SOURCE_A, 256)
    const argsB = frozenArgs("bell.dna", BELL_SOURCE_B, 256)

    // Revision A executes under id X.
    const a = await post({ orgId: org, workspaceId: ws, runId, argv: argsA.argv, inputs: [argsA.input] })
    assert.equal(a.frames.at(-1)?.exitCode, 0)

    // The SAME id with revision B (different digest) must be rejected, not overwrite.
    const b = await post({ orgId: org, workspaceId: ws, runId, argv: argsB.argv, inputs: [argsB.input] })
    assert.equal(done(b.frames).exitCode, 2)
    assert.equal(done(b.frames).status, "conflict")

    // Revision A still replays its original recorded result under the same id.
    const a2 = await post({ orgId: org, workspaceId: ws, runId, argv: argsA.argv, inputs: [argsA.input] })
    assert.equal(done(a2.frames).replayed, true)

    // Concurrent duplicate delivery: one executes, the other is fenced (in_progress / replayed).
    const runId2 = crypto.randomUUID()
    const [p1, p2] = await Promise.all([
      post({ orgId: org, workspaceId: ws, runId: runId2, argv: argsA.argv, inputs: [argsA.input] }),
      post({ orgId: org, workspaceId: ws, runId: runId2, argv: argsA.argv, inputs: [argsA.input] }),
    ])
    const executions = [p1, p2].filter((p) => {
      const d = done(p.frames)
      return d && d.replayed !== true && d.status !== "in_progress"
    })
    assert.equal(executions.length, 1, `exactly one of two concurrent identical deliveries may execute (got ${executions.length})`)
    assert.ok([p1, p2].some((p) => ["in_progress", "replayed"].includes(done(p.frames).status)))
    const executorFrames = [p1, p2].map((p) => p.frames.filter((f) => f.stream === "stdout").map((f) => f.text).join("")).join("")
    assert.equal(executorHits(executorFrames), 1)
  } finally {
    sandbox.proc.kill("SIGKILL")
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

// ── undeliverable dispatch: WORKER_UNAVAILABLE semantics, bounded, never a success receipt ──
test("sandbox unreachable: nothing executed, job stays queued or dead-letters; never a success receipt", { timeout: 120_000 }, async () => {
  const sb = fakeSupabase()
  const sbUrl = await sb.listen()
  try {
    // Bounded requeue when attempts remain: nothing ran, so requeuing is safe.
    const job1 = makeJob(sb)
    const c1 = startConsumer({ supabaseUrl: sbUrl, sandboxUrl: "http://127.0.0.1:1", mode: "--once" })
    await new Promise((r) => c1.proc.on("exit", r))
    const after1 = sb.jobs.find((j) => j.id === job1.id)
    assert.equal(after1.status, "queued")
    assert.match(after1.error_message, /WORKER_UNAVAILABLE: nothing was executed/)
    assert.equal(sb.runs.length, 0)
    // Take job1 out of the claimable pool so part 2 claims its own fresh job.
    after1.status = "dead_letter"

    // Exhausted attempts: terminal dead_letter with no success receipt.
    const job2 = makeJob(sb, { max_attempts: 1 })
    const c2 = startConsumer({ supabaseUrl: sbUrl, sandboxUrl: "http://127.0.0.1:1", mode: "--once" })
    await new Promise((r) => c2.proc.on("exit", r))
    const after2 = sb.jobs.find((j) => j.id === job2.id)
    assert.equal(after2.status, "dead_letter")
    assert.equal(after2.exit_code, undefined)
    assert.equal(sb.runs.length, 0, "a failed or unavailable worker never produces a success receipt")
  } finally {
    sb.close()
  }
})

// ── classification unit coverage + static security/evidence-integrity contract ──────────────
test("frame classification: replayed, in_progress, interrupted, conflict, refused, no_done", () => {
  assert.equal(classifyFrames([{ type: "done", exitCode: 0, replayed: true }]).kind, "replayed")
  assert.equal(classifyFrames([{ type: "done", exitCode: 75, status: "in_progress" }]).kind, "in_progress")
  assert.equal(classifyFrames([{ type: "done", exitCode: 70, status: "interrupted" }]).kind, "interrupted")
  assert.equal(classifyFrames([{ type: "done", exitCode: 2, status: "conflict" }]).kind, "conflict")
  assert.equal(classifyFrames([{ type: "done", exitCode: 0 }]).kind, "completed")
  assert.equal(classifyFrames([{ type: "done", exitCode: 2 }]).kind, "refused")
  assert.equal(classifyFrames([{ stream: "stdout", text: "x" }]).kind, "no_done")
})

test("tenant isolation, service-only claiming, bounds, and engine/evidence separation hold statically", () => {
  const sql = read("supabase/migrations/20261121000005_osiris_sprint5_council_webhooks_queue_plugins.sql")
  // Two concurrent consumers cannot claim the same job: row-locked, skip-locked claim.
  assert.match(sql, /for update skip locked/i)
  // Worker identity is attested by the trusted execution service: the claim RPC is callable
  // only with service credentials, never with a user session.
  assert.match(sql, /revoke all on function public\.claim_next_cli_job\(text, integer\) from public, anon, authenticated/)
  assert.match(sql, /grant execute on function public\.claim_next_cli_job\(text, integer\) to service_role/)
  // Frozen queue rows are tenant-scoped to org members.
  assert.match(sql, /create policy cli_job_queue_select on public\.cli_job_queue\s+for select to authenticated\s+using \(\(select public\.is_org_member\(org_id\)\)\)/)
  // Enqueue is bound to the authenticated requester.
  assert.match(sql, /\(select auth\.uid\(\)\) = requested_by/)

  const route = read("app/api/osiris/cli/queue/route.ts")
  assert.match(route, /INPUT_HASH_REQUIRED/) // file commands refused without a saved revision
  const runInputs = read("lib/osiris/run-inputs.ts")
  assert.match(runInputs, /MAX_INPUT_BYTES = 64 \* 1024/) // frozen-source size bound: 64 KiB
  assert.match(runInputs, /INPUT_TOO_LARGE/)

  const worker = read("scripts/osiris-queue-worker.mjs")
  // Engine identity and evidence classification are semantically separate fields.
  assert.match(worker, /engine: NODE_BETA_ENGINE/)
  assert.match(worker, /evidence_class: "SIMULATED"/)
  assert.equal(NODE_BETA_ENGINE, "OSIRIS_NODE_BETA")
  // Retention bounds: excerpt caps on job and evidence rows.
  assert.match(worker, /stdout\.slice\(0, 8192\)/)
  assert.match(worker, /stderr\.slice\(0, 4096\)/)
  // Unknown outcomes are explicit and terminal, never retried silently.
  assert.match(worker, /UNKNOWN_OUTCOME/)
  assert.match(worker, /RECONCILE_MAX/)
})

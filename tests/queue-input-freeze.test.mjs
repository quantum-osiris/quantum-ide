/**
 * Milestone 3 P1/P2 acceptance — queued execution of the exact saved revision.
 *
 * Layers:
 *  1. Unit: frozen job-args building / extraction (fail-closed on malformed shapes).
 *  2. Unit: content-stripped, engine-labeled ledger args.
 *  3. Immutability: a frozen input cannot be altered by later project edits.
 *  4. Static contract: the enqueue route freezes under RLS; the queue worker delivers inputs,
 *     refuses file commands without a frozen snapshot, and labels the engine in `cli_runs`.
 *  5. Live end-to-end against the REAL Python sandbox worker (`worker/osiris_cli_worker.py`)
 *     with the real dnalang-core runtime, including the queue worker's exact claim shape:
 *     fresh run executes, digest mismatch is refused, and an identical retry replays.
 *
 * Skips (never fails) layer 5 when no Python interpreter with dnalang-core is available.
 */
import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const here = (p) => join(repoRoot, p)

const { NODE_BETA_ENGINE, buildQueueJobArgs, extractQueueJobArgs, engineLabeledLedgerArgs } = await import(
  "../lib/osiris/queue-inputs.ts"
)
const { freezeProjectInput, sha256Utf8 } = await import("../lib/osiris/run-inputs.ts")

const read = (p) => readFileSync(here(p), "utf8")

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

// Revision B: one less measurement register, same organism — a genuinely different saved revision.
const BELL_SOURCE_B = BELL_SOURCE_A.replace("    cleave b -> cb;\n", "")

// ── 1. frozen job-args building / extraction ────────────────────────────────────────────────
test("frozen job args: round-trip argv + input; malformed shapes fail closed", () => {
  const argv = ["sim", "bell.dna", "--shots", "1024", "--noise", "ideal"]
  const input = { path: "bell.dna", sha256: "a".repeat(64), content: "source" }
  const jobArgs = buildQueueJobArgs(argv, input)
  const back = extractQueueJobArgs(jobArgs)
  assert.equal(back.ok, true)
  assert.deepEqual(back.argv, argv)
  assert.deepEqual(back.input, input)

  const legacy = extractQueueJobArgs(["test"])
  assert.deepEqual(legacy, { ok: true, argv: ["test"], input: null })

  for (const bad of [
    { argv: "sim bell" },                             // argv not an array
    { argv: [], input: null },                        // empty argv
    { argv: ["sim"], input: { sha256: "zz".repeat(32), content: "x", path: "a" } }, // bad digest
    { argv: ["sim"], input: { sha256: "a".repeat(64), content: "x", path: "/etc/passwd" } }, // absolute path
    { argv: ["sim"], input: { sha256: "a".repeat(64), content: "x", path: "../escape" } },  // traversal
    { argv: ["sim"], input: { sha256: "a".repeat(64), path: "a" } },                        // missing content
    "sim bell.dna",                                   // wrong top-level type
  ]) {
    const r = extractQueueJobArgs(bad)
    assert.equal(r.ok, false, `expected rejection for ${JSON.stringify(bad)}`)
  }
})

// ── 2. engine-labeled, content-stripped ledger args ────────────────────────────────────────
test("cli_runs ledger args strip source bytes and name the executing engine", () => {
  const input = { path: "bell.dna", sha256: "b".repeat(64), content: "SECRET-BYTES" }
  const ledger = engineLabeledLedgerArgs(["sim", "bell.dna"], input)
  assert.equal(ledger.engine, "OSIRIS_NODE_BETA")
  assert.equal(NODE_BETA_ENGINE, "OSIRIS_NODE_BETA")
  assert.equal(ledger.input_sha256, "b".repeat(64))
  assert.equal(ledger.input_path, "bell.dna")
  assert.equal(JSON.stringify(ledger).includes("SECRET-BYTES"), false)
})

// ── 3. immutability of the frozen snapshot ─────────────────────────────────────────────────
test("freezeProjectInput freezes the source bytes: later edits cannot change a submitted run", () => {
  const row = {
    id: "p1",
    org_id: "org-a",
    workspace_id: "ws-a",
    source_code: BELL_SOURCE_A,
    archived: false,
    language: "dnalang",
  }
  const frozen = freezeProjectInput(row, { orgId: "org-a", workspaceId: "ws-a", file: "bell.dna" })
  assert.equal(frozen.ok, true)
  assert.equal(frozen.input.content, BELL_SOURCE_A)
  assert.equal(frozen.input.sha256, sha256Utf8(BELL_SOURCE_A))
  assert.equal(frozen.input.sha256, crypto.createHash("sha256").update(BELL_SOURCE_A, "utf8").digest("hex"))

  // A later save (even in the same object) must not leak into the already-frozen snapshot.
  row.source_code = BELL_SOURCE_B
  assert.equal(frozen.input.content, BELL_SOURCE_A)
  assert.notEqual(frozen.input.sha256, sha256Utf8(BELL_SOURCE_B))
})

// ── 4. static wiring contract ──────────────────────────────────────────────────────────────
test("enqueue route freezes saved revisions server-side; queue worker delivers inputs and labels the engine", () => {
  const route = read("app/api/osiris/cli/queue/route.ts")
  assert.match(route, /import \{ freezeProjectInput \} from "@\/lib\/osiris\/run-inputs"/)
  assert.match(route, /FILE_INPUT_COMMANDS\.has\(command\.cmd\)/)
  assert.match(route, /buildQueueJobArgs\(argv, frozen\.input\)/)
  assert.match(route, /INPUT_HASH_REQUIRED/) // refuse file commands without a saved project

  const worker = read("scripts/osiris-queue-worker.mjs")
  assert.match(worker, /inputs:\s*parsed\.input \? \[parsed\.input\] : \[\]/) // exact bytes to the sandbox worker
  assert.match(worker, /file command '\$\{job\.command\}' was enqueued without a frozen input snapshot/) // fail closed
  assert.match(worker, /engine: NODE_BETA_ENGINE/) // engine identity on the evidence row
  assert.match(worker, /OSIRIS_NODE_BETA/)
  assert.match(worker, /inputSha256/) // digest folded into artifact_sha256
})

// ── 5. live end-to-end against the real Python sandbox worker ──────────────────────────────
function findDnalangPython() {
  const candidates = [process.env.OSIRIS_TEST_PYTHON, "python3", "/home/osiris/osiris-assessment/venvs/osiris-cli/bin/python"].filter(Boolean)
  for (const py of candidates) {
    const r = spawnSync(py, ["-c", "import dnalang, sys; print(dnalang.__file__)"], { timeout: 30_000 })
    if (r.status === 0) return { py, version: r.stdout.toString().trim() }
  }
  return null
}

function startWorker(py, root, port) {
  return spawn(py, [here("worker/osiris_cli_worker.py")], {
    env: {
      ...process.env,
      OSIRIS_WORKSPACE_ROOT: root,
      OSIRIS_WORKER_PORT: String(port),
      OSIRIS_WORKER_BIND: "127.0.0.1",
      OSIRIS_CLI_WORKER_TOKEN: "test-worker-token-milestone3",
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
}

function postRun(base, token, body) {
  return fetch(`${base}/v1/cli/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  })
}

function parseNdjson(raw) {
  const out = []
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      /* partial frames are ignored exactly like the queue worker does */
    }
  }
  return out
}

const doneFrame = (frames) => frames.find((f) => f.type === "done")
const ORG = crypto.randomUUID()
const WS = crypto.randomUUID()

test("real sandbox worker executes the queue-claim shape: exact revision, tamper refusal, replay", { timeout: 180_000 }, async () => {
  const found = findDnalangPython()
  if (!found) {
    return "skip: no Python interpreter with dnalang-core available (set OSIRIS_TEST_PYTHON)"
  }

  const root = mkdtempSync(join(tmpdir(), "osiris-m3-worker-"))
  const proc = startWorker(found.py, root, 0)
  let base = null
  try {
    base = await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("worker did not announce its port")), 30_000)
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

    const TOKEN = "test-worker-token-milestone3"
    const runId = crypto.randomUUID()

    // Revision A: the queue worker's exact queued job shape, executed for real.
    const shaA = sha256Utf8(BELL_SOURCE_A)
    const argvA = ["sim", "bell.dna", "--shots", "256", "--noise", "ideal", "--seed", "20261122"]
    const resA = await postRun(base, TOKEN, {
      orgId: ORG,
      workspaceId: WS,
      runId,
      argv: argvA,
      timeoutMs: 120_000,
      inputs: [{ path: "bell.dna", sha256: shaA, content: BELL_SOURCE_A }],
    })
    assert.equal(resA.status, 200)
    const framesA = parseNdjson(await resA.text())
    const doneA = doneFrame(framesA)
    assert.ok(doneA, "revision A must produce a done frame")
    assert.equal(doneA.exitCode, 0, `revision A sim must exit 0 (stderr: ${framesA.filter((f) => f.stream === "stderr").map((f) => f.text).join("")})`)
    const stdoutA = framesA.filter((f) => f.stream === "stdout").map((f) => f.text).join("")
    assert.match(stdoutA, new RegExp(`sha256=${shaA}`)) // worker recomputed and announced the exact revision digest

    // Revision B: a different saved revision must be independently attributable.
    const shaB = sha256Utf8(BELL_SOURCE_B)
    assert.notEqual(shaA, shaB)
    const runIdB = crypto.randomUUID()
    const argvB = ["sim", "bell.dna", "--shots", "256", "--noise", "ideal", "--seed", "20261122"]
    const resB = await postRun(base, TOKEN, {
      orgId: ORG,
      workspaceId: WS,
      runId: runIdB,
      argv: argvB,
      timeoutMs: 120_000,
      inputs: [{ path: "bell.dna", sha256: shaB, content: BELL_SOURCE_B }],
    })
    const framesB = parseNdjson(await resB.text())
    const doneB = doneFrame(framesB)
    assert.ok(doneB, "revision B must produce a done frame")
    const stdoutB = framesB.filter((f) => f.stream === "stdout").map((f) => f.text).join("")
    assert.match(stdoutB, new RegExp(`sha256=${shaB}`))
    assert.doesNotMatch(stdoutB, new RegExp(shaA)) // revision B never claims revision A's identity

    // Tampered digest: the worker recomputes and refuses — content and hash must agree.
    const tampered = await postRun(base, TOKEN, {
      orgId: ORG,
      workspaceId: WS,
      runId: crypto.randomUUID(),
      argv: argvA,
      timeoutMs: 60_000,
      inputs: [{ path: "bell.dna", sha256: "c".repeat(64), content: BELL_SOURCE_A }],
    })
    const framesT = parseNdjson(await tampered.text())
    const doneT = doneFrame(framesT)
    assert.ok(doneT, "tampered run must produce a done frame")
    assert.equal(doneT.exitCode, 2, "tampered input digest must be refused, never run")
    const stderrT = framesT.filter((f) => f.stream === "stderr").map((f) => f.text).join("")
    assert.match(stderrT, /failed its hash check|refused/)

    // Unauthenticated caller is rejected without executing anything.
    const noAuth = await fetch(`${base}/v1/cli/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orgId: ORG, workspaceId: WS, runId: crypto.randomUUID(), argv: argvA, inputs: [] }),
    })
    assert.equal(noAuth.status, 401)

    // Replay: an ENQ retry of the same request (same runId + digest) returns the recorded
    // result instead of running a second time (exactly-once evidence).
    const retry = await postRun(base, TOKEN, {
      orgId: ORG,
      workspaceId: WS,
      runId,
      argv: argvA,
      timeoutMs: 120_000,
      inputs: [{ path: "bell.dna", sha256: shaA, content: BELL_SOURCE_A }],
    })
    const framesR = parseNdjson(await retry.text())
    const doneR = doneFrame(framesR)
    assert.ok(doneR, "retry must produce a done frame")
    assert.equal(doneR.exitCode, 0)
    assert.equal(doneR.replayed, true, "retry of a completed run must be a replay, not a rerun")
  } finally {
    proc.kill("SIGTERM")
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      /* best-effort cleanup */
    }
  }
})

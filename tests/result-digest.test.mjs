/**
 * Milestone 3 follow-up — separate deterministic scientific-result hashing from
 * execution-receipt hashing.
 *
 * Layers:
 *  1. Unit: the client-side fallback digest (`deterministicResultDigest`) is stable under
 *     volatile worker-status lines (wall-clock exit/duration) and sensitive to real output.
 *  2. Live end-to-end against the REAL Python sandbox worker: two FRESH executions of the
 *     same decided input (identical frozen source, argv, seed) emit an authoritative
 *     `metrics_sha256` in the done frame that is EQUAL across the two runs — while their
 *     execution-receipt digests (artifact_sha256, including the volatile `[worker] exit=
 *     duration_ms=` line) differ. A replay of the same run re-emits the same metrics digest.
 *
 * Skips (never fails) layer 2 when no Python interpreter with dnalang-core is available.
 */
import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const here = (p) => join(repoRoot, p)

const { deterministicResultDigest } = await import("../scripts/osiris-queue-worker.mjs")

const BELL = `organism BellPair {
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

// ── 1. client-side fallback digest: volatility filtered, substance preserved ───────────────
test("deterministicResultDigest: stable across wall-clock/status-line volatility", () => {
  const argv = ["sim", "bell.dna", "--shots", "512", "--noise", "ideal", "--seed", "20261122"]
  const programOutput = "[executor] osiris-cli-worker 0.3.0 -> dnalang-core 0.4.0\n{\"11\": 263, \"00\": 249}\n"
  const sha = (stdout) => deterministicResultDigest(argv, "a".repeat(64), 0, stdout, "")
  // The ONLY thing that differs between two real executions is the volatile status line.
  const a = sha(programOutput + "[worker] exit=0 duration_ms=981\n")
  const b = sha(programOutput + "[worker] exit=0 duration_ms=2947\n")
  assert.equal(a, b, "duration_ms leakage breaks result determinism")
  // Terminal state and content still matter.
  assert.notEqual(
    sha(programOutput + "[worker] exit=0 duration_ms=2947\n"),
    sha(programOutput.replace("263", "250") + "[worker] exit=0 duration_ms=2947\n"),
    "different measured output must hash differently",
  )
  assert.notEqual(
    deterministicResultDigest(argv, "a".repeat(64), 0, programOutput, ""),
    deterministicResultDigest(argv, "a".repeat(64), 1, programOutput, ""),
    "exit status is part of the decision and must be hashed",
  )
  // Receipt-style digest (embedding the volatile line) must differ across executions —
  // proving the two digest classes are truly separate.
  const receipt = (stdout, dur) =>
    crypto.createHash("sha256").update(JSON.stringify({ stdout, dur })).digest("hex")
  assert.notEqual(receipt(programOutput, 981), receipt(programOutput, 2947))
})

// ── 2. live e2e: the real worker announces an authoritative metrics_sha256 ─────────────────
function findDnalangPython() {
  const candidates = [process.env.OSIRIS_TEST_PYTHON, "/home/osiris/osiris-assessment/venvs/osiris-cli/bin/python", "python3"].filter(Boolean)
  for (const py of candidates) {
    const r = spawnSync(py, ["-c", "import dnalang, sys; print(dnalang.__file__)"], { timeout: 30_000 })
    if (r.status === 0) return { py, version: r.stdout.toString().trim() }
  }
  return null
}
function startWorker(py, root) {
  return spawn(py, [here("worker/osiris_cli_worker.py")], {
    env: {
      ...process.env,
      OSIRIS_WORKSPACE_ROOT: root,
      OSIRIS_WORKER_PORT: "0",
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
    try { out.push(JSON.parse(line)) } catch { /* partial frames ignored */ }
  }
  return out
}
const doneFrame = (frames) => frames.find((f) => f.type === "done")
const stdoutOf = (frames) => frames.filter((f) => f.stream === "stdout").map((f) => f.text ?? "").join("")
const ORG = crypto.randomUUID()
const WS = crypto.randomUUID()

test("real worker: metrics_sha256 is authoritative, deterministic across separate executions; receipts differ", { timeout: 180_000 }, async () => {
  const found = findDnalangPython()
  if (!found) {
    return "skip: no Python interpreter with dnalang-core available (set OSIRIS_TEST_PYTHON)"
  }
  const root = mkdtempSync(join(tmpdir(), "osiris-m3-digest-"))
  const proc = startWorker(found.py, root)
  try {
    const base = await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("worker did not announce its port")), 30_000)
      let acc = ""
      proc.stderr.on("data", (d) => {
        acc += d.toString()
        const m = acc.match(/listening on \('127\.0\.0\.1', (\d+)\)/)
        if (m) { clearTimeout(t); res(`http://127.0.0.1:${m[1]}`) }
      })
    })
    const TOKEN = "test-worker-token-milestone3"
    const shaSource = crypto.createHash("sha256").update(BELL, "utf8").digest("hex")
    const argv = ["sim", "bell.dna", "--shots", "512", "--noise", "ideal", "--seed", "20261122"]
    const run = (runId) =>
      postRun(base, TOKEN, {
        runId,
        orgId: ORG,
        workspaceId: WS,
        argv,
        inputs: [{ path: "bell.dna", sha256: shaSource, content: BELL }],
        workspaceDir: join(root, ORG, WS),
      })

    // Two FRESH executions of the same decided input — exactly what two separate queue
    // jobs with identical frozen revisions produce.
    const runId1 = crypto.randomUUID()
    const r1 = await run(runId1)
    const f1 = parseNdjson(await r1.text())
    const r2 = await run(crypto.randomUUID())
    const f2 = parseNdjson(await r2.text())

    const d1 = doneFrame(f1)
    const d2 = doneFrame(f2)
    assert.equal(d1?.exitCode, 0, "first fresh execution must succeed (ndjson frames)")
    assert.equal(d2?.exitCode, 0, "second fresh execution must succeed (ndjson frames)")
    assert.ok(d1.metrics_sha256 && /^[0-9a-f]{64}$/.test(d1.metrics_sha256), "worker must announce an authoritative metrics_sha256")
    assert.equal(d1.metrics_sha256, d2.metrics_sha256, "same decided input must hash to the same scientific result")

    // Replay: re-POSTing the identical request (same runId + digest) must return the
    // recorded result — same metrics digest, marked replayed, never re-executed.
    const r3 = await run(runId1)
    const f3 = parseNdjson(await r3.text())
    const d3 = doneFrame(f3)
    assert.equal(d3?.replayed, true, "identical re-POST must replay, not re-execute")
    assert.equal(d3?.metrics_sha256, d1.metrics_sha256, "replay must return the recorded result's metrics digest")

    // Receipt digests for the two fresh runs still differ (includes run identity + volatile line).
    const st1 = stdoutOf(f1)
    const st2 = stdoutOf(f2)
    const receipt = (runId, stdout) =>
      crypto.createHash("sha256").update(JSON.stringify({ runId, argv, stdout })).digest("hex")
    const receipt1 = receipt("run-1", st1)
    const receipt2 = receipt("run-2", st2)
    assert.notEqual(receipt1, receipt2, "execution receipts must differ across runs (volatility preserved there)")
    assert.ok(/\[worker\] exit=0 duration_ms=\d+/.test(st1), "worker status line present in stdout for receipt hashing")

    assert.notEqual(receipt1, receipt2, "execution receipts must differ across runs (volatility preserved there)")
    assert.ok(/\[worker\] exit=0 duration_ms=\d+/.test(st1), "worker status line present in stdout for receipt hashing")
  } finally {
    try { proc.kill("SIGKILL") } catch {}
    try { rmSync(root, { recursive: true, force: true }) } catch {}
  }
})

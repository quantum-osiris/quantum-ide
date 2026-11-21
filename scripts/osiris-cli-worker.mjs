#!/usr/bin/env node
/**
 * Isolated OSIRIS CLI Sandbox Worker (Sprint 1 / S1-02).
 *
 * Runs as a separate containerized/host daemon behind OSIRIS_CLI_WORKER_URL so
 * Next.js API routes never invoke `child_process` directly.
 *
 * Security guarantees:
 * - Constant-time Bearer / X-OSIRIS-Worker-Token auth (fails closed if unset).
 * - Strict UUID orgId/workspaceId directory jail with `path.sep` containment.
 * - `spawn(OSIRIS_CLI_BIN, argv, { shell: false, env: scrubbedEnv })` (zero shell).
 * - Output byte cap (512 KiB) and wall-clock timeout cap (max 120s).
 * - Streams live NDJSON frames (`stdout`, `stderr`, `done`) to the caller.
 */
import http from "node:http"
import crypto from "node:crypto"
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"

const PORT = Number(process.env.OSIRIS_CLI_WORKER_PORT ?? 8790)
const HOST = process.env.OSIRIS_CLI_WORKER_HOST ?? "127.0.0.1"
const WORKER_TOKEN = process.env.OSIRIS_CLI_WORKER_TOKEN?.trim() ?? ""
const WORKSPACE_ROOT = path.resolve(process.env.OSIRIS_WORKSPACE_ROOT ?? "/var/lib/osiris/workspaces")
const OSIRIS_CLI_BIN = process.env.OSIRIS_CLI_BIN ?? "osiris-cli"
const MAX_OUTPUT_BYTES = 512 * 1024
const MAX_BODY_BYTES = 32 * 1024
const MAX_TIMEOUT_MS = 120_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ALLOWED_SUBCOMMANDS = new Set([
  "compile",
  "sim",
  "qec-decode",
  "inspect",
  "test",
  "init",
  "plan",
  "verify",
  "submit",
  "agent",
])

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(a).digest()
  const hb = crypto.createHash("sha256").update(b).digest()
  return crypto.timingSafeEqual(ha, hb)
}

function authorized(req) {
  if (!WORKER_TOKEN || WORKER_TOKEN.length < 16) return false
  const auth = req.headers.authorization ?? ""
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() ?? ""
  const headerToken = String(req.headers["x-osiris-worker-token"] ?? "").trim()
  const presented = bearer || headerToken
  return presented.length > 0 && safeEqual(presented, WORKER_TOKEN)
}

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Payload too large"), { status: 413 })
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
    res.end(JSON.stringify({ ok: true, service: "osiris-cli-worker" }))
    return
  }

  if (req.method !== "POST" || req.url !== "/v1/cli/run") {
    res.writeHead(404, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: "Not found" }))
    return
  }

  if (!authorized(req)) {
    res.writeHead(WORKER_TOKEN.length >= 16 ? 401 : 503, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: WORKER_TOKEN.length >= 16 ? "Unauthorized" : "Worker token unconfigured" }))
    return
  }

  let body
  try {
    body = await readJsonBody(req)
  } catch (err) {
    res.writeHead(err.status ?? 400, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: err.message }))
    return
  }

  const { orgId, workspaceId, argv, timeoutMs } = body ?? {}
  if (
    typeof orgId !== "string" ||
    !UUID_RE.test(orgId) ||
    typeof workspaceId !== "string" ||
    !UUID_RE.test(workspaceId) ||
    !Array.isArray(argv) ||
    argv.length === 0 ||
    !argv.every((a) => typeof a === "string" && a.length <= 4096) ||
    !ALLOWED_SUBCOMMANDS.has(argv[0])
  ) {
    res.writeHead(400, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: "Invalid CLI dispatch payload" }))
    return
  }

  const tenantDir = path.resolve(WORKSPACE_ROOT, orgId, workspaceId)
  if (!tenantDir.startsWith(WORKSPACE_ROOT + path.sep)) {
    res.writeHead(400, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: "Workspace path escape detected" }))
    return
  }

  await fs.mkdir(tenantDir, { recursive: true })
  const effectiveTimeout = Math.min(Math.max(Number(timeoutMs) || 60_000, 1_000), MAX_TIMEOUT_MS)

  res.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store",
  })

  const child = spawn(OSIRIS_CLI_BIN, argv, {
    cwd: tenantDir,
    shell: false,
    env: {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: tenantDir,
      OSIRIS_ORG_ID: orgId,
      OSIRIS_WORKSPACE_ID: workspaceId,
      OSIRIS_SANDBOX: "1",
      PYTHONUNBUFFERED: "1",
      FORCE_COLOR: "1",
    },
  })

  let totalBytes = 0
  let truncated = false
  let seq = 0
  const writeFrame = (frame) => {
    if (!res.writableEnded) res.write(`${JSON.stringify(frame)}\n`)
  }

  const timer = setTimeout(() => {
    child.kill("SIGKILL")
    writeFrame({ stream: "stderr", text: `\n[TIMEOUT] Exceeded ${effectiveTimeout}ms\n`, seq: ++seq })
  }, effectiveTimeout)

  const handleData = (stream, chunk) => {
    if (totalBytes + chunk.length > MAX_OUTPUT_BYTES) {
      truncated = true
      child.kill("SIGKILL")
      return
    }
    totalBytes += chunk.length
    writeFrame({ stream, text: chunk.toString("utf8"), seq: ++seq })
  }

  child.stdout.on("data", (d) => handleData("stdout", d))
  child.stderr.on("data", (d) => handleData("stderr", d))

  child.on("error", (err) => {
    clearTimeout(timer)
    writeFrame({ stream: "stderr", text: err.message, seq: ++seq })
    writeFrame({ type: "done", exitCode: -1, truncated })
    res.end()
  })

  child.on("close", (code) => {
    clearTimeout(timer)
    writeFrame({ type: "done", exitCode: code ?? -1, truncated })
    res.end()
  })
})

server.listen(PORT, HOST, () => {
  console.log(`[osiris-cli-worker] listening on http://${HOST}:${PORT}`)
})

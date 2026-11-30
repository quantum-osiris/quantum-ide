/**
 * Streaming HTTP/NDJSON client that dispatches validated OSIRIS CLI commands
 * to the isolated `osiris-cli` sandbox worker (OSIRIS_CLI_WORKER_URL).
 *
 * Security invariants:
 * - Zero `child_process` or shell execution inside Next.js API lambdas.
 * - Fails closed (`BACKEND_REQUIRED`) when no sandbox worker URL is configured.
 * - Enforces UUID tenant workspace containment and output byte caps.
 * - Computes SHA-256 artifact digests over structured command + stdout + stderr.
 */
import crypto from "node:crypto"
import {
  assertSafeTenantWorkspacePath,
  buildCliArgv,
  type CliRunResult,
  type CliStreamChunk,
  type OsirisCliCommand,
  type WorkerInput,
  FILE_INPUT_COMMANDS,
} from "./cli-contracts.ts"

export const DEFAULT_WORKSPACE_ROOT = "/var/lib/osiris/workspaces"
export const DEFAULT_TIMEOUT_MS = 60_000
export const MAX_OUTPUT_BYTES = 512 * 1024

export interface DispatchWorkerOptions {
  orgId: string
  workspaceId: string
  runId: string
  command: OsirisCliCommand
  workerUrl?: string | null
  workerToken?: string | null
  workspaceRoot?: string
  timeoutMs?: number
  maxOutputBytes?: number
  onChunk?: (event: CliStreamChunk) => void | Promise<void>
  fetchImpl?: typeof fetch
  /** Exact source bytes for this run. Required for file commands: the worker never falls back to its own copies. */
  inputs?: WorkerInput[]
}

export function computeArtifactDigest(argv: readonly string[], stdout: string, stderr: string): string {
  return crypto.createHash("sha256").update(JSON.stringify({ argv, stdout, stderr })).digest("hex")
}

export async function dispatchWorkerCli(opts: DispatchWorkerOptions): Promise<CliRunResult> {
  const result = await dispatchWorkerCliInner(opts)
  const fileArg = "file" in opts.command ? opts.command.file : null
  const input = fileArg ? opts.inputs?.find((i) => i.path === fileArg) : undefined
  return input ? { ...result, inputSha256: input.sha256 } : result
}

async function dispatchWorkerCliInner(opts: DispatchWorkerOptions): Promise<CliRunResult> {
  const startedAt = Date.now()
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxOutputBytes = opts.maxOutputBytes ?? MAX_OUTPUT_BYTES
  const workspaceRoot = opts.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT

  let tenantDir: string
  try {
    tenantDir = assertSafeTenantWorkspacePath(workspaceRoot, opts.orgId, opts.workspaceId)
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid tenant workspace"
    return {
      ok: false,
      exitCode: -1,
      stdout: "",
      stderr: message,
      durationMs: Date.now() - startedAt,
      artifactSha256: computeArtifactDigest([], "", message),
      truncated: false,
      timedOut: false,
      errorCode: "INVALID_WORKSPACE",
      error: message,
    }
  }

  const argv = buildCliArgv(opts.command)
  const workerUrl = opts.workerUrl?.trim()

  if (!workerUrl) {
    const msg =
      "OSIRIS sandbox CLI worker is not configured (set OSIRIS_CLI_WORKER_URL on the server). Fail-closed: nothing was executed."
    return {
      ok: false,
      exitCode: -1,
      stdout: "",
      stderr: msg,
      durationMs: Date.now() - startedAt,
      artifactSha256: computeArtifactDigest(argv, "", msg),
      truncated: false,
      timedOut: false,
      errorCode: "BACKEND_REQUIRED",
      error: msg,
    }
  }

  const fileCmd = FILE_INPUT_COMMANDS.has(opts.command.cmd)
  const inputs = opts.inputs ?? []
  const fileArg = "file" in opts.command ? opts.command.file : null
  const input = fileArg ? inputs.find((i) => i.path === fileArg) : undefined
  if (fileCmd && !input) {
    const msg = `No saved revision of ${fileArg ?? "the input file"} was delivered with this run. Save the circuit and run it from its project; the worker does not use files it already has.`
    return {
      ok: false,
      exitCode: -1,
      stdout: "",
      stderr: msg,
      durationMs: Date.now() - startedAt,
      artifactSha256: computeArtifactDigest(argv, "", msg),
      truncated: false,
      timedOut: false,
      errorCode: "INPUT_REQUIRED",
      error: msg,
    }
  }

  const fetchImpl = opts.fetchImpl ?? fetch
  const endpoint = `${workerUrl.replace(/\/$/, "")}/v1/cli/run`
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/x-ndjson, application/json",
  }
  if (opts.workerToken?.trim()) {
    headers["X-OSIRIS-Worker-Token"] = opts.workerToken.trim()
    headers.Authorization = `Bearer ${opts.workerToken.trim()}`
  }

  let stdout = ""
  let stderr = ""
  let totalBytes = 0
  let truncated = false
  let exitCode = -1
  let workerStatus: CliRunResult["workerStatus"]
  let errorCode: CliRunResult["errorCode"]
  const readStatus = (evt: Record<string, unknown>) => {
    if (evt.type !== "done" || typeof evt.exitCode !== "number") return
    if (evt.replayed === true) workerStatus = "replayed"
    if (evt.status === "in_progress" || evt.status === "conflict" || evt.status === "interrupted") {
      workerStatus = evt.status
      errorCode = undefined
      return
    }
    if (evt.errorCode === "SANDBOX_UNAVAILABLE" && evt.exitCode === 2) {
      errorCode = "SANDBOX_UNAVAILABLE"
    } else if (
      evt.errorCode === "UNSUPPORTED_CAPABILITY" &&
      evt.exitCode === 2 &&
      evt.truncated !== true &&
      !workerStatus
    ) {
      errorCode = "UNSUPPORTED_CAPABILITY"
    } else {
      errorCode = undefined
    }
  }
  let sawDone = false
  let seq = 0

  const appendChunk = async (stream: "stdout" | "stderr", text: string) => {
    if (!text) return
    const bytes = Buffer.byteLength(text, "utf8")
    if (totalBytes + bytes > maxOutputBytes) {
      truncated = true
      const remaining = Math.max(0, maxOutputBytes - totalBytes)
      if (remaining === 0) return
      const slice = Buffer.from(text, "utf8").subarray(0, remaining).toString("utf8")
      totalBytes += Buffer.byteLength(slice, "utf8")
      if (stream === "stdout") stdout += slice
      else stderr += slice
      seq += 1
      await opts.onChunk?.({ stream, text: slice, seq })
      return
    }
    totalBytes += bytes
    if (stream === "stdout") stdout += text
    else stderr += text
    seq += 1
    await opts.onChunk?.({ stream, text, seq })
  }

  // Once the request may have reached the worker, a failure cannot be reported as "nothing ran".
  let delivered = false
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        runId: opts.runId,
        orgId: opts.orgId,
        workspaceId: opts.workspaceId,
        workspaceDir: tenantDir,
        argv,
        timeoutMs,
        inputs,
      }),
    })
    delivered = true

    if (response.status === 401 || response.status === 403) {
      const msg = `OSIRIS CLI worker rejected the IDE's token (HTTP ${response.status}). Nothing was executed.`
      return {
        ok: false,
        exitCode: -1,
        stdout: "",
        stderr: msg,
        durationMs: Date.now() - startedAt,
        artifactSha256: computeArtifactDigest(argv, "", msg),
        truncated: false,
        timedOut: false,
        errorCode: "WORKER_AUTH",
        error: msg,
      }
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => "")
      const msg = errBody.trim() || `OSIRIS CLI worker returned HTTP ${response.status}`
      return {
        ok: false,
        exitCode: -1,
        stdout: "",
        stderr: msg,
        durationMs: Date.now() - startedAt,
        artifactSha256: computeArtifactDigest(argv, "", msg),
        truncated: false,
        timedOut: false,
        errorCode: "WORKER_ERROR",
        error: msg,
      }
    }

    const contentType = response.headers.get("content-type") ?? ""
    if (contentType.includes("ndjson") && response.body) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""

        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line) continue
          let evt: Record<string, unknown>
          try {
            evt = JSON.parse(line) as Record<string, unknown>
          } catch {
            continue
          }
          if ((evt.stream === "stdout" || evt.stream === "stderr") && typeof evt.text === "string") {
            await appendChunk(evt.stream, evt.text)
          } else if (evt.type === "done" && typeof evt.exitCode === "number") {
            exitCode = evt.exitCode
            sawDone = true
            readStatus(evt)
            if (evt.truncated === true) truncated = true
          }
        }
      }

      if (buffer.trim()) {
        try {
          const evt = JSON.parse(buffer.trim()) as Record<string, unknown>
          if ((evt.stream === "stdout" || evt.stream === "stderr") && typeof evt.text === "string") {
            await appendChunk(evt.stream, evt.text)
          } else if (evt.type === "done" && typeof evt.exitCode === "number") {
            exitCode = evt.exitCode
            sawDone = true
            readStatus(evt)
          }
        } catch {
          /* ignore trailing incomplete frame */
        }
      }
    } else {
      const data = (await response.json()) as {
        exitCode?: unknown
        stdout?: unknown
        stderr?: unknown
        truncated?: unknown
        errorCode?: unknown
      }
      if (typeof data.stdout === "string" && data.stdout) await appendChunk("stdout", data.stdout)
      if (typeof data.stderr === "string" && data.stderr) await appendChunk("stderr", data.stderr)
      exitCode = typeof data.exitCode === "number" ? data.exitCode : -1
      sawDone = typeof data.exitCode === "number"
      if (data.truncated === true) truncated = true
      if (sawDone && exitCode === 2 && !truncated && !workerStatus) {
        if (data.errorCode === "SANDBOX_UNAVAILABLE") errorCode = "SANDBOX_UNAVAILABLE"
        else if (data.errorCode === "UNSUPPORTED_CAPABILITY") errorCode = "UNSUPPORTED_CAPABILITY"
      }
    }

    if (!sawDone) {
      const msg = `OSIRIS CLI worker closed the stream without reporting an exit code; the run is not counted as complete. Execution status unknown: check run ${opts.runId} before retrying.`
      return {
        ok: false,
        exitCode: -1,
        stdout,
        stderr: stderr ? `${stderr}\n${msg}` : msg,
        durationMs: Date.now() - startedAt,
        artifactSha256: computeArtifactDigest(argv, stdout, stderr || msg),
        truncated,
        timedOut: false,
        errorCode: "WORKER_PROTOCOL",
        error: msg,
      }
    }

    return {
      ok: exitCode === 0,
      exitCode,
      ...(workerStatus ? { workerStatus } : {}),
      ...(errorCode ? { errorCode } : {}),
      stdout,
      stderr,
      durationMs: Date.now() - startedAt,
      artifactSha256: computeArtifactDigest(argv, stdout, stderr),
      truncated,
      timedOut: false,
    }
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
    // Only a failure to open the connection proves the request never arrived.
    const notDelivered = !delivered && !isTimeout && isConnectFailure(err)
    const message = isTimeout
      ? `Timed out after ${timeoutMs}ms. Execution status unknown: check run ${opts.runId} before retrying.`
      : notDelivered
        ? `Could not reach the OSIRIS CLI worker (${networkCode(err) ?? "connection failed"}). The request was not delivered, so nothing ran. ` +
          "Check that the worker is running and that OSIRIS_CLI_WORKER_URL points at it."
        : `The connection to the OSIRIS CLI worker failed${delivered ? " after it started answering" : ""} (${networkCode(err) ?? (err instanceof Error ? err.message : "network error")}). ` +
          `Execution status unknown: check run ${opts.runId} before retrying.`
    return {
      ok: false,
      exitCode: -1,
      stdout,
      stderr: stderr ? `${stderr}\n${message}` : message,
      durationMs: Date.now() - startedAt,
      artifactSha256: computeArtifactDigest(argv, stdout, stderr || message),
      truncated,
      timedOut: isTimeout,
      errorCode: isTimeout ? "TIMEOUT" : notDelivered ? "WORKER_ERROR" : "WORKER_STATUS_UNKNOWN",
      error: message,
    }
  }
}

/** Errors raised while opening the TCP connection: the worker cannot have received the request. */
const CONNECT_FAILURE_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
])

function networkCode(err: unknown): string | null {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null
  const code = typeof e?.cause?.code === "string" ? e.cause.code : typeof e?.code === "string" ? e.code : null
  return code
}

function isConnectFailure(err: unknown): boolean {
  const code = networkCode(err)
  return code !== null && CONNECT_FAILURE_CODES.has(code)
}

import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { NextResponse } from "next/server"
import {
  isLoopbackHost,
  isSameOriginWrite,
  reasonFromServiceError,
  resolveProxyTarget,
  resolveServiceConfig,
  unavailable,
} from "@/lib/horus/sessions"

/**
 * Server-side proxy from Quantum Agent Lab to the HORUS service on this machine.
 *
 * - Only allow-listed session endpoints are forwarded (see resolveProxyTarget).
 * - The bearer token is read from HORUS_HOME/serve.token here, on the server. It is never returned,
 *   logged, or exposed to the browser; the browser's own Authorization and cookies are not forwarded.
 * - Only loopback services are contacted, and a hosted deployment reports HOSTED instead.
 */
export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const NO_STORE = { "Cache-Control": "no-store" }
const MAX_BODY_BYTES = 64 * 1024

async function readToken(): Promise<string | null> {
  const home = process.env.HORUS_HOME || join(homedir(), ".horus")
  try {
    const token = (await readFile(join(home, "serve.token"), "utf8")).trim()
    return token || null
  } catch {
    return null
  }
}

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

async function forward(request: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  // A hosted denial never reads the token, parses a body or contacts loopback.
  const config = resolveServiceConfig(process.env)
  if (config.reason === "HOSTED") return reply(unavailable("HOSTED", config.detail ?? ""), 503)
  if (!isLoopbackHost(request.headers.get("host"))) return reply({ error: "HORUS sessions are only served to this machine.", code: "BAD_HOST" }, 403)
  const { path = [] } = await ctx.params
  const url = new URL(request.url)
  const target = resolveProxyTarget(request.method, path, url.search)
  if (!target) return reply({ error: "Unknown or disallowed HORUS endpoint.", code: "UNKNOWN_ENDPOINT" }, 404)

  if (!config.enabled) return reply(unavailable(config.reason!, config.detail ?? ""), 503)

  if (target.method === "POST" && !isSameOriginWrite({ origin: request.headers.get("origin"), host: request.headers.get("host") })) {
    return reply({ error: "Cross-origin requests are not allowed.", code: "BAD_ORIGIN" }, 403)
  }

  const token = await readToken()
  if (!token) {
    return reply(unavailable("NO_TOKEN", "HORUS_HOME/serve.token was not found. Start the service with: horus serve --repo <path>"), 503)
  }

  let body: string | undefined
  if (target.method === "POST") {
    const raw = await request.text()
    if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return reply({ error: "Request body too large.", code: "TOO_LARGE" }, 413)
    body = raw || "{}"
  }

  try {
    const upstream = await fetch(`${config.baseUrl}${target.path}${target.search}`, {
      method: target.method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(40_000),
    })
    const payload = (await upstream.json().catch(() => ({}))) as { error?: string; code?: string }
    if (!upstream.ok) {
      const reason = reasonFromServiceError(upstream.status, payload.code)
      if (reason) return reply(unavailable(reason, payload.error ?? "The HORUS service refused the request."), 502)
      return reply(payload, upstream.status)
    }
    return reply(payload)
  } catch {
    return reply(unavailable("NOT_RUNNING", "No HORUS service answered. Start it with: horus serve --repo <path>"), 503)
  }
}

export const GET = forward
export const POST = forward

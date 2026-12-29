import { type NextRequest, NextResponse } from "next/server"
import { checkAuth, handleBody, mcpEnvFromProcess } from "@/lib/osiris/mcp-server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const HEADERS = { "Cache-Control": "no-store" }
const MAX_MCP_BODY_BYTES = 256 * 1024

function refuse(status: number, message: string) {
  const headers: Record<string, string> = { ...HEADERS }
  if (status === 401) headers["WWW-Authenticate"] = 'Bearer realm="osiris-mcp"'
  return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status, headers })
}

/** MCP Streamable HTTP endpoint (stateless; JSON responses, no server-initiated stream). */
export async function POST(request: NextRequest) {
  const env = mcpEnvFromProcess()
  const auth = checkAuth(request.headers, env)
  if (auth === "unconfigured") return refuse(503, "The Quantum Agent Lab MCP endpoint is not configured on this deployment.")
  if (auth === "denied") return refuse(401, "Missing or invalid API token.")

  const declaredLength = Number(request.headers.get("content-length") ?? 0)
  if (Number.isFinite(declaredLength) && declaredLength > MAX_MCP_BODY_BYTES) {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large" } }, { status: 413, headers: HEADERS })
  }

  let body: unknown
  try {
    const text = await request.text()
    if (Buffer.byteLength(text, "utf8") > MAX_MCP_BODY_BYTES) {
      return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large" } }, { status: 413, headers: HEADERS })
    }
    body = JSON.parse(text)
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers: HEADERS })
  }
  const out = await handleBody(body, env)
  if (out === null) return new NextResponse(null, { status: 202, headers: HEADERS })
  return NextResponse.json(out, { headers: HEADERS })
}

export async function GET() {
  return new NextResponse("This MCP server does not offer a server-to-client event stream; POST JSON-RPC to this URL.", {
    status: 405,
    headers: { ...HEADERS, Allow: "POST" },
  })
}

export async function DELETE() {
  return new NextResponse(null, { status: 405, headers: { ...HEADERS, Allow: "POST" } })
}

import { type NextRequest, NextResponse } from "next/server"
import { checkAuth, handleBody, mcpEnvFromProcess } from "@/lib/osiris/mcp-server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const HEADERS = { "Cache-Control": "no-store" }

function refuse(status: number, message: string) {
  const headers: Record<string, string> = { ...HEADERS }
  if (status === 401) headers["WWW-Authenticate"] = 'Bearer realm="osiris-mcp"'
  return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status, headers })
}

/** MCP Streamable HTTP endpoint (stateless; JSON responses, no server-initiated stream). */
export async function POST(request: NextRequest) {
  const env = mcpEnvFromProcess()
  const auth = checkAuth(request.headers, env)
  if (auth === "unconfigured") return refuse(503, "OSIRIS MCP is not configured on this deployment.")
  if (auth === "denied") return refuse(401, "Missing or invalid API token.")

  let body: unknown
  try {
    body = await request.json()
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

/**
 * OSIRIS remote MCP server (Model Context Protocol, Streamable HTTP, stateless JSON responses).
 *
 * Served at /api/mcp on www.quantumagentlab.com and mcp.quantumosiris.com so external
 * assistants (Perplexity custom connectors, Claude, etc.) can call OSIRIS tools.
 *
 * Invariants:
 * - Fail closed: no OSIRIS_MCP_TOKEN configured => every request is refused (503).
 * - Tools are read-only or pure simulation. Nothing here mutates files, git, hardware,
 *   or the Supabase store. Simulated output is labelled SIMULATED with hardware=false.
 * - Workspace reads require a server-configured owner and use Neon RLS in native mode. Legacy reads are restricted
 *   to one owner id; without the key the tools say "not configured" instead of guessing.
 *
 * Only erasable TypeScript and relative .ts imports so `node --test` can load it directly.
 */
import { compileSource, QUANTUM_TEMPLATES, sha256Hex } from "../quantum/engine.ts"
import { handleTaskRequest } from "./task-runtime.ts"
import { verifyPqaPayload } from "./pqa-verify.ts"

export const SERVER_INFO = { name: "osiris-quantum-agent-lab", title: "OSIRIS · Quantum Agent Lab", version: "1.0.0" }
export const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]

function supabaseProjectRef(url?: string): string | null {
  if (!url) return null
  try {
    const match = /^([a-z0-9-]+)\.supabase\.co$/i.exec(new URL(url.trim()).hostname)
    return match ? match[1] : null
  } catch {
    return null
  }
}

export interface McpEnv {
  neon?: boolean
  token?: string
  supabaseUrl?: string
  supabaseSecretKey?: string
  ownerId?: string
  fetchImpl?: typeof fetch
}

export function mcpEnvFromProcess(): McpEnv {
  if (process.env.QAL_IDENTITY_BACKEND === "neon") {
    return { neon: true, token: process.env.OSIRIS_MCP_TOKEN, ownerId: process.env.OSIRIS_MCP_NEON_OWNER_ID }
  }
  return {
    token: process.env.OSIRIS_MCP_TOKEN,
    supabaseUrl: process.env.OSIRIS_WORKSPACE_SUPABASE_URL,
    supabaseSecretKey: process.env.OSIRIS_MCP_SUPABASE_SECRET_KEY,
    ownerId: process.env.OSIRIS_MCP_OWNER_ID,
  }
}

// ---------------------------------------------------------------- auth

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Accepts `Authorization: Bearer <t>` or `X-API-Key: <t>`. */
export function checkAuth(headers: { get(name: string): string | null }, env: McpEnv): "ok" | "unconfigured" | "denied" {
  const expected = env.token?.trim()
  if (!expected || expected.length < 24) return "unconfigured"
  const auth = headers.get("authorization") ?? ""
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim()
  const presented = bearer || headers.get("x-api-key")?.trim() || ""
  if (!presented) return "denied"
  return constantTimeEqualHex(sha256Hex(presented), sha256Hex(expected)) ? "ok" : "denied"
}

// ---------------------------------------------------------------- tools

type Json = Record<string, unknown>
interface ToolDef {
  name: string
  title: string
  description: string
  inputSchema: Json
  annotations: Json
  run: (args: Json, env: McpEnv) => Promise<Json> | Json
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback)

function workspaceReady(env: McpEnv): string | null {
  if (!env.neon && (!env.supabaseUrl || !env.supabaseSecretKey)) {
    return "The OSIRIS workspace store is not connected to the MCP server yet (OSIRIS_MCP_SUPABASE_SECRET_KEY is not set on this deployment)."
  }
  // The workspace tools read with a secret key, which bypasses row-level security. Without an owner to filter
  // on they would return every owner's projects, so they fail closed until OSIRIS_MCP_OWNER_ID names one.
  if (!env.ownerId || !UUID.test(env.ownerId)) {
    if (env.neon) return "Neon workspace reads require OSIRIS_MCP_NEON_OWNER_ID."
    return "The OSIRIS workspace tools are disabled until OSIRIS_MCP_OWNER_ID is set to the owner's user id on this deployment."
  }
  return null
}

async function supabaseSelect(env: McpEnv, table: string, query: string): Promise<unknown[]> {
  const f = env.fetchImpl ?? fetch
  const res = await f(`${env.supabaseUrl!.replace(/\/$/, "")}/rest/v1/${table}?${query}`, {
    headers: { apikey: env.supabaseSecretKey!, Accept: "application/json" },
    cache: "no-store",
  } as RequestInit)
  if (!res.ok) throw new Error(`workspace store returned HTTP ${res.status}`)
  const body = await res.json()
  return Array.isArray(body) ? body : []
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ownerFilter = (env: McpEnv) => (env.ownerId && UUID.test(env.ownerId) ? `&owner_id=eq.${env.ownerId}` : "")

export const TOOLS: ToolDef[] = [
  {
    name: "osiris_info",
    title: "OSIRIS service info",
    description: "Describe the OSIRIS Quantum Agent Lab service: available task actions, limits, evidence labels, and whether the workspace store is connected.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
    run: (_a, env) => {
      const info = handleTaskRequest({ action: "info" }).body
      const ref = supabaseProjectRef(env.supabaseUrl)
      return { ...info, mcp: SERVER_INFO, workspace_store: workspaceReady(env) ?? (env.neon ? "Neon (owner scoped)" : ref ? `connected (Supabase ${ref})` : "connected"), evidence_policy: "All execution here is IDE preview simulation: PREVIEW, hardware=false, capped at PREVIEW_COMPLETE (never VERIFIED). Authoritative verified execution requires the loopback OSIRIS backend." }
    },
  },
  {
    name: "list_circuit_templates",
    title: "List DNA-Lang circuit templates",
    description: "List the built-in DNA-Lang / OpenQASM circuit templates (id, title, qubits, category, summary). Pass include_source=true to get source code you can feed to compile or simulate.",
    inputSchema: { type: "object", properties: { include_source: { type: "boolean", default: false } }, additionalProperties: false },
    annotations: READ_ONLY,
    run: (a) => ({
      templates: QUANTUM_TEMPLATES.map((t) => ({ id: t.id, title: t.title, language: t.language, qubits: t.qubits, category: t.category, summary: t.summary, ...(a.include_source === true ? { source: t.source } : {}) })),
    }),
  },
  {
    name: "dnalang_compile",
    title: "Compile DNA-Lang",
    description: "Compile DNA-Lang (or OpenQASM 3) source to gates and OpenQASM 3. Returns diagnostics, circuit metrics and content hashes. Use template_id to compile a built-in template.",
    inputSchema: {
      type: "object",
      properties: { source: { type: "string", description: "DNA-Lang or OpenQASM 3 source" }, template_id: { type: "string" } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: (a) => {
      const source = templateOrSource(a)
      const r = compileSource(source)
      return { ok: r.ok, language: r.language, programName: r.programName, numQubits: r.numQubits, gateCount: r.gates.length, metrics: r.metrics, diagnostics: r.diagnostics, openqasm3: r.openqasm3, sourceSha256: r.sourceSha256, qasmSha256: r.qasmSha256 }
    },
  },
  {
    name: "dnalang_simulate",
    title: "Simulate a circuit (PREVIEW)",
    description: "Compile and run a preview simulation of a DNA-Lang circuit. Output is labelled PREVIEW (hardware=false) and capped at PREVIEW_COMPLETE (never VERIFIED; authoritative simulation runs on loopback OSIRIS). Noise presets: ideal, qccd, heron.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 200 },
        source: { type: "string" },
        template_id: { type: "string" },
        shots: { type: "integer", minimum: 64, maximum: 50000, default: 4096 },
        seed: { type: "integer", minimum: 0 },
        noise_preset: { type: "string", enum: ["ideal", "qccd", "heron"], default: "qccd" },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    run: (a) => {
      const out = handleTaskRequest({ action: "create_and_execute", sourceKind: "circuit", title: str(a.title, "MCP simulation"), source: templateOrSource(a), shots: a.shots, seed: a.seed, noisePreset: a.noise_preset })
      return out.body
    },
  },
  {
    name: "qec_syndrome_audit",
    title: "QEC syndrome audit",
    description: "Run a simulated syndrome-extraction and decode check on the Steane [[7,1,3]] or tesseract [[16,6,4]] code with injected X/Z errors, verified independently. SIMULATED, hardware=false.",
    inputSchema: { type: "object", properties: { code: { type: "string", enum: ["steane", "tesseract"], default: "steane" } }, additionalProperties: false },
    annotations: READ_ONLY,
    run: (a) => handleTaskRequest({ action: "create_and_execute", sourceKind: "qec", title: a.code === "tesseract" ? "Tesseract syndrome audit" : "Steane syndrome audit" }).body,
  },
  {
    name: "pqa_verify",
    title: "Verify an experiment receipt",
    description: "Check a PQA experiment submission (experiment_id, manifest, claimed_results, hashes) for manifest-hash and results-integrity consistency. Ledger lookup is reported UNAVAILABLE on the public deployment. Never establishes scientific validity.",
    inputSchema: {
      type: "object",
      properties: {
        experiment_id: { type: "string" },
        manifest: { type: "object" },
        manifest_sha256: { type: "string" },
        claimed_results: { type: "object" },
        results_sha256: { type: "string" },
        receipt_hash: { type: "string" },
      },
      required: ["experiment_id"],
      additionalProperties: true,
    },
    annotations: READ_ONLY,
    run: (a) => verifyPqaPayload(a, null).body as Json,
  },
  {
    name: "workspace_list_projects",
    title: "List OSIRIS workspace projects",
    description: "List projects in the OSIRIS workspace store with task counts. Read-only.",
    inputSchema: { type: "object", properties: { include_archived: { type: "boolean", default: false } }, additionalProperties: false },
    annotations: { ...READ_ONLY, openWorldHint: true },
    run: async (a, env) => {
      const why = workspaceReady(env)
      if (why) return { configured: false, reason: why, projects: [] }
      if (env.neon) return (await import("../neon/mission-session.ts")).missionMcp(env.ownerId!, undefined, a.include_archived === true)
      const arch = a.include_archived === true ? "" : "&archived=eq.false"
      const rows = await supabaseSelect(env, "osiris_projects", `select=id,name,description,archived,created_at,updated_at,osiris_tasks(count)&order=updated_at.desc&limit=100${arch}${ownerFilter(env)}`)
      return { configured: true, projects: rows }
    },
  },
  {
    name: "workspace_get_project",
    title: "Get an OSIRIS workspace project",
    description: "Get one workspace project with its tasks and council dispositions (decision, AIDEN verdict, receipt hash). Read-only.",
    inputSchema: { type: "object", properties: { project_id: { type: "string", description: "Project UUID from workspace_list_projects" } }, required: ["project_id"], additionalProperties: false },
    annotations: { ...READ_ONLY, openWorldHint: true },
    run: async (a, env) => {
      const why = workspaceReady(env)
      if (why) return { configured: false, reason: why }
      const id = str(a.project_id)
      if (!UUID.test(id)) throw new ToolInputError("project_id must be a UUID")
      if (env.neon) return (await import("../neon/mission-session.ts")).missionMcp(env.ownerId!, id)
      const [project] = await supabaseSelect(env, "osiris_projects", `select=id,name,description,archived,created_at,updated_at&id=eq.${id}${ownerFilter(env)}`)
      if (!project) return { configured: true, found: false }
      const tasks = await supabaseSelect(env, "osiris_tasks", `select=id,title,status,created_at,updated_at&project_id=eq.${id}&order=updated_at.desc&limit=200`)
      const dispositions = await supabaseSelect(env, "osiris_dispositions", `select=id,task_id,council_task_id,decision,reason,aiden_verdict,allow_cloud,receipt_kind,receipt_hash,objective_excerpt,executed,created_at&project_id=eq.${id}&order=created_at.desc&limit=100`)
      return { configured: true, found: true, project, tasks, dispositions }
    },
  },
]

class ToolInputError extends Error {}

function templateOrSource(a: Json): string {
  const tid = str(a.template_id)
  if (tid) {
    const t = QUANTUM_TEMPLATES.find((x) => x.id === tid)
    if (!t) throw new ToolInputError(`unknown template_id "${tid}"; call list_circuit_templates`)
    return t.source
  }
  const s = str(a.source)
  if (!s.trim()) throw new ToolInputError("provide source or template_id")
  return s
}

// ---------------------------------------------------------------- JSON-RPC

type RpcMsg = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } })
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result })

export async function handleRpc(msg: RpcMsg, env: McpEnv): Promise<Json | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcError(msg?.id, -32600, "Invalid Request")
  }
  const isNotification = msg.id === undefined || msg.id === null
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Json
  if (isNotification) return null

  switch (msg.method) {
    case "initialize": {
      const requested = str(params.protocolVersion)
      return rpcResult(msg.id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "OSIRIS Quantum Agent Lab tools. All quantum execution is classical simulation (SIMULATED, hardware=false); receipts are sealed only after independent re-verification. Workspace tools are read-only.",
      })
    }
    case "ping":
      return rpcResult(msg.id, {})
    case "tools/list":
      return rpcResult(msg.id, { tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) })
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name)
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${str(params.name)}`)
      const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}) as Json
      try {
        const out = await tool.run(args, env)
        const isError = out && typeof out === "object" && (out as Json).ok === false
        return rpcResult(msg.id, { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: Boolean(isError) })
      } catch (err) {
        const message = err instanceof ToolInputError ? err.message : err instanceof Error && /workspace store/.test(err.message) ? err.message : "internal error"
        return rpcResult(msg.id, { content: [{ type: "text", text: message }], isError: true })
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`)
  }
}

/** Handles one POST body (single message or batch). Returns null when only notifications were sent (HTTP 202). */
export async function handleBody(body: unknown, env: McpEnv): Promise<unknown | null> {
  if (Array.isArray(body)) {
    if (body.length === 0) return rpcError(null, -32600, "Invalid Request")
    const out = (await Promise.all(body.map((m) => handleRpc(m as RpcMsg, env)))).filter((x) => x !== null)
    return out.length ? out : null
  }
  return handleRpc(body as RpcMsg, env)
}

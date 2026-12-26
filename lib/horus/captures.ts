/** Private Studio project snapshots. Importing a document never dispatches a job. */
import { limitedJson } from "./limited-json.ts"
import type { workspaceClientForRequest } from "@/lib/osiris-hosted-workspace/session"

const TABLE = "horus_studio_projects"
const PROJECT_BYTES = 2 * 1024 * 1024
const REQUEST_BYTES = PROJECT_BYTES + 1024 // owner and revision envelope
const PAGE = 100
const MAX_REVISION = 2147483647
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const SHA256 = /^[a-f0-9]{64}$/
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}\.(?:py|dna|md|txt|json|qasm)$/
const utf8 = new TextEncoder()

function json(payload: unknown, status = 200) {
  return Response.json(payload, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie, Authorization",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

function fail(error: string, status: number) {
  return json({ error }, status)
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function validRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_REVISION
}

function safeValue(value: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (typeof value === "string") return !value.includes("\0") && value.isWellFormed()
  if (typeof value === "number") return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))
  if (Array.isArray(value)) return value.every((child) => safeValue(child, depth + 1))
  if (object(value)) {
    return Object.keys(value).every((key) =>
      !["__proto__", "prototype", "constructor"].includes(key)
      && safeValue(key) && safeValue(value[key], depth + 1))
  }
  return value === null || typeof value === "boolean"
}

export function isStudioProject(value: unknown): value is Record<string, unknown> & { id: string } {
  if (!object(value) || value.schema !== "horus.studio/1" || typeof value.id !== "string"
      || !UUID.test(value.id) || typeof value.title !== "string" || !value.title.trim()
      || value.title.length > 240 || typeof value.origin !== "string" || !value.origin.trim()
      || value.origin.length > 1024 || typeof value.source !== "string"
      || !value.source.trim() || utf8.encode(value.source).length > 300000 || !object(value.files)
      || !Array.isArray(value.messages)) return false

  // Older exports can omit active. If provided it must resolve within this snapshot.
  if (Object.hasOwn(value, "active") && value.active !== "source.txt"
      && (typeof value.active !== "string" || !Object.hasOwn(value.files, value.active))) return false
  // This is portable metadata, never evidence of execution or a verified distribution.
  if (Object.hasOwn(value, "reference")) {
    const ref = value.reference
    if (!object(ref) || typeof ref.original !== "string" || !SHA256.test(ref.original)
        || typeof ref.forSource !== "string" || !SHA256.test(ref.forSource)
        || !(object(ref.distribution) || Array.isArray(ref.distribution))) return false
  }

  const files = Object.entries(value.files)
  return files.length <= 128
    && files.every(([name, content]) => FILE.test(name) && !name.includes("..")
      && name.toLowerCase() !== "source.txt" && typeof content === "string")
    && value.messages.every((m) => object(m) && (m.role === "user" || m.role === "assistant")
      && typeof m.text === "string")
    && safeValue(value)
    && utf8.encode(JSON.stringify(value)).length <= PROJECT_BYTES
}

function permitsOrigin(request: Request) {
  const origin = request.headers.get("origin")
  const site = request.headers.get("sec-fetch-site")
  if (site && site !== "same-origin" && site !== "none") return false
  if (origin === null) return request.method === "GET" || request.headers.has("authorization")
  // Never infer a browser's origin from an untrusted X-Forwarded-Host.
  const url = new URL(request.url)
  const host = request.headers.get("host") ?? url.host
  const forwarded = request.headers.get("x-forwarded-host")
  return (!forwarded || forwarded === host) && origin === url.protocol + "//" + host
}

async function readEnvelope(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return fail("Expected application/json", 415)
  }
  try {
    const parsed = await limitedJson(request, REQUEST_BYTES)
    const fields = ["owner", "revision", request.method === "DELETE" ? "id" : "project"]
    if (!object(parsed) || Object.keys(parsed).length !== fields.length
        || !fields.every((field) => Object.hasOwn(parsed, field))) return fail("Invalid request fields", 400)
    return parsed
  } catch (error) {
    return error instanceof RangeError ? fail("Request too large", 413) : fail("Invalid UTF-8 or JSON", 400)
  }
}

type CaptureRow = { owner_id: string; id: string; revision: number; title: string; updated_at: string; project: unknown }
type Result<T> = { data: T | null; error?: { code?: string } | null }
export interface CaptureStore {
  owner: string
  get(id: string): Promise<Result<Pick<CaptureRow, "owner_id" | "project" | "revision">>>
  list(offset: number, limit: number): Promise<Result<Omit<CaptureRow, "project">[]>>
  remove(id: string, revision: number): Promise<Result<Pick<CaptureRow, "owner_id" | "id">>>
  save(project: Record<string, unknown> & { id: string }, revision: number): Promise<Result<Pick<CaptureRow, "owner_id" | "id" | "revision">>>
}

const unavailable = () => fail("Workspace unavailable", 503)
const unauthorized = () => fail("Sign in to use account memory", 401)

// Explicit rollback path. A rejected Neon session never reaches this adapter.
export function handleCaptureRequest(request: Request, clientFor: typeof workspaceClientForRequest) {
  return handleCaptureStore(request, async () => {
    const session = await clientFor(request, { writable: true })
    if (!session) return unavailable()
    const { supabase, bearerToken } = session
    // Malformed native credentials must never fall through to the browser cookie identity.
    if (request.headers.has("authorization") && !bearerToken) return unauthorized()
    const auth = bearerToken ? await supabase.auth.getUser(bearerToken) : await supabase.auth.getUser()
    const user = auth.data.user
    if (auth.error || !user || user.is_anonymous || typeof user.id !== "string" || !UUID.test(user.id)) {
      return unauthorized()
    }
    const owner = user.id
    const table = () => supabase.from(TABLE)
    return {
      owner,
      async get(id) {
        return table().select("owner_id,project,revision").eq("owner_id", owner).eq("id", id).maybeSingle()
      },
      async list(offset, limit) {
        return table().select("owner_id,id,title,revision,updated_at")
          .eq("owner_id", owner).order("updated_at", { ascending: false }).order("id")
          .range(offset, offset + limit - 1)
      },
      async remove(id, revision) {
        return table().delete().eq("owner_id", owner).eq("id", id).eq("revision", revision).select("owner_id,id").maybeSingle()
      },
      async save(project, revision) {
        const write = revision === 0
          ? table().insert({ id: project.id, project })
          : table().update({ project }).eq("owner_id", owner).eq("id", project.id).eq("revision", revision)
        return write.select("owner_id,id,revision").maybeSingle()
      },
    }
  })
}

export async function handleCaptureStore(request: Request, open: () => Promise<CaptureStore | Response>) {
  const conflict = () => fail("Project changed or removed. Reload before saving.", 409)
  try {
    if (!["GET", "POST", "DELETE"].includes(request.method)) return fail("Unknown method", 405)
    if (!permitsOrigin(request)) return fail("Origin denied", 403)
    const store = await open()
    if (store instanceof Response) return store
    const { owner } = store
    if (!UUID.test(owner)) return unauthorized()
    const query = new URL(request.url).searchParams
    if (request.method === "GET") {
      if (query.size > 1 || (query.size === 1 && !query.has("id") && !query.has("offset"))) {
        return fail("Expected one project id or offset", 400)
      }
      const id = query.get("id")
      if (id !== null) {
        if (!UUID.test(id)) return fail("Invalid project id", 400)
        const { data, error } = await store.get(id)
        if (error) return unavailable()
        if (!data || data.owner_id !== owner) return fail("Project unavailable", 404)
        if (!isStudioProject(data.project) || data.project.id !== id || !validRevision(data.revision)) {
          return fail("Invalid saved project", 422)
        }
        return json({ owner, project: data.project, revision: data.revision })
      }
      const start = query.get("offset") ?? "0"
      if (!/^\d{1,8}$/.test(start)) return fail("Invalid offset", 400)
      const offset = Number(start)
      const { data, error } = await store.list(offset, PAGE + 1)
      if (error || !Array.isArray(data) || data.some((row) => row.owner_id !== owner
          || typeof row.id !== "string" || !UUID.test(row.id) || !validRevision(row.revision)
          || typeof row.title !== "string" || !row.title.trim() || row.title.length > 240
          || typeof row.updated_at !== "string")) return unavailable()
      return json({
        owner,
        projects: data.slice(0, PAGE).map((row) => ({
          id: row.id, title: row.title, revision: row.revision, updatedAt: row.updated_at,
        })),
        nextOffset: data.length > PAGE ? offset + PAGE : null,
      })
    }

    if (query.size) return fail("Unexpected query parameters", 400)
    const body = await readEnvelope(request)
    if (body instanceof Response) return body
    // Binding protects an unsaved tab when a different user signs in on this browser.
    if (body.owner !== owner) return fail("Account changed. Reopen your workspace.", 403)
    const { revision, project, id } = body
    if (revision !== 0 && !validRevision(revision)) return fail("Invalid revision", 400)
    if (request.method === "DELETE") {
      if (!revision || typeof id !== "string" || !UUID.test(id)) return fail("Invalid deletion", 400)
      const { data, error } = await store.remove(id, revision)
      if (error) return unavailable()
      if (!data) return conflict()
      if (data.owner_id !== owner || data.id !== id) return unavailable()
      return json({ owner, id })
    }
    if (revision === MAX_REVISION) return fail("Revision limit reached. Save a new copy.", 409)
    if (!isStudioProject(project)) return fail("Invalid project or project exceeds limits", 422)
    // A single conditional mutation prevents a stale tab from overwriting a newer revision.
    // PostgreSQL assigns the owner from the session and advances revision in a trigger.
    const { data, error } = await store.save(project, revision)
    if (error) return error.code === "23505" ? conflict() : unavailable()
    if (!data) return conflict()
    if (data.owner_id !== owner || data.id !== project.id || data.revision !== revision + 1) return unavailable()
    return json({ owner, revision: data.revision })
  } catch {
    // No document content, credentials or database diagnostics in an exception response.
    return unavailable()
  }
}

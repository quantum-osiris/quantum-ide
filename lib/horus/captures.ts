/** Private Studio project snapshots. Importing a document never dispatches a job. */
import { limitedJson } from "./limited-json.ts"
import type { workspaceClientForRequest } from "@/lib/osiris-hosted-workspace/session"

const TABLE = "horus_studio_projects"
const PROJECT_BYTES = 2 * 1024 * 1024
const REQUEST_BYTES = PROJECT_BYTES + 1024 // owner and revision envelope
const PAGE = 100
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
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

function safeValue(value: unknown, depth = 0): boolean {
  if (depth > 32) return false
  if (typeof value === "string") return !value.includes("\0") && value.isWellFormed()
  if (typeof value === "number") return Number.isFinite(value)
  if (Array.isArray(value)) return value.every((child) => safeValue(child, depth + 1))
  if (object(value)) {
    return Object.keys(value).every((key) =>
      !["__proto__", "prototype", "constructor"].includes(key)
      && safeValue(key) && safeValue(value[key], depth + 1))
  }
  return true
}

export function isStudioProject(value: unknown): value is Record<string, unknown> & { id: string } {
  if (!object(value) || value.schema !== "horus.studio/1" || typeof value.id !== "string"
      || !UUID.test(value.id) || typeof value.title !== "string" || !value.title.trim()
      || value.title.length > 240 || typeof value.origin !== "string" || !value.origin.trim()
      || value.origin.length > 1024 || typeof value.source !== "string"
      || !value.source.trim() || utf8.encode(value.source).length > 300000 || !object(value.files)
      || !Array.isArray(value.messages)) return false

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
  if (!origin) return request.method === "GET" || request.headers.has("authorization")
  // Never infer a browser's origin from an untrusted X-Forwarded-Host.
  const url = new URL(request.url)
  return origin === url.protocol + "//" + (request.headers.get("host") || url.host)
}

async function readEnvelope(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return fail("Expected application/json", 415)
  }
  try {
    const parsed = await limitedJson(request, REQUEST_BYTES)
    return object(parsed) ? parsed : fail("Expected an object", 400)
  } catch (error) {
    return error instanceof RangeError ? fail("Request too large", 413) : fail("Invalid UTF-8 or JSON", 400)
  }
}

export async function handleCaptureRequest(request: Request, clientFor: typeof workspaceClientForRequest) {
  const unavailable = () => fail("Workspace unavailable", 503)
  const conflict = () => fail("Project changed or removed. Reload before saving.", 409)
  const unauthorized = () => fail("Sign in to use account memory", 401)
  try {
    if (!["GET", "POST", "DELETE"].includes(request.method)) return fail("Unknown method", 405)
    if (!permitsOrigin(request)) return fail("Origin denied", 403)

    const session = await clientFor(request, { writable: true })
    if (!session) return unavailable()
    const { supabase, bearerToken } = session
    // Malformed native credentials must never fall through to the browser cookie identity.
    if (request.headers.has("authorization") && !bearerToken) return unauthorized()
    const auth = bearerToken ? await supabase.auth.getUser(bearerToken) : await supabase.auth.getUser()
    const user = auth.data.user
    if (auth.error || !user || user.is_anonymous) return unauthorized()
    const owner = user.id
    const table = () => supabase.from(TABLE)
    if (request.method === "GET") {
      const query = new URL(request.url).searchParams
      const id = query.get("id")
      if (id !== null) {
        if (!UUID.test(id)) return fail("Invalid project id", 400)
        const { data, error } = await table().select("project,revision")
          .eq("owner_id", owner).eq("id", id).maybeSingle()
        if (error) return unavailable()
        if (!data) return fail("Project unavailable", 404)
        if (!isStudioProject(data.project) || data.project.id !== id) return fail("Invalid saved project", 422)
        return json({ owner, project: data.project, revision: data.revision })
      }
      const start = query.get("offset") ?? "0"
      if (!/^\d{1,8}$/.test(start)) return fail("Invalid offset", 400)
      const offset = Number(start)
      const { data, error } = await table().select("id,title,revision,updated_at")
        .eq("owner_id", owner).order("updated_at", { ascending: false }).order("id")
        .range(offset, offset + PAGE)
      if (error || !data) return unavailable()
      return json({
        owner,
        projects: data.slice(0, PAGE).map((row) => ({
          id: row.id, title: row.title, revision: row.revision, updatedAt: row.updated_at,
        })),
        nextOffset: data.length > PAGE ? offset + PAGE : null,
      })
    }

    const body = await readEnvelope(request)
    if (body instanceof Response) return body
    // Binding protects an unsaved tab when a different user signs in on this browser.
    if (body.owner !== owner) return fail("Account changed. Reopen your workspace.", 403)
    const { revision, project, id } = body
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0
        || revision > 2147483647) return fail("Invalid revision", 400)
    if (request.method === "DELETE") {
      if (!revision || typeof id !== "string" || !UUID.test(id)) return fail("Invalid deletion", 400)
      const { data, error } = await table().delete()
        .eq("owner_id", owner).eq("id", id).eq("revision", revision).select("id").maybeSingle()
      if (error) return unavailable()
      return data ? json({ owner, id }) : conflict()
    }
    if (!isStudioProject(project)) return fail("Invalid project or project exceeds limits", 422)
    // A single conditional mutation prevents a stale tab from overwriting a newer revision.
    // PostgreSQL assigns the owner from the user JWT and advances revision in a trigger.
    const write = revision === 0
      ? table().insert({ id: project.id, project })
      : table().update({ project }).eq("owner_id", owner).eq("id", project.id).eq("revision", revision)
    const { data, error } = await write.select("revision").maybeSingle()
    if (error) return error.code === "23505" ? conflict() : unavailable()
    if (!data) return conflict()
    return json({ owner, revision: data.revision })
  } catch {
    // No document content, credentials or database diagnostics in an exception response.
    return unavailable()
  }
}

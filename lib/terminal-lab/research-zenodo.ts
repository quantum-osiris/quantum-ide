import { createHash } from "node:crypto"
import { limitedJson } from "../horus/limited-json.ts"
import { exact, horusBody, horusError, horusJson, record, requireHorusOrigin } from "../neon/horus-access.ts"
import { StorageError } from "../neon/database.ts"
import { isExcludedResearchItem, sanitizeExternalText } from "../osiris/research-radar.ts"
import { DIGEST, DOI, MAX_DOWNLOAD, RECORD_TYPES, privateText, type PaperSource } from "./research.ts"

const records = "https://zenodo.org/api/records"
const idPattern = /^[1-9]\d{0,14}$/
const invalid = () => new StorageError("INVALID_RESEARCH_REQUEST", 400)
const unavailable = () => new StorageError("ZENODO_UNAVAILABLE", 502)

function clean(field: unknown, max: number) {
  if (typeof field !== "string" || privateText.test(field)) return ""
  return sanitizeExternalText(field, max).replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
}

function safeKey(key: unknown): key is string {
  return typeof key === "string" && key.length <= 200 && !!key.trim() && !/^\.{1,2}$/.test(key)
    && !/[\\/%?#\p{Cc}\p{Cf}]/u.test(key) && !privateText.test(key)
}

function source(raw: unknown): PaperSource | null {
  if (!record(raw) || !record(raw.metadata)) return null
  const m = raw.metadata
  const id = String(raw.id)
  const doi = raw.doi ?? m.doi
  const title = clean(m.title, 400)
  const summary = clean(m.description, 1100)
  if (!idPattern.test(id) || !title || typeof doi !== "string" || doi.length > 220 || !DOI.test(doi)
      || isExcludedResearchItem({ id: "zenodo:" + id, title, doi, summary: clean(m.description, 100_000) })) return null
  const type = record(m.resource_type) ? m.resource_type : {}
  const kind = clean(type.subtype ?? type.id ?? type.type, 64)
  const authors = (Array.isArray(m.creators) ? m.creators : []).flatMap(a => {
    if (!record(a)) return []
    return [clean(a.name ?? (record(a.person_or_org) && a.person_or_org.name), 120)].filter(Boolean)
  })
  // Avoid silently truncating a collaboration's author list.
  if (authors.length > 128) return null
  const files = (Array.isArray(raw.files) ? raw.files : []).flatMap(file => {
    if (!record(file) || !safeKey(file.key) || typeof file.size !== "number"
        || !Number.isSafeInteger(file.size) || file.size <= 0) return []
    const hash = /^sha-?256:([a-f0-9]{64})$/i.exec(String(file.checksum))
    return [{ key: file.key, size: file.size, sha256: hash?.[1].toLowerCase() ?? null }]
  })
  return { id, doi, title, authors, date: clean(m.publication_date, 20), summary, kind, files: files.slice(0, 64) }
}

async function upstream(path: string, signal: AbortSignal, send: typeof fetch, file = false) {
  const response = await send(records + path, {
    method: "GET", credentials: "omit", cache: "no-store", redirect: "error", signal,
    headers: { Accept: file ? "*/*" : "application/json", "User-Agent": "Quantum-Agent-Lab/1.0 (+https://www.quantumagentlab.com)" },
  })
  if (response.status !== 200 || response.redirected) {
    await response.body?.cancel()
    if (response.status === 404) throw new StorageError("ZENODO_NOT_FOUND", 404)
    if (response.status === 429) throw new StorageError("ZENODO_RATE_LIMITED", 429)
    throw unavailable()
  }
  return response
}

async function getRecord(id: string, signal: AbortSignal, send: typeof fetch) {
  const item = source(await limitedJson(await upstream("/" + id, signal, send), 2 * 1024 * 1024))
  if (!item || item.id !== id) throw new StorageError("RECORD_UNAVAILABLE", 422)
  return item
}

async function search(q: string, type: string, signal: AbortSignal, send: typeof fetch) {
  const term = q.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "")
  if (!term || term.length > 240 || privateText.test(term) || /\p{Cc}/u.test(term)) throw invalid()
  const doi = DOI.test(term) ? term : null
  const id = /^(?:(?:10\.5281\/zenodo\.|https:\/\/zenodo\.org\/records?\/))?([1-9]\d{0,14})\/?$/i.exec(term)?.[1]
  let found: (PaperSource | null)[]
  if (id) {
    found = [await getRecord(id, signal, send)]
  } else {
    const params = new URLSearchParams({ q: doi ? '"' + doi + '"' : term, size: "10", sort: "bestmatch" })
    if (type === "dataset") params.set("type", "dataset")
    if (type === "preprint") {
      params.set("type", "publication")
      params.set("subtype", "preprint")
    }
    const data = await limitedJson(await upstream("?" + params, signal, send), 3 * 1024 * 1024)
    if (!record(data) || !record(data.hits) || !Array.isArray(data.hits.hits)) throw unavailable()
    found = data.hits.hits.slice(0, 10).map(source)
  }
  return found.filter((r): r is PaperSource => !!r && (!doi || r.doi.toLowerCase() === doi.toLowerCase())
    && (type === "all" || r.kind === type || r.kind === "publication-" + type))
}

async function download(body: Record<string, unknown>, signal: AbortSignal, send: typeof fetch) {
  const { id, key, doi, expected } = body
  if (typeof id !== "string" || !idPattern.test(id) || !safeKey(key) || typeof doi !== "string" || !DOI.test(doi)
    || typeof expected !== "string" || (expected !== "" && !DIGEST.test(expected))) throw invalid()
  // Resolve the file again before fetching. Never follow a user or metadata supplied URL.
  const item = await getRecord(id, signal, send)
  const matches = item.files.filter(file => file.key === key)
  if (item.doi !== doi || matches.length !== 1) throw new StorageError("ARTIFACT_CHANGED", 409)
  const file = matches[0]
  if (file.size > MAX_DOWNLOAD) throw new StorageError("ARTIFACT_TOO_LARGE", 413)
  const response = await upstream('/' + id + '/files/' + encodeURIComponent(key) + '/content', signal, send, true)
  const reader = response.body?.getReader()
  if (!reader) throw unavailable()
  const bytes = new Uint8Array(file.size)
  let offset = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (offset + value.byteLength > file.size) throw new StorageError("ARTIFACT_CHANGED", 409)
      bytes.set(value, offset)
      offset += value.byteLength
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (offset !== bytes.length) throw new StorageError("ARTIFACT_CHANGED", 409)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  if ((file.sha256 && file.sha256 !== sha256) || (expected && expected.toLowerCase() !== sha256)) {
    throw new StorageError("CHECKSUM_MISMATCH", 422)
  }
  // Zenodo often exposes only MD5. Never promote an observed digest to a verified one.
  return new Response(bytes, { headers: {
    "Content-Type": "application/octet-stream", "Content-Disposition": "attachment",
    "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
    "X-Artifact-SHA256": sha256, "X-Verified-By": file.sha256 ? "zenodo" : expected ? "pinned" : "unverified",
  } })
}

export async function researchRequest(req: Request, authenticate: (req: Request) => Promise<unknown>, send: typeof fetch = fetch) {
  try {
    requireHorusOrigin(req)
    if (req.method !== "POST" || new URL(req.url).search) throw invalid()
    await authenticate(req)
    const body = await horusBody(req, 4096)
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(15_000)])
    try {
      if (body.action === "search" && exact(body, ["action", "query", "type"]) && typeof body.query === "string"
          && RECORD_TYPES.some(t => t === body.type)) {
        return horusJson({ records: await search(body.query, String(body.type), signal, send) })
      }
      if (body.action === "download" && exact(body, ["action", "id", "doi", "key", "expected"])) {
        return await download(body, signal, send)
      }
      throw invalid()
    } catch (error) {
      throw error instanceof StorageError ? error : unavailable()
    }
  } catch (error) { return horusError(error) }
}

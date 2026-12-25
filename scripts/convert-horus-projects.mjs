#!/usr/bin/env node
/**
 * Offline only. Pipe a JSON array of active public.projects rows plus neon_owner
 * into this process. Stdout is private: one JSON array of insertable
 * qal.horus_workspace_revisions rows, never SQL. No generated columns.
 * Verify the owner-to-membership mapping before import. On replay, require the
 * existing revision's project and entry hashes to match. Never overwrite it.
 */
import { GENESIS_PREV_HASH } from "../lib/osiris/evidence-ledger.ts"
import { jcsCanonicalize, jcsSha256Hex, parseJsonStrict } from "../lib/osiris/jcs.ts"
import { EXTENSION_FOR_LANGUAGE, projectFilename } from "../lib/osiris/language-files.ts"
import { revisionLinks } from "../lib/horus/revision-links.ts"
import { revisionContent } from "../lib/neon/horus-revisions.ts"

const maxBytes = 32 * 1024 * 1024
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const invalid = reason => { throw new ConversionError(reason) }
class ConversionError extends Error {}

function timestamp(value, field) {
  // Accept PostgREST and PostgreSQL timestamptz forms. Never infer a local zone.
  const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,6}))?(Z|[+-](\d\d)(?::?([0-5]\d))?)$/.exec(value)
  if (!match) invalid(field)
  const [, date, hours, minutes, seconds, fraction = "", zone, zh, zm = "00"] = match
  const day = new Date(date + "T00:00:00.000Z")
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date || date.startsWith("0000-")) invalid(field)
  if (zone !== "Z" && (Number(zh) > 14 || (zh === "14" && zm !== "00"))) invalid(field)
  const offset = zone === "Z" ? "Z" : zone[0] + zh + ":" + zm
  // The SQL constraint and revision envelope both require integer milliseconds.
  const ms = fraction.padEnd(3, "0").slice(0, 3)
  const utc = new Date(date + "T" + hours + ":" + minutes + ":" + seconds + "." + ms + offset).toISOString()
  if (utc.length !== 24 || utc.startsWith("0000-")) invalid(field)
  return utc
}

function filename(name, language) {
  const [stem, ext] = projectFilename(name, language).split(".")
  const safe = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(stem) ? "project_" + stem : stem
  return safe.slice(0, 120) + "." + ext
}

function requestKey(scope, id) {
  // UUIDv8, domain-separated by the migration and original identity. A changed
  // snapshot on replay must collide with the same key, never advance the head.
  const hash = jcsSha256Hex({ schema: "horus.supabase-project-import/1", ...scope, id })
  const variant = ((parseInt(hash[16], 16) & 3) | 8).toString(16)
  return [hash.slice(0, 8), hash.slice(8, 12), "8" + hash.slice(13, 16),
    variant + hash.slice(17, 20), hash.slice(20, 32)].join("-")
}

function convert(row, ids) {
  if (!row || typeof row !== "object" || Array.isArray(row)) invalid("row")
  for (const field of ["id", "neon_owner", "org_id", "workspace_id", ...(Object.hasOwn(row, "created_by") ? ["created_by"] : [])]) {
    if (typeof row[field] !== "string" || !uuid.test(row[field]) || /^0{8}(-0{4}){3}-0{12}$/.test(row[field])) invalid(field)
  }
  if (ids.has(row.id)) invalid("duplicate project")
  ids.add(row.id)
  if (Object.hasOwn(row, "archived") && row.archived !== false) invalid("archived")
  if (typeof row.language !== "string" || !Object.hasOwn(EXTENSION_FOR_LANGUAGE, row.language)) invalid("language")
  if (typeof row.name !== "string" || !row.name.trim() || row.name.length > 240 || [...row.name].length > 160) invalid("name")
  const source = row.source_code
  if (typeof source !== "string" || !source.trim() || source.includes("\0") || Buffer.byteLength(source) > 300000) invalid("source_code")
  const updatedAt = timestamp(row.updated_at, "updated_at")
  const scope = { owner: row.neon_owner, orgId: row.org_id, workspaceId: row.workspace_id }
  const active = filename(row.name, row.language)
  const files = { [active]: source }
  // Only copy known text fields. No execution, assistant messages, credentials,
  // receipt records or imported verification state are inferred from this data.
  const legacy = {}
  if (Object.hasOwn(row, "created_at")) {
    legacy.created_at = timestamp(row.created_at, "created_at")
    if (legacy.created_at > updatedAt) invalid("timestamp order")
  }
  for (const field of ["description", "zenodo_doi", "zenodo_environment", "zenodo_deposition_id", "compiled_qasm"]) {
    if (row[field] == null) continue
    if (typeof row[field] !== "string" || row[field].includes("\0")) invalid(field)
    if (field === "compiled_qasm") files["legacy-compiled.txt"] = row[field]
    else legacy[field] = row[field]
  }
  if (Object.keys(legacy).length) files["legacy.json"] = jcsCanonicalize(legacy)
  const { projectJcs, projectSha256 } = revisionContent({
    schema: "horus.studio/1", id: row.id, title: row.name, origin: "Supabase public.projects",
    source, files, active, messages: [],
  })
  const parsed = parseJsonStrict(projectJcs, { maxBytes: 2 * 1024 * 1024 })
  if (parsed.source !== source || parsed.files[parsed.active] !== source) invalid("source mismatch")
  const link = revisionLinks(scope, {
    id: row.id, revision: 1, updatedAt, projectSha256, previousEntrySha256: GENESIS_PREV_HASH,
    traceSha256: null, traceSequence: null, previousTraceEntrySha256: null,
  })
  return {
    owner_id: scope.owner, org_id: scope.orgId, workspace_id: scope.workspaceId, project_id: row.id,
    revision: 1, request_key: requestKey(scope, row.id), updated_at: updatedAt, title: row.name,
    project_jcs: projectJcs, project_sha256: projectSha256, entry_sha256: link.entrySha256,
    previous_entry_sha256: GENESIS_PREV_HASH, trace_jcs: null, trace_sha256: null, trace_sequence: null,
    trace_entry_sha256: null, previous_trace_entry_sha256: null,
  }
}

let index = -1
try {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > maxBytes) invalid("batch exceeds 32 MiB")
    chunks.push(chunk)
  }
  const input = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
  const rows = parseJsonStrict(input, { maxBytes })
  if (!Array.isArray(rows)) invalid("expected a JSON array")
  const ids = new Set()
  const results = rows.map((row, i) => {
    index = i
    return convert(row, ids)
  })
  // Emit only after every row has passed validation. Preserve caller order.
  process.stdout.write(JSON.stringify(results) + "\n")
} catch (error) {
  const reason = error instanceof ConversionError ? error.message : "invalid input or snapshot"
  process.stderr.write("HORUS conversion failed" + (index < 0 ? "" : " at row " + (index + 1)) + " (" + reason + ").\n")
  process.exitCode = 1
}

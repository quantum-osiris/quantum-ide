import { isStudioProject } from "../horus/captures.ts"
import { revisionLinks } from "../horus/revision-links.ts"
import { GENESIS_PREV_HASH } from "../osiris/evidence-ledger.ts"
import { jcsCanonicalize, parseJsonStrict } from "../osiris/jcs.ts"
import { sha256Hex } from "../quantum/engine.ts"
import { StorageError, type SqlClient } from "./database.ts"
import { exact, record, type HorusIdentity } from "./horus-access.ts"

const MAX_PROJECT = 2 * 1024 * 1024
const MAX_TRACE = 256 * 1024
export const MAX_REVISION = 2147483647
export const MAX_ENVELOPE = MAX_PROJECT + MAX_TRACE + 1024
const PAGE = 50

type Project = Record<string, unknown> & { id: string, title: string, files: Record<string, string> }
type Content = {
  project: Project, projectJcs: string, projectSha256: string,
  traceJcs: string | null, traceSha256: string | null,
}
type Row = {
  id: string, title: string, revision: number, updatedAt: Date, entrySha256: string,
  previousEntrySha256: string, projectSha256: string, traceSha256: string | null,
  traceSequence: number | null, traceEntrySha256: string | null, previousTraceEntrySha256: string | null,
}
type Scope = Pick<HorusIdentity, "owner" | "orgId" | "workspaceId">
const columns = `project_id as id,title,revision,updated_at as "updatedAt",entry_sha256 as "entrySha256",
  previous_entry_sha256 as "previousEntrySha256", project_sha256 as "projectSha256",
  trace_sha256 as "traceSha256",trace_sequence as "traceSequence",trace_entry_sha256 as "traceEntrySha256",
  previous_trace_entry_sha256 as "previousTraceEntrySha256"`
const table = "qal.horus_workspace_revisions"
const scope = "owner_id=$1 and org_id=$2 and workspace_id=$3"
const params = ({ owner, orgId, workspaceId }: Scope) => [owner, orgId, workspaceId]

function validProject(project: unknown): project is Project {
  if (!isStudioProject(project)) return false
  const fields = ["schema", "id", "title", "origin", "source", "files", "messages"]
  if (Object.hasOwn(project, "active")) fields.push("active")
  if (Object.hasOwn(project, "reference")) {
    fields.push("reference")
    if (!record(project.reference) || !exact(project.reference, ["original", "forSource", "distribution"])) return false
  }
  return exact(project, fields) && Array.isArray(project.messages)
    && project.messages.every(message => record(message) && exact(message, ["role", "text"]))
}

// Client observations are unsigned. Only a separate trusted recorder could
// attest to a physical run. A digest or a provider name is never such proof.
function validTrace(trace: unknown, project: Project) {
  if (!record(trace) || !exact(trace, ["evidence", "file", "sourceSha256", "shots", "counts", "seed", "noiseKey"])
      || typeof trace.evidence !== "string" || !["[SIM]", "[ASSERTED]", "[FIXTURE]"].includes(trace.evidence)
      || typeof trace.noiseKey !== "string"
      || !["ideal", "heron", "qccd"].includes(trace.noiseKey)
      || typeof trace.file !== "string" || trace.file !== project.active || !/\.(dna|qasm)$/.test(trace.file)
      || !Object.hasOwn(project.files, trace.file) || !project.files[trace.file].trim()
      || trace.sourceSha256 !== sha256Hex(project.files[trace.file])
      || typeof trace.shots !== "number" || !Number.isInteger(trace.shots) || trace.shots < 1 || trace.shots > 1_000_000
      || typeof trace.seed !== "number" || !Number.isInteger(trace.seed) || trace.seed < 0 || trace.seed > 0xffffffff
      || !record(trace.counts)) return false
  let total = 0
  let width = 0
  for (const [bits, count] of Object.entries(trace.counts)) {
    if (!/^[01]{1,128}$/.test(bits) || (width && width !== bits.length)
        || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return false
    width = bits.length
    total += count
    if (total > trace.shots) return false
  }
  return total === trace.shots
}

export function revisionContent(project: unknown, trace?: unknown): Content {
  if (!validProject(project)) throw new StorageError("INVALID_PROJECT", 422)
  if (trace != null && !validTrace(trace, project)) throw new StorageError("INVALID_TRACE", 422)
  const projectJcs = jcsCanonicalize(project)
  const traceJcs = trace == null ? null : jcsCanonicalize(trace)
  if (Buffer.byteLength(projectJcs) > MAX_PROJECT || (traceJcs && Buffer.byteLength(traceJcs) > MAX_TRACE)) {
    throw new StorageError("REQUEST_TOO_LARGE", 413)
  }
  return { project, projectJcs, projectSha256: sha256Hex(projectJcs),
    traceJcs, traceSha256: traceJcs ? sha256Hex(traceJcs) : null }
}

function links(scope: Scope, row: Omit<Row, "entrySha256" | "traceEntrySha256">) {
  return revisionLinks(scope, { ...row, updatedAt: row.updatedAt.toISOString() })
}

function checked(scope: Scope, row: Row) {
  const hashes = links(scope, row)
  if (row.traceEntrySha256 !== hashes.traceEntrySha256 || row.entrySha256 !== hashes.entrySha256) {
    throw new StorageError("INVALID_REVISION_CHAIN", 422)
  }
  return row
}

export async function listRevisions(tx: SqlClient, actor: Scope, offset: number, id?: string) {
  const history = id !== undefined
  const result = await tx.query<Row>(history
    ? `select ${columns} from ${table} where ${scope} and project_id=$5
       order by revision desc limit ${PAGE + 1} offset $4`
    : `select * from (select distinct on (project_id) ${columns} from ${table} where ${scope}
       order by project_id,revision desc) heads order by "updatedAt" desc,id limit ${PAGE + 1} offset $4`,
    [...params(actor), offset, ...(history ? [id] : [])])
  return {
    [history ? "revisions" : "projects"]: result.rows.slice(0, PAGE).map(row => checked(actor, row)),
    nextOffset: result.rows.length > PAGE ? offset + PAGE : null,
  }
}

export async function readRevision(tx: SqlClient, actor: Scope, id: string, revision?: number) {
  const { rows } = await tx.query<Row & { project_jcs: string, trace_jcs: string | null }>(
    `select ${columns}, project_jcs, trace_jcs from ${table} where ${scope} and project_id=$4
     and ($5::int is null or revision=$5) order by revision desc limit 1`,
    [...params(actor), id, revision ?? null])
  if (!rows.length) throw new StorageError("REVISION_NOT_FOUND", 404)
  const { project_jcs, trace_jcs, ...row } = rows[0]
  const project = parseJsonStrict(project_jcs, { maxBytes: MAX_PROJECT })
  const trace = trace_jcs === null ? null : parseJsonStrict(trace_jcs, { maxBytes: MAX_TRACE })
  const content = revisionContent(project, trace)
  if (content.project.id !== id || content.project.title !== row.title || project_jcs !== content.projectJcs
      || trace_jcs !== content.traceJcs || content.projectSha256 !== row.projectSha256 || content.traceSha256 !== row.traceSha256) {
    throw new StorageError("INVALID_SNAPSHOT", 422)
  }
  return { ...checked(actor, row), project, trace }
}

export async function saveRevision(tx: SqlClient, actor: Scope, expected: number, key: string, content: Content) {
  const { project, projectJcs, projectSha256, traceJcs, traceSha256 } = content
  const tenant = params(actor)
  const prefix = tenant.join("/") + "/"
  // Always take both locks in this order. Duplicate keys converge even on
  // different projects; different keys racing a stale revision cannot fork.
  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,4))", [prefix + key])
  const prior = (await tx.query<Row>(`select ${columns} from ${table} where ${scope} and request_key=$4`,
    [...tenant, key])).rows[0]
  if (prior) {
    if (prior.id !== project.id || prior.revision !== expected + 1
        || prior.projectSha256 !== projectSha256 || prior.traceSha256 !== traceSha256) {
      throw new StorageError("IDEMPOTENCY_CONFLICT", 409)
    }
    return checked(actor, prior)
  }

  await tx.query("select pg_advisory_xact_lock(hashtextextended($1,5))", [prefix + project.id])
  const latest = async (traceOnly: boolean) => {
    const row = (await tx.query<Row>(`select ${columns} from ${table} where ${scope} and project_id=$4
      ${traceOnly ? "and trace_sequence is not null" : ""} order by revision desc limit 1`,
      [...tenant, project.id])).rows[0]
    return row && checked(actor, row)
  }
  const head = await latest(false)
  if ((head?.revision ?? 0) !== expected) throw new StorageError("REVISION_CONFLICT", 409)
  const lastTrace = traceJcs && head ? (head.traceSha256 ? head : await latest(true)) : undefined
  const row = {
    id: project.id, title: project.title, revision: expected + 1, projectSha256, traceSha256, updatedAt: new Date(),
    previousEntrySha256: head?.entrySha256 ?? GENESIS_PREV_HASH,
    previousTraceEntrySha256: traceJcs ? lastTrace?.traceEntrySha256 ?? GENESIS_PREV_HASH : null,
    traceSequence: traceJcs ? (lastTrace?.traceSequence ?? 0) + 1 : null,
  }
  const hashes = links(actor, row)
  const inserted = await tx.query<Row>(
    `insert into ${table}
      (owner_id,org_id,workspace_id,project_id,revision,request_key,updated_at,title,
       project_jcs,project_sha256,entry_sha256,previous_entry_sha256,
       trace_jcs,trace_sha256,trace_sequence,trace_entry_sha256,previous_trace_entry_sha256)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning ${columns}`,
    [...tenant, row.id, row.revision, key, row.updatedAt, row.title, projectJcs, projectSha256, hashes.entrySha256,
      row.previousEntrySha256, traceJcs, traceSha256, row.traceSequence, hashes.traceEntrySha256, row.previousTraceEntrySha256])
  return checked(actor, inserted.rows[0])
}

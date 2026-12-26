import { createHash } from "node:crypto"
import { StorageError, transact, type Principal, type SqlClient } from "./database.ts"
import { appendAudit, neonOrganization, neonPrincipal, type AuditEntry } from "./orgs.ts"
import type { PublicProofRecord } from "../osiris/public-proof.ts"
import type { MarketplacePackageView, PublishPackageSchema } from "../osiris/marketplace.ts"

type Run = <T>(actor: Principal, op: (tx: SqlClient) => Promise<T>) => Promise<T>
const anonymous: Principal = { userId: "", memberships: {} }

export async function publicationActor(user: string, org: string, write = false, exec: Run = transact) {
  const actor = await neonPrincipal(user, org, write, exec)
  if ((await neonOrganization(actor, org, exec)).sso_enforced !== false) {
    throw new StorageError("SSO_REQUIRED", 403)
  }
  return actor
}

const proofColumns = `disposition_id,title,compiler_version,evidence_class,hardware,verified_status,
  input_sha256,output_sha256,verifier_signature,verifier_id,zenodo_doi,published_at`

function asProof(record: Record<string, unknown>): PublicProofRecord {
  return { ...record, published_at: (record.published_at instanceof Date
    ? record.published_at : new Date(String(record.published_at))).toISOString() } as PublicProofRecord
}

export async function publicProof(id: string, exec: Run = transact) {
  return exec(anonymous, async tx => {
    const row = (await tx.query(
      `select ${proofColumns} from qal.public_verification_proofs where disposition_id=$1`, [id],
    )).rows[0]
    return row ? asProof(row) : null
  })
}

export async function verification(actor: Principal, org: string, id: string, resolveLinks: boolean, exec: Run = transact) {
  const rows = await exec(actor, async tx => (await tx.query(
    `select v.id,v.verified_status,v.input_sha256,v.output_sha256,v.verifier_signature,v.verifier_id,v.verified_at,
      (v.hardware or v.evidence_class<>'SIMULATED' or
      (v.cli_run_id is not null and (r.id is null or r.hardware or r.evidence_class<>'SIMULATED'))) as hardware
      from qal.verified_dispositions v left join qal.cli_runs r on (r.org_id,r.id)=(v.org_id,v.cli_run_id)
      where v.org_id=$1 and (v.id=$2 or ($3::boolean and (v.cli_run_id=$2 or v.disposition_id=$2))) limit 2`,
    [org, id, resolveLinks],
  )).rows)
  if (rows.length > 1) throw new StorageError("AMBIGUOUS_VERIFICATION", 400)
  if (!rows[0]) return null
  const row = rows[0]
  row.verified_at = new Date(row.verified_at).toISOString()
  return row
}

export async function publishProof(
  actor: Principal, id: string,
  input: { orgId: string; title: string; compilerVersion: string; projectId?: string; zenodoDoi?: string },
  exec: Run = transact,
) {
  return exec(actor, async tx => {
    const row = (await tx.query(
      `insert into qal.public_verification_proofs
        (disposition_id,org_id,project_id,title,compiler_version,verified_status,
          input_sha256,output_sha256,verifier_signature,verifier_id,zenodo_doi,published_by)
        select id,org_id,$3,$4,$5,verified_status,input_sha256,output_sha256,
          verifier_signature,verifier_id,$6,qal.actor() from qal.verified_dispositions
        where org_id=$1 and id=$2 and not hardware and evidence_class='SIMULATED'
        on conflict(disposition_id) do nothing returning ${proofColumns}`,
      [input.orgId, id, input.projectId ?? null, input.title, input.compilerVersion, input.zenodoDoi ?? null],
    )).rows[0]
    if (!row) return null
    await appendAudit(tx, actor, input.orgId, {
      event_type: "proof.published", resource_type: "public_verification_proof",
      resource_id: id, governance_tier: 2, summary: `Published opt-in public proof for disposition ${id}`,
    })
    return asProof(row)
  })
}

export async function depositionProject(actor: Principal, org: string, id: string, exec: Run = transact) {
  return exec(actor, async tx => (await tx.query(
    `select id,name,language,source_code,compiled_qasm,revision from qal.projects
      where org_id=$1 and id=$2 and not archived and qal.publication_access(org_id,true)`, [org, id],
  )).rows[0])
}

export async function councilEvidence(actor: Principal, org: string, id: string, exec: Run = transact) {
  return exec(actor, async tx => (await tx.query(
    `select id,objective_sha256,receipt_hash from qal.osiris_dispositions where org_id=$1 and id=$2`, [org, id],
  )).rows[0])
}

interface Deposition {
  org_id: string; project_id: string; disposition_id: string | null; verified_disposition_id: string | null
  deposition_id: string; doi: string | null; environment: string; status: string
  record_url: string; manifest_sha256: string; uploaded_files: unknown
}

export async function saveDeposition(
  actor: Principal, d: Deposition, event: AuditEntry, revision: string, exec: Run = transact,
) {
  return exec(actor, async tx => {
    await tx.query(
      `insert into qal.zenodo_depositions (org_id,project_id,disposition_id,verified_disposition_id,
        deposition_id,doi,environment,status,record_url,manifest_sha256,uploaded_files,created_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,qal.actor())`,
      [d.org_id, d.project_id, d.disposition_id, d.verified_disposition_id, d.deposition_id, d.doi,
        d.environment, d.status, d.record_url, d.manifest_sha256, JSON.stringify(d.uploaded_files)],
    )
    // Never attach a DOI to newer work or erase a published DOI with a draft.
    if (d.doi && d.status === "published") {
      await tx.query(
        `update qal.projects set zenodo_doi=$4 where org_id=$1 and id=$2 and revision=$3 and not archived`,
        [d.org_id, d.project_id, revision, d.doi],
      )
    }
    await appendAudit(tx, actor, d.org_id, event)
  })
}

const packageColumns = `id,slug,name,description,category,language,difficulty,source_code,tags,
  visibility,zenodo_doi,verified_disposition_id,is_verified,fork_count`

export async function catalog(actor: Principal = anonymous, org?: string, exec: Run = transact) {
  return exec(actor, async tx => (await tx.query(
    `select ${packageColumns} from qal.marketplace_packages where visibility='public' or org_id=$1
      order by updated_at desc,id limit 100`, [org ?? null],
  )).rows)
}

export async function publishPackage(actor: Principal, input: ReturnType<typeof PublishPackageSchema.parse>, exec: Run = transact) {
  return exec(actor, async tx => {
    if (input.verifiedDispositionId) {
      const match = await tx.query(
        `select v.id from qal.verified_dispositions v left join qal.cli_runs r on (r.org_id,r.id)=(v.org_id,v.cli_run_id)
          where v.org_id=$1 and v.id=$2 and v.verified_status='VERIFIED' and not v.hardware and v.input_sha256=$3
            and (v.cli_run_id is null or (not r.hardware and r.evidence_class='SIMULATED'))`,
        [input.orgId, input.verifiedDispositionId, createHash("sha256").update(input.sourceCode).digest("hex")],
      )
      if (!match.rows.length) throw new StorageError("VERIFICATION_SOURCE_MISMATCH", 400)
    }
    const row = (await tx.query(
      `insert into qal.marketplace_packages (org_id,project_id,slug,name,description,category,language,
        difficulty,source_code,tags,visibility,zenodo_doi,verified_disposition_id,is_verified,created_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,qal.actor())
        on conflict (org_id,slug) do nothing returning ${packageColumns}`,
      [input.orgId, input.projectId ?? null, input.slug, input.name, input.description, input.category,
        input.language, input.difficulty, input.sourceCode, JSON.stringify(input.tags), input.visibility,
        input.zenodoDoi ?? null, input.verifiedDispositionId ?? null, Boolean(input.verifiedDispositionId)],
    )).rows[0]
    if (!row) return null
    await appendAudit(tx, actor, input.orgId, {
      event_type: "marketplace.package_published", resource_type: "marketplace_package",
      resource_id: row.id, governance_tier: input.visibility === "public" ? 2 : 1,
      summary: `Published ${input.visibility} package ${input.slug} (verified=${row.is_verified})`,
    })
    return row
  })
}

export async function forkPackage(
  actor: Principal, input: { orgId: string; workspaceId: string; packageId: string; newName?: string },
  builtin?: MarketplacePackageView, exec: Run = transact,
) {
  return exec(actor, async tx => {
    const target = builtin ?? (await tx.query(
      `select ${packageColumns} from qal.marketplace_packages
        where id=$1 and (org_id=$2 or visibility='public')`, [input.packageId, input.orgId],
    )).rows[0]
    if (!target) throw new StorageError("PACKAGE_NOT_FOUND", 404)
    const projectName = (input.newName ?? `${target.name} (Fork)`).slice(0, 160)
    const project = (await tx.query(
      `insert into qal.projects (org_id,workspace_id,name,description,language,source_code,created_by)
        select w.org_id,w.id,$3,$4,$5,$6,qal.actor() from qal.workspaces w
        join qal.horus_memberships m on (m.org_id,m.workspace_id)=(w.org_id,w.id)
        where w.org_id=$1 and w.id=$2 and m.user_id=qal.actor()
          and m.role in ('owner','admin','operator','member') and qal.publication_access(w.org_id,true)
        returning id,org_id,workspace_id,name,language,created_at`,
      [input.orgId, input.workspaceId, projectName, target.description, target.language, target.source_code],
    )).rows[0]
    if (!project) throw new StorageError("FORBIDDEN", 403)
    const ext = target.language === "openqasm3" ? "qasm" : target.language === "python" ? "py" : "dna"
    const name = `${target.slug}-${project.id}.${ext}`
    const sourceSha256 = createHash("sha256").update(target.source_code).digest("hex")
    await tx.query(
      `insert into qal.workspace_sync_blobs
        (org_id,workspace_id,file_path,content_sha256,storage_object_path,updated_by)
        values ($1,$2,$3,$4,$5,qal.actor())`,
      [input.orgId, input.workspaceId, name, sourceSha256, `inline://projects/${project.id}/${name}`],
    )
    const forkCount = builtin ? builtin.fork_count : (await tx.query(
      "update qal.marketplace_packages set fork_count=fork_count+1 where id=$1 returning fork_count", [target.id],
    )).rows[0]?.fork_count
    if (forkCount === undefined) throw new StorageError("FORK_COUNT_UNAVAILABLE")
    return { ok: true, project, forkCount, sourceSha256, editorUrl: "/" }
  })
}

export async function listMemory(actor: Principal, org: string, exec: Run = transact) {
  return exec(actor, async tx => (await tx.query(
    `select id,source_kind,source_ref,content_excerpt,content_sha256,metadata,updated_at
      from qal.workspace_embeddings where org_id=$1 order by updated_at desc,id limit 50`, [org],
  )).rows)
}

function vector(values: number[]) {
  const result = values.map(Math.fround)
  if (result.length !== 1536 || !result.every(Number.isFinite) || !result.some(v => v !== 0)) {
    throw new StorageError("INVALID_VECTOR", 400)
  }
  return result
}

export async function matchMemory(
  actor: Principal, input: { orgId: string; queryEmbedding: number[]; minSimilarity: number; matchCount: number },
  exec: Run = transact,
) {
  const query = vector(input.queryEmbedding)
  // Exact cosine similarity over float32 inputs. No model call or extension install.
  return exec(actor, async tx => (await tx.query(
    `select e.id,e.source_kind,e.source_ref,e.content_excerpt,e.metadata,s.similarity
      from qal.workspace_embeddings e cross join lateral (
        select sum(a::float8*b) / nullif(sqrt(sum(a::float8*a)*sum(b::float8*b)),0) as similarity
          from unnest(e.embedding,$2::real[]) as terms(a,b)
      ) s where e.org_id=$1 and s.similarity >= $3 order by s.similarity desc,e.id limit $4`,
    [input.orgId, query, input.minSimilarity, input.matchCount],
  )).rows)
}

interface MemoryInput {
  orgId: string; projectId?: string; workspaceId?: string; sourceKind: string; sourceRef: string
  contentExcerpt: string; embedding: number[]; metadata: Record<string, unknown>
}

export async function indexMemory(actor: Principal, input: MemoryInput, exec: Run = transact) {
  const embedding = vector(input.embedding)
  return exec(actor, async tx => {
    const row = (await tx.query(
      `insert into qal.workspace_embeddings (org_id,workspace_id,project_id,source_kind,source_ref,
        content_excerpt,content_sha256,embedding,metadata,created_by)
        select $1,$2,$3,$4,$5,$6,$7,$8::real[],$9::jsonb,qal.actor()
        where ($2::uuid is null or exists (select 1 from qal.horus_memberships h
          where h.user_id=qal.actor() and h.org_id=$1 and h.workspace_id=$2 and h.role<>'viewer'))
          and ($3::uuid is null or exists (select 1 from qal.projects p where p.org_id=$1 and p.id=$3
            and not p.archived and ($2 is null or p.workspace_id=$2)))
        on conflict(org_id,source_kind,source_ref) do update set
          workspace_id=excluded.workspace_id,project_id=excluded.project_id,content_excerpt=excluded.content_excerpt,
          content_sha256=excluded.content_sha256,embedding=excluded.embedding,metadata=excluded.metadata,updated_at=now()
        returning id,source_kind,source_ref,content_sha256,updated_at`,
      [input.orgId, input.workspaceId ?? null, input.projectId ?? null, input.sourceKind, input.sourceRef,
        input.contentExcerpt, createHash("sha256").update(input.contentExcerpt).digest("hex"),
        embedding, JSON.stringify(input.metadata)],
    )).rows[0]
    if (!row) throw new StorageError("FORBIDDEN", 403)
    return row
  })
}

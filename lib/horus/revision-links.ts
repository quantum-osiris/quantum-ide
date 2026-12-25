import { jcsSha256Hex } from "../osiris/jcs.ts"

type Scope = { owner: string; orgId: string; workspaceId: string }
type LinkFields = {
  id: string
  revision: number
  projectSha256: string
  previousEntrySha256: string
  updatedAt: string
  traceSha256: string | null
  traceSequence: number | null
  previousTraceEntrySha256: string | null
}

// The server and browser commit to the same RFC 8785 field set and ISO timestamp.
// These links detect corruption. They do not establish a physical run or a signature.
export function revisionLinks({ owner, orgId, workspaceId }: Scope, row: LinkFields) {
  const { id, revision, projectSha256, traceSha256, traceSequence, previousTraceEntrySha256 } = row
  const common = { id, revision, owner, orgId, workspaceId, projectSha256 }
  const traceEntrySha256 = traceSha256 === null ? null : jcsSha256Hex({
    schema: "horus.workspace-trace/1", ...common, sequence: traceSequence, previousTraceEntrySha256, traceSha256,
  })
  const entrySha256 = jcsSha256Hex({
    schema: "horus.workspace-revision/1", ...common,
    previousEntrySha256: row.previousEntrySha256, traceEntrySha256, updatedAt: row.updatedAt,
  })
  return { traceEntrySha256, entrySha256 }
}

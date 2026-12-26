import { StorageError } from "@/lib/neon/database"
import { horusJson, uuid } from "@/lib/neon/horus-access"
import { identityBackend } from "@/lib/neon/identity"
import { service, serviceRequest } from "@/lib/neon/services"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Native local runs are persisted atomically. Never fabricate progress, an
// exit code, or a hardware receipt while the requested row is absent.
export async function GET(request: Request) {
  if (identityBackend() !== "neon") return horusJson({ error: "UNAVAILABLE" }, 404)
  return serviceRequest(request, async auth => {
    if (auth.via !== "neon" || process.env.FF_NEON_WRITE !== "1") throw new StorageError("NEON_CLI_DISABLED")
    const params = new URL(request.url).searchParams
    const orgId = params.get("orgId")
    const runId = params.get("runId")
    if (params.size !== 2 || !uuid(orgId) || !uuid(runId)) throw new StorageError("INVALID_SCOPE", 400)
    const run = await service(auth.user.id, orgId, "member", async tx =>
      (await tx.query(
        `select r.id,r.org_id,r.stdout_excerpt,r.stderr_excerpt,r.exit_code,r.duration_ms,
                r.artifact_sha256,r.evidence_class,r.hardware
           from qal.cli_runs r
           join qal.horus_memberships h on (h.org_id,h.workspace_id,h.user_id)=(r.org_id,r.workspace_id,r.actor_id)
           join qal.workspaces w on (w.org_id,w.id)=(r.org_id,r.workspace_id)
          where r.org_id=$1 and r.id=$2 and r.actor_id=qal.actor()`, [orgId, runId],
      )).rows[0],
    )
    return horusJson({ run: run ?? null })
  })
}

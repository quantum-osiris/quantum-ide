import type { CloudProjectItem } from "./workbench-catalog"

type Circuit = Pick<CloudProjectItem, "language" | "sourceCode">
type Change =
  | { method: "POST"; body: Circuit & { orgId?: string; workspaceId?: string; name: string; description: string } }
  | { method: "PATCH"; body: Circuit & { orgId?: string; workspaceId?: string; projectId: string; expectedRevision?: number } }

type WriteResult =
  | { ok: true; project: CloudProjectItem; compatibilitySync?: "pending" | "complete" }
  | { ok: false; conflict: boolean; error: string }

function validRevision(value: number | undefined) {
  // The original Supabase API omits revision. Never downgrade an invalid value to an unguarded PATCH.
  return value === undefined || (Number.isSafeInteger(value) && value > 0)
}

/** Each invocation is one user action. Never automatically retry a conflicting or ambiguous save. */
export async function writeCloudProject(change: Change, transport: typeof fetch = fetch): Promise<WriteResult> {
  const expected = change.method === "PATCH" ? change.body.expectedRevision : undefined
  if (!validRevision(expected)) {
    return { ok: false, conflict: true, error: "Invalid project revision. Edits kept." }
  }
  try {
    const response = await transport("/api/osiris/projects", {
      method: change.method,
      headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
      cache: "no-store",
      body: JSON.stringify(change.body),
    })
    if (response.status === 409) {
      return { ok: false, conflict: true, error: "Save conflict. Your edits are still in the editor." }
    }
    if (!response.ok) return { ok: false, conflict: false, error: "Could not save this circuit. Edits kept." }
    const data = await response.json()
    const project = data?.project
    if (data?.ok && project?.id && typeof project.name === "string" &&
      project.sourceCode === change.body.sourceCode && project.language === change.body.language &&
      validRevision(project.revision) && (expected === undefined || project.revision > expected) &&
      (change.method === "POST" || project.id === change.body.projectId)) {
      return { ok: true, project, compatibilitySync: data.compatibilitySync }
    }
  } catch {
    // The write may have committed. A second POST could create a duplicate.
  }
  return { ok: false, conflict: false, error: "Save unconfirmed. Check the workspace before retrying." }
}

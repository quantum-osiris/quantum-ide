/**
 * Input identity for worker runs: freeze the saved project revision at submission time.
 *
 * The bytes sent to the worker are exactly projects.source_code as read (under the caller's RLS) when the run
 * was submitted; later edits cannot change a submitted run. The worker recomputes the SHA-256 and refuses on
 * mismatch. There is no fallback to worker-local files, templates or other projects.
 *
 * Erasable TypeScript only (no server-only import) so `node --test` can import it directly.
 */
import crypto from "node:crypto"
import type { WorkerInput } from "./cli-contracts.ts"
import { extensionForLanguage } from "./language-files.ts"

export const MAX_INPUT_BYTES = 64 * 1024

export interface SavedProjectRow {
  id: string
  org_id: string
  workspace_id: string
  source_code: string | null
  archived?: boolean | null
  language?: string | null
}

export type FreezeResult =
  | { ok: true; input: WorkerInput; projectId: string }
  | { ok: false; status: number; errorCode: "INPUT_NOT_FOUND" | "INPUT_EMPTY" | "INPUT_TOO_LARGE" | "INPUT_WORKSPACE_MISMATCH" | "INPUT_FILENAME_MISMATCH"; error: string }

export const sha256Utf8 = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex")

export function freezeProjectInput(
  row: SavedProjectRow | null | undefined,
  want: { orgId: string; workspaceId: string; file: string },
): FreezeResult {
  if (!row || row.archived) {
    return { ok: false, status: 404, errorCode: "INPUT_NOT_FOUND", error: "The saved project was not found in this workspace. Nothing was run." }
  }
  if (row.org_id !== want.orgId || row.workspace_id !== want.workspaceId) {
    return { ok: false, status: 403, errorCode: "INPUT_WORKSPACE_MISMATCH", error: "The project belongs to a different workspace. Nothing was run." }
  }
  // The execution file name (argv and delivered path) must agree with the language the project was saved as.
  if (row.language) {
    const ext = extensionForLanguage(row.language)
    if (!want.file.toLowerCase().endsWith(`.${ext}`)) {
      return {
        ok: false,
        status: 422,
        errorCode: "INPUT_FILENAME_MISMATCH",
        error: `The file name ${want.file} does not match the saved project's language (${row.language} runs as .${ext}). Reload the project and run again. Nothing was run.`,
      }
    }
  }
  const content = row.source_code ?? ""
  if (!content.trim()) {
    return { ok: false, status: 422, errorCode: "INPUT_EMPTY", error: "The saved project has no source. Save the circuit first. Nothing was run." }
  }
  if (Buffer.byteLength(content, "utf8") > MAX_INPUT_BYTES) {
    return { ok: false, status: 413, errorCode: "INPUT_TOO_LARGE", error: `Saved source exceeds ${MAX_INPUT_BYTES} bytes. Nothing was run.` }
  }
  return { ok: true, projectId: row.id, input: { path: want.file, sha256: sha256Utf8(content), content } }
}

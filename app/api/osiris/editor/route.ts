import { validPath } from "@/lib/osiris/editor-model"
import { verifyLocalRequest } from "@/lib/osiris/workbench"
import { clearSession, currentUser, EditorError, editorError, osiris, osirisAsUser, readEditorJSON, sessionOf, storeSession } from "@/lib/osiris/editor-server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300
const NO_STORE = { "Cache-Control": "no-store" }
const ok = (body: Record<string, unknown>) => Response.json({ ok: true, ...body }, { headers: NO_STORE })

const str = (v: unknown, max: number): string => {
  if (typeof v !== "string" || v.length > max) throw new EditorError(400, "INVALID_INPUT", "A required text field is missing or too long.")
  return v
}
const workspacePath = (v: unknown): string => {
  const path = str(v, 200)
  if (!validPath(path)) throw new EditorError(400, "INVALID_PATH", "File path must be a relative workspace path without '..' segments.")
  return path
}
const int = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isInteger(v) ? v : fallback)

/**
 * The DNA-Lang editor's only server route. Every action is forwarded to the local OSIRIS service
 * (IDE API 1.3.0); this server compiles nothing, simulates nothing, calls no model and holds no
 * database or provider key. Loopback only, and disabled on a public deployment (lib/osiris/workbench.ts).
 *
 * GET: what the connected OSIRIS service supports, and who is signed in.
 */
export async function GET(req: Request) {
  try {
    verifyLocalRequest(req)
    const info = await osiris("dnalangInfo")
    const user = await currentUser()
    return ok({ info, user })
  } catch (error) { return editorError(error) }
}

export async function POST(req: Request) {
  try {
    const body = await readEditorJSON(req)
    const action = typeof body.action === "string" ? body.action : ""
    switch (action) {
      // ── sign-in: email one-time code ──
      case "auth.request":
        return ok({ result: await osiris("authRequestCode", { email: str(body.email, 320) }) })
      case "auth.verify": {
        const session = sessionOf(await osiris("authVerify", { email: str(body.email, 320), code: str(body.code, 12) }))
        await storeSession(session)
        return ok({ user: session.user })       // the tokens stay in httpOnly cookies
      }
      case "auth.signout": {
        try { await osirisAsUser("authSignout", {}) } catch { /* the local session is cleared either way */ }
        await clearSession()
        return ok({ signedOut: true })
      }
      // ── the signed-in user's projects and files ──
      case "projects.list":
        return ok(await osirisAsUser("filesProjects", {}))
      case "projects.create":
        return ok(await osirisAsUser("filesProjects", { name: str(body.name, 200) }))
      case "files.list":
        return ok(await osirisAsUser("filesList", { project_id: str(body.project_id, 64) }))
      case "files.open":
        return ok(await osirisAsUser("filesOpen", { file_id: str(body.file_id, 64) }))
      case "files.create":
        return ok(await osirisAsUser("filesCreate", { project_id: str(body.project_id, 64), path: workspacePath(body.path), content: str(body.content ?? "", 70_000) }))
      case "files.save":
        return ok(await osirisAsUser("filesSave", { file_id: str(body.file_id, 64), base_revision: int(body.base_revision, 0), content: str(body.content, 70_000) }))
      case "files.rename":
        return ok(await osirisAsUser("filesRename", { file_id: str(body.file_id, 64), base_revision: int(body.base_revision, 0), path: workspacePath(body.path) }))
      case "files.delete":
        return ok(await osirisAsUser("filesDelete", { file_id: str(body.file_id, 64) }))
      // ── compiler and simulator ──
      case "compile":
        return ok({ result: await osiris("compile", { source: str(body.source, 70_000) }) })
      case "run.file":       // a stored revision, read by OSIRIS itself; no source text is sent
        return ok({ result: await osirisAsUser("filesRun", { file_id: str(body.file_id, 64), revision: int(body.revision, 0), shots: int(body.shots, 2000), seed: int(body.seed, 1234) }, 120_000) })
      case "run.scratch":    // unsaved text: bound to its digest only
        return ok({ result: await osiris("execute", { source: str(body.source, 70_000), shots: int(body.shots, 2000), seed: int(body.seed, 1234) }, 120_000) })
      case "notebook.run":   // one cell of a stored notebook revision, read by OSIRIS itself
        return ok({ result: await osirisAsUser("notebookRun", { file_id: str(body.file_id, 64), revision: int(body.revision, 0), cell_id: str(body.cell_id, 40), shots: int(body.shots, 2000), seed: int(body.seed, 1234) }, 120_000) })
      case "runs.list":
        return ok(await osirisAsUser("filesRuns", { file_id: str(body.file_id, 64) }))
      // ── assistance: text and a proposal only; nothing is applied or run ──
      case "assist":
        return ok({ result: await osiris("assist", {
          action: str(body.assist_action, 40), source: str(body.source ?? "", 16_000),
          ...(typeof body.selection === "string" ? { selection: body.selection.slice(0, 2000) } : {}),
          ...(typeof body.diagnostic === "string" ? { diagnostic: body.diagnostic.slice(0, 2000) } : {}),
          ...(typeof body.instruction === "string" ? { instruction: body.instruction.slice(0, 2000) } : {}),
          allow_cloud: body.allow_cloud === true,      // only a literal true lets OSIRIS use a cloud model
        }, 300_000) })
      default:
        throw new EditorError(400, "UNKNOWN_ACTION", "Unknown editor action.")
    }
  } catch (error) { return editorError(error) }
}

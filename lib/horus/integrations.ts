import { z } from "zod"
import { createHash } from "node:crypto"
import { StorageError } from "../neon/database.ts"
import { horusBody, horusError, horusJson, requireHorusOrigin, type HorusIdentity } from "../neon/horus-access.ts"
import { jcsCanonicalize } from "../osiris/jcs.ts"
import { artifact, digest } from "./artifact.ts"
import { limitedJson } from "./limited-json.ts"
import { createToolRegistry } from "./tools.ts"

const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const fileId = z.string().regex(/^[A-Za-z0-9_-]{5,150}$/)
const envelope = z.object({ tool: z.enum(["vercel-list", "drive-list", "drive-read", "drive-create"]), input: z.record(z.unknown()) }).strict()
const empty = z.object({}).strict()
const read = z.object({ scope: digest, id: fileId, sha: digest }).strict()
const create = z.object({ scope: digest, artifact, confirm: digest }).strict()
const invalid = () => new StorageError("INVALID_TOOL_INPUT", 400)
const denied = () => new StorageError("FORBIDDEN", 403)
const unavailable = () => new StorageError("INTEGRATION_UNAVAILABLE", 503)
const providerError = () => new StorageError("INTEGRATION_REQUEST_FAILED", 502)
type Env = Record<string, string | undefined>
const drive = "https://www.googleapis.com/drive/v3/files"
const requestOptions = { redirect: "error", cache: "no-store" } as const
const meta = z.object({
  id: fileId, name: z.string().max(180), createdTime: z.string().datetime(),
  appProperties: z.object({ sha: digest, scope: digest }), parents: z.array(fileId),
  mimeType: z.literal("application/json"), trashed: z.literal(false),
})
const fields = "id,name,createdTime,parents,appProperties,mimeType,trashed"

// Credentials are never accepted from the model, stored in a snapshot, or passed to a user-selected URL.
export async function integrationRequest(
  request: Request, authenticate: (request: Request) => Promise<HorusIdentity>,
  env: Env, transport: typeof fetch = fetch,
) {
  try {
    requireHorusOrigin(request)
    const { tool, input } = envelope.parse(await horusBody(request, 1900000))
    const user = await authenticate(request)
    if (user.orgId !== env.HORUS_INTEGRATION_ORG_ID || user.workspaceId !== env.HORUS_INTEGRATION_WORKSPACE_ID ||
        user.owner !== env.HORUS_INTEGRATION_OWNER_ID || !["admin", "owner"].includes(user.role)) throw denied()

    const tools = createToolRegistry<Promise<unknown>>(env.HORUS_DRIVE_UPLOAD === "1" ? ["read", "export"] : ["read"])
    const folder = env.HORUS_DRIVE_FOLDER_ID
    const scope = hash(jcsCanonicalize([user.owner, user.orgId, user.workspaceId, folder ?? null]))
    const external = async (url: string, token?: string, init: RequestInit = {}) => {
      if (!token || !/^[!-~]{8,8192}$/.test(token)) throw unavailable()
      try {
        const response = await transport(url, {
          ...init, ...requestOptions, signal: AbortSignal.timeout(12000),
          headers: { ...init.headers, Authorization: "Bearer " + token },
        })
        if (!response.ok) throw providerError()
        return await limitedJson(response, 2000000)
      } catch { throw providerError() }
    }
    tools.register({ name: "vercel-list", label: "Inspect deployments", permission: "read" }, empty, async () => {
      const projectId = env.HORUS_VERCEL_PROJECT_ID, teamId = env.HORUS_VERCEL_TEAM_ID
      if (!projectId?.match(/^prj_[a-zA-Z0-9]+$/) || !teamId?.match(/^team_[a-zA-Z0-9]+$/)) throw unavailable()
      const url = "https://api.vercel.com/v6/deployments?" + new URLSearchParams({ projectId, teamId, limit: "12" })
      const result = z.object({ deployments: z.array(z.object({
        uid: fileId, projectId: z.literal(projectId), created: z.number().int().nonnegative().max(8640000000000000),
        state: z.enum(["BUILDING", "ERROR", "INITIALIZING", "QUEUED", "READY", "CANCELED"]),
        target: z.string().nullable().optional(),
        meta: z.object({ githubCommitSha: z.string().regex(/^[a-f0-9]{40,64}$/).optional() }).optional(),
      })).max(12) }).safeParse(await external(url, env.HORUS_VERCEL_TOKEN))
      if (!result.success) throw providerError()
      return { entries: result.data.deployments.map(d => ({
        id: d.uid, title: d.target === "production" ? "Production" : d.target && d.target !== "preview" ? "Custom" : "Preview",
        detail: d.state, sha: d.meta?.githubCommitSha ?? "", created: new Date(d.created).toISOString(),
      })) }
    })

    const api = (url: string, init?: RequestInit) => {
      if (!fileId.safeParse(folder).success) throw unavailable()
      return external(url, env.HORUS_DRIVE_ACCESS_TOKEN, init)
    }
    function bound(item: z.infer<typeof meta>) {
      return item.parents.length === 1 && item.parents[0] === folder && item.appProperties.scope === scope
    }
    tools.register({ name: "drive-list", label: "List research snapshots", permission: "read" }, empty, async () => {
      const q = `'${folder}' in parents and trashed = false and mimeType = 'application/json' and appProperties has { key='scope' and value='${scope}' }`
      const params = new URLSearchParams({ q, orderBy: "createdTime desc", pageSize: "20", fields: "files(" + fields + ")" })
      const result = z.object({ files: z.array(meta).max(20) }).safeParse(await api(drive + "?" + params))
      if (!result.success) throw providerError()
      return { scope, upload: env.HORUS_DRIVE_UPLOAD === "1", entries: result.data.files.filter(bound).map(d => ({
        id: d.id, title: d.name, detail: "[ASSERTED] Drive copy", sha: d.appProperties.sha, created: d.createdTime,
      })) }
    })
    tools.register({ name: "drive-read", label: "Read snapshot", permission: "read" }, read, async args => {
      if (args.scope !== scope) throw denied()
      const url = drive + "/" + args.id
      const info = meta.safeParse(await api(url + "?fields=" + fields))
      if (!info.success || info.data.id !== args.id || !bound(info.data) || info.data.appProperties.sha !== args.sha) throw denied()
      const item = artifact.safeParse(await api(url + "?alt=media"))
      if (!item.success || item.data.sha !== args.sha || hash(item.data.source) !== args.sha) throw providerError()
      return { artifact: item.data }
    })
    tools.register({ name: "drive-create", label: "Create a new Drive snapshot", permission: "export" }, create, async args => {
      if (args.scope !== scope) throw denied()
      const { source, sha, filename } = args.artifact
      if (hash(source) !== sha || args.confirm !== sha) throw invalid()
      const metadata = { name: filename + "." + sha.slice(0, 12) + ".horus-artifact.json",
        parents: [folder], mimeType: "application/json", appProperties: { sha, scope } }
      const part = "--horus-snapshot\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
      const body = part + JSON.stringify(metadata) + "\r\n" + part + jcsCanonicalize(args.artifact) + "\r\n--horus-snapshot--\r\n"
      const result = await api("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", {
        method: "POST", headers: { "Content-Type": "multipart/related; boundary=horus-snapshot" }, body,
      })
      if (!z.object({ id: fileId }).safeParse(result).success) throw providerError()
      return { saved: true, sha }
    })
    if (!tools.list().some(t => t.name === tool)) throw denied()
    return horusJson(await tools.invoke(tool, input))
  } catch (error) {
    return horusError(error instanceof z.ZodError ? invalid() : error)
  }
}

import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { z } from "zod"
import { createToolRegistry, workspaceCommands } from "../lib/horus/tools.ts"
import { evidenceForTurn, describeDocument } from "../lib/horus/analysis.ts"
import { integrationRequest } from "../lib/horus/integrations.ts"

const origin = "https://lab.example"
const actor = { owner: "user-1", orgId: "org-1", workspaceId: "workspace-1", role: "admin" }
const env = {
  HORUS_INTEGRATION_OWNER_ID: actor.owner, HORUS_INTEGRATION_ORG_ID: actor.orgId,
  HORUS_INTEGRATION_WORKSPACE_ID: actor.workspaceId,
  HORUS_DRIVE_FOLDER_ID: "folder1", HORUS_DRIVE_ACCESS_TOKEN: "fixture-drive", HORUS_DRIVE_UPLOAD: "1",
  HORUS_VERCEL_PROJECT_ID: "prj_123", HORUS_VERCEL_TEAM_ID: "team_456", HORUS_VERCEL_TOKEN: "fixture-vercel",
}
function run(tool, input, transport, who = actor, config = env, from = origin) {
  const request = new Request(origin + "/api/horus/integrations", {
    method: "POST", headers: { "content-type": "application/json", origin: from },
    body: JSON.stringify({ tool, input }),
  })
  return integrationRequest(request, async () => who, config, transport)
}

test("trusted registry validates manifests, permissions, strict arguments and duplicate names before dispatch", () => {
  const tools = createToolRegistry(["local"])
  const meta = { name: "optimize", permission: "local", label: "Optimize circuit" }
  const schema = z.object({ depth: z.number().int().positive() }).strict()
  let calls = 0
  tools.register(meta, schema, ({ depth }) => { calls++; return depth })
  tools.register({ ...meta, name: "export", permission: "export" }, schema, () => calls++)
  assert.throws(() => tools.register(meta, schema, () => {}))
  assert.throws(() => tools.register({ ...meta, name: "general-shell", permission: "execute" }, schema, () => {}))
  assert.throws(() => tools.invoke("optimize", { depth: 1, hardware: true }))
  assert.throws(() => tools.invoke("export", { depth: 1 }))
  assert.throws(() => tools.invoke("constructor", {}))
  assert.equal(tools.invoke("optimize", { depth: 3 }), 3)
  assert.equal(calls, 1)
  assert.deepEqual(tools.list(), [meta])
  const actions = { run: false, drive: () => calls++ }
  const commands = workspaceCommands.filter(({ key }) => actions[key])
  assert.deepEqual(commands.map(c => c.name), ["/drive"])
  workspaceCommands.find(c => c.name === "/run").invoke(actions)
  commands[0].invoke(actions)
  assert.equal(calls, 2)
})

test("HORUS labels come from evidence, never from text or client QPU claims", () => {
  assert.equal(evidenceForTurn([{ tool: "simulate_circuit", output: { hardware: true, counts: { "00": 2 } } }]), "[ASSERTED]")
  assert.equal(evidenceForTurn([{ tool: "simulate_circuit", output: { counts: { "11": 20 } } }]), "[SIM]")
  assert.equal(evidenceForTurn([{ tool: "search_local_ledger" }]), "[FIXTURE]")
  assert.equal(evidenceForTurn([{ tool: "parse_ast", output: "[QPU]" }]), "[ASSERTED]")
  const summary = describeDocument("file.md", "[QPU] results\n# Test\nsecret line", "secret")
  assert.match(summary, /L3/)
  assert.doesNotMatch(summary, /secret line|\[QPU\]/)
})

test("unbound roles, account changes, cross-origin requests, extra fields and disabled uploads never reach a provider", async () => {
  let sent = 0
  const upstream = () => sent++
  for (const patch of [{ owner: "another" }, { orgId: "another" }, { workspaceId: "another" }, { role: "operator" }]) {
    assert.equal((await run("drive-list", {}, upstream, { ...actor, ...patch })).status, 403)
  }
  assert.equal((await run("vercel-list", {}, upstream, actor, env, "https://elsewhere.example")).status, 403)
  assert.equal((await run("vercel-list", { url: "https://elsewhere.example" }, upstream)).status, 400)
  assert.equal((await run("vercel-deploy", {}, upstream)).status, 400)
  assert.equal((await run("drive-create", {}, upstream, actor, { ...env, HORUS_DRIVE_UPLOAD: "0" })).status, 403)
  assert.equal(sent, 0)
})

test("Vercel read is project-bound, never follows redirects and projects a minimal allowlist", async () => {
  const res = await run("vercel-list", {}, async (url, init) => {
    assert.equal(new URL(url).origin, "https://api.vercel.com")
    assert.equal(new URL(url).searchParams.get("projectId"), env.HORUS_VERCEL_PROJECT_ID)
    assert.equal(init.redirect, "error")
    assert.equal(init.method, undefined)
    return Response.json({ deployments: [{ uid: "dpl_1", projectId: "prj_123", state: "READY", created: 1000,
      target: "production", meta: { privateValue: "omit me" } }] })
  })
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).entries, [{ id:"dpl_1", title:"Production", detail:"READY",
    created:"1970-01-01T00:00:01.000Z", sha:"" }])
  const error = await run("vercel-list", {}, () => { throw Error("private value") })
  assert.equal(error.status, 502)
  assert.doesNotMatch(await error.text(), /private value/)
})

test("Drive export is append-only and hash-bound, reads require folder membership, app scope and unmodified bytes", async () => {
  const source = "organism Bell {}"
  const sha = createHash("sha256").update(source).digest("hex")
  const artifact = { source, filename: "bell.dna", sha, evidence: "[ASSERTED]" }
  const { scope } = await (await run("drive-list", {}, () => Response.json({ files: [] }))).json()
  const input = { scope, artifact, confirm: sha }
  let writes = 0
  const create = (url, init) => {
    assert.equal(url, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id")
    assert.equal(init.method, "POST")
    assert.ok(init.body.includes(scope) && init.body.includes(sha))
    assert.ok(!init.body.includes("fixture-drive"))
    writes++
    return Response.json({ id: "file1" })
  }
  assert.equal((await run("drive-create", input, create)).status, 200)
  for (const change of [{ evidence:"[QPU]" }, { filename: "../path.dna" }, { source: "CLIENT_SECRET=example" }, { source: "edited" }]) {
    assert.equal((await run("drive-create", { ...input, artifact: { ...artifact,...change } }, create)).status, 400)
  }
  assert.equal(writes, 1)
  const metadata = { id: "file1", name: "bell", parents: ["folder1"], mimeType: "application/json", trashed: false,
    createdTime: new Date().toISOString(), appProperties: { sha, scope } }
  const read = { scope, sha, id: "file1" }
  const res = await run("drive-read", read, url => Response.json(url.endsWith("alt=media") ? artifact : metadata))
  assert.deepEqual(await res.json(), { artifact })
  let calls = 0
  assert.equal((await run("drive-read", read, () => {
    calls++
    return Response.json({ ...metadata, parents: ["other"] })
  })).status, 403)
  assert.equal(calls, 1)
  assert.equal((await run("drive-read", read, url =>
    Response.json(url.endsWith("alt=media") ? { ...artifact, source: "changed" } : metadata))).status, 502)
})

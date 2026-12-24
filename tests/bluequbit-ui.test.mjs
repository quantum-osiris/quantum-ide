import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8")
const client = () => import("../components/workbench/bluequbit-client.ts")
const scope = { workspaceId: "workspace", orgId: "organization" }
const credential = { version: "v1", verifiedAt: "2026-12-21T10:00:00Z", label: "My CPU", fingerprint: "abc" }
const draft = { projectId: null, sourceSha256: "1".repeat(64), shots: 4096 }
const preview = { ...draft, id: "one", tag: "one", kind: "run", status: "ready", credentialVersion: "v1", qubits: 3, estimatedCostUsd: 0, expiresAt: "2026-12-21T10:10:00Z" }
const info = { ok:true, enabled:true, online:true, credential, jobs:[preview] }
const now = Date.parse("2026-12-21T10:05:00Z")

test("BlueQubit opens directly beside IDE run controls with its own editable asymmetric starter", () => {
  const wb = read("components/workbench/osiris-ide-workbench.tsx")
  assert.ok(wb.includes("<BlueQubitPanel"), "missing personal BlueQubit IDE launch")
  assert.match(read("components/workbench/workbench-catalog.ts"), /organism BlueQubitCheck[\s\S]+?flip a;[\s\S]+?helix b;[\s\S]+?bond b, c;/)
  assert.match(wb, /source=\{source\}[\s\S]{0,200}shots=\{shots\}/)
  assert.match(wb, /projectId=\{activeCloudProjectId\}/)
  assert.match(wb, /setShots\(4096\)/)
  assert.match(wb, /data-testid="run-in-browser-btn"/)
  const page = read("app/ide-platform/integrations/page.tsx")
  assert.doesNotMatch(page,/id: "bluequbit",/)
  assert.match(page,/Legacy organization key/)
  assert.match(page,/revokeSecret\("bluequbit"/)
  assert.match(page,/<BlueQubitPanel/)
})

test("the panel keeps credential entry transient, includes an express review and separates completion from agreement", () => {
  const panel = read("components/workbench/bluequbit-panel.tsx")
  assert.match(panel,/type="password"/)
  assert.match(panel,/form\.reset\(\)/)
  assert.match(panel,/onAuthStateChange/)
  assert.match(panel,/confirmedOwner !== ownerId/)
  assert.match(panel,/Connection verified/)
  assert.match(panel,/Approve one run/)
  assert.match(panel,/receipt\.agreement/)
  assert.match(panel,/Cloud job completed/)
  assert.match(panel,/Download receipt/)
  assert.doesNotMatch(panel, /localStorage|sessionStorage|indexedDB|console\.|document\.cookie|dangerouslySetInnerHTML/)
})

test("a zero-cost, current, verified preview is required for authorization", async () => {
  const { approvalBlock } = await client()
  const check = (state=info, job=preview, editor=draft) => approvalBlock(state,job,editor,now)
  assert.equal(check(), null)
  for (const changes of [{enabled:false},{online:false},{credential:null},{credential:{...credential,version:"v2"}},{credential:{...credential,verifiedAt:null}}]) {
    assert.ok(check({...info,...changes}))
  }
  for (const changes of [{kind:"test"},{status:"submitting"},{status:"review"},{expiresAt:""},{expiresAt:new Date(now).toISOString()},{estimatedCostUsd:null},{estimatedCostUsd:1},{shots:256},{sourceSha256:"0".repeat(64)},{projectId:"elsewhere"}]) {
    assert.ok(check(info,{...preview,...changes}))
  }
  assert.ok(check(info,preview,{...draft,shots:1024}))
  assert.ok(check(info,preview,{...draft,sourceSha256:"edited"}))
})

test("a provider result needs matching ID, width, tag, target, cost and complete counts", async () => {
  const { confirmedCounts } = await client()
  const counts = { "001": 2080, "111": 2016 }
  const result = { counts, shots:4096, device:"cpu", costUsd:0, runtimeSeconds:0.2, providerJobId:"cloud-id", tag:"one",submittedSha256:"a".repeat(64) }
  const job = {...preview,status:"completed", providerJobId:"cloud-id",result}
  assert.deepEqual(confirmedCounts(job), counts)
  for (const change of [{device:"gpu"},{runtimeSeconds:-1},{tag:"other"},{costUsd:1},{providerJobId:"other"},{shots:1024},{counts:{"001":2080}},{counts:{"001":4097,"111":-1}},{counts:{"001":1.5,"111":4094.5}},{counts:{"0":4096}}]) {
    assert.equal(confirmedCounts({...job,result:{...result,...change}}),null)
  }
  assert.equal(confirmedCounts({...job,status:"review"}),null)
  assert.equal(confirmedCounts({...job,providerJobId:null}),null)
})

test("status refresh never submits, cloud transport carries credentials only on save, and retry IDs survive", async () => {
  const { cloudRequest } = await client()
  const seen = []
  const fake = async (url, options) => {
    assert.equal(url, "/api/bluequbit")
    assert.equal(options.method, "POST")
    assert.equal(options.cache, "no-store")
    assert.equal(options.redirect, "error")
    assert.equal(options.credentials, "same-origin")
    seen.push(JSON.parse(options.body))
    return Response.json(info)
  }
  const canary = crypto.randomUUID()
  const approve = {action:"approve",jobId:"one",credentialVersion:"v1",sourceSha256:draft.sourceSha256,approvalId:crypto.randomUUID(),shots:4096}
  for (const command of [{action:"save",label:"My CPU",expectedVersion:null,apiKey:canary},{action:"status"},{action:"test",jobId:"test",credentialVersion:"v1"},approve,approve,{action:"receipt",jobId:"one"}]) {
    await cloudRequest(scope, command, new AbortController().signal, fake)
  }
  assert.equal(seen[0].apiKey,canary)
  assert.deepEqual(seen[1], {...scope,action:"status"})
  assert.deepEqual(seen[3],seen[4])
  assert.equal(JSON.stringify(seen.slice(1)).includes(canary),false)
  const leaked = () => Response.json({ok:false,error:canary,code:"UNKNOWN"},{status:503})
  await assert.rejects(cloudRequest(scope,{action:"status"},new AbortController().signal,leaked),e=>!e.message.includes(canary))
})

test("provider failures are translated without reflecting transport details", async () => {
  const { cloudRequest, failureMessage } = await client()
  const canary = crypto.randomUUID()
  const send = async () => { throw new Error(canary) }
  await assert.rejects(cloudRequest(scope,{action:"status"},new AbortController().signal,send),e=>!e.message.includes(canary))
  for (const code of ["INVALID_REQUEST","STALE_INPUT","KEY_UNVERIFIED","KEY_CHANGED","IDEMPOTENCY_CONFLICT","PREVIEW_EXPIRED","BUDGET_EXCEEDED","INVALID_STATE","REVIEW_REQUIRED","INVALID_RESULT"]) {
    assert.notEqual(failureMessage(code), failureMessage())
  }
})

test("use the selected project's workspace and never default on an unresolved project", async()=>{
  const { resolveRunWorkspace }=await client()
  const records=[{id:"first",workspaceId:"A"},{id:"second",workspaceId:"B"}]
  assert.equal(resolveRunWorkspace(records,"second","A"),"B")
  assert.equal(resolveRunWorkspace(records,null,"A"),"A")
  assert.equal(resolveRunWorkspace(records,"gone","A"),"")
  assert.ok(read("components/workbench/osiris-ide-workbench.tsx").includes("workspaceId={resolveRunWorkspace("))
})

test("browser integrations avoid importing server crypto for OAuth messages",async()=>{
  const page=read("app/ide-platform/integrations/page.tsx")
  assert.ok(page.includes('from "@/lib/osiris/oauth-display"'))
  assert.doesNotMatch(read("lib/osiris/oauth-display.ts"),/node:crypto|vault-crypto|process\.env/)
  const {normalizeOAuthConnected,normalizeOAuthErrorCode}=await import("../lib/osiris/oauth-display.ts")
  assert.equal(normalizeOAuthConnected("GITHUB"),"github")
  assert.equal(normalizeOAuthErrorCode("__proto__"),"provider_error")
})

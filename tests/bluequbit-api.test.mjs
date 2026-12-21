import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import { randomBytes, randomUUID, createHash } from "node:crypto"
import { join } from "node:path"

const root = join(import.meta.dirname,"..")
const read = p => readFileSync(join(root,p),"utf8")
const origin = "https://example.invalid"
const userId = randomUUID(), orgId = randomUUID(), workspaceId = randomUUID()
const version = randomUUID(), jobId = randomUUID(), leaseId = randomUUID()
const scope = { orgId, workspaceId }
const secret = () => randomBytes(32).toString("hex")
const source = "organism Example { gene probe() on a,b,c { flip a; helix b; bond b,c; cleave a -> ca; cleave b -> cb; cleave c -> cc; } genome { probe() @ [0,1,2]; } }"
const sha = s => createHash("sha256").update(s).digest("hex")
const preview = {action:"preview",jobId,credentialVersion:version,projectId:null,source,sourceSha256:sha(source),shots:4096}

test("personal routes, worker boundary and the hosted refusal exist independently of the legacy vault",()=>{
  for (const f of ["app/api/bluequbit/route.ts","app/api/bluequbit/worker/route.ts"]) {
    assert.ok(existsSync(join(root,f)),f)
    assert.doesNotMatch(read(f),/function GET|console\./)
  }
  const proxy=read("app/api/horus/sessions/[[...path]]/route.ts")
  assert.ok(proxy.includes('"HOSTED"') && proxy.indexOf('"HOSTED"')<proxy.indexOf('"BAD_HOST"'))
  const legacy=read("app/api/osiris/integrations/route.ts").split("export async function POST")[1].split("export async function DELETE")[0]
  assert.match(legacy,/PERSONAL_KEY_REQUIRED/)
})

async function fixture(custom={}) {
  const {webRequest, workerRequest}=await import("../lib/bluequbit/gateway.ts")
  const log=[]
  const deps={
    enabled:true, origin, master:secret(), workerSecret:secret(),
    actor:async()=>userId,
    rpc:async(action,data)=>{log.push([action,data]);return {credential:null,jobs:[],online:true}},
    ...custom,
  }
  function send(worker, body, overrides={}) {
    const headers = worker ? {authorization:"Bearer "+deps.workerSecret} : {origin,"sec-fetch-site":"same-origin"}
    const request = new Request(origin+"/api/bluequbit"+(worker?"/worker":""),{
      method:"POST",headers:{"content-type":"application/json",...headers,...overrides},
      body:typeof body==="string"?body:JSON.stringify(worker?body:{...scope,...body})
    })
    return (worker?workerRequest:webRequest)(request,deps)
  }
  return {deps,log,web:(...args)=>send(false,...args),worker:(...args)=>send(true,...args)}
}

test("off by default, no cross-site writes, no impersonation or duplicate keys",async()=>{
  const off=await fixture({enabled:false})
  assert.equal((await (await off.web({action:"status"})).json()).enabled,false)
  assert.equal((await off.web(preview)).status,503)
  const f=await fixture()
  for(const h of [{origin:"https://other.invalid"},{"sec-fetch-site":"cross-site"},{"content-type":"text/plain"}]){
    assert.ok((await f.web(preview,h)).status>=400)
  }
  for(const payload of [{...preview,userId:randomUUID()},{...preview,device:"gpu"},{...preview,shots:-1},{...preview,shots:4097},
    {...preview,sourceSha256:"0".repeat(64)},{...preview,source:"bad",sourceSha256:sha("bad")},
    '{"action":"save","action":"status"}', "a".repeat(132000)]){
    assert.ok((await f.web(payload)).status>=400)
  }
  assert.equal(f.log.length+off.log.length,0)
  const missing=await fixture({actor:async()=>null})
  assert.equal((await missing.web(preview)).status,401)
  assert.equal(missing.log.length,0)
})

test("personal key is encrypted and bound to the owner, workspace and version; only a valid lease can recover it",async()=>{
  const f=await fixture(), apiKey=secret()
  const r=await f.web({action:"save",expectedVersion:null,label:"Personal CPU",apiKey})
  assert.equal(r.status,200)
  assert.match(r.headers.get("cache-control"),/no-store/)
  assert.equal((await r.text()).includes(apiKey),false)
  const [a,data]=f.log[0]
  assert.equal(a,"save")
  assert.equal(data.userId,userId)
  assert.equal(data.fingerprint,sha(apiKey).slice(0,12))
  assert.equal(JSON.stringify(data).includes(apiKey),false)
  assert.ok(data.encrypted.startsWith("v1:"))
  const req={action:"credential",leaseId,jobId}
  assert.equal((await f.worker(req,{authorization:"Bearer wrong"})).status,401)
  assert.ok((await f.worker(req,{origin})).status>=400)
  assert.ok((await f.web(req)).status>=400)
  assert.equal(f.log.length,1)
  f.deps.rpc=async()=>data
  const leased=await f.worker(req)
  assert.equal((await leased.json()).apiKey,apiKey)
  for(const key of ["version","workspaceId","orgId","userId"]){
    f.deps.rpc=async()=>({...data,[key]:randomUUID()})
    const res=await f.worker(req)
    assert.ok(res.status>=400)
    assert.equal((await res.text()).includes(apiKey),false)
  }
})

test("preview freezes a compiled snapshot, approval cannot submit arbitrary jobs and status reads never dispatch",async()=>{
  const f=await fixture()
  for(const action of ["status","preview","status"]) {
    const r=await f.web(action==="preview"?preview:{action})
    assert.equal(r.status,200)
  }
  assert.deepEqual(f.log.map(r=>r[0]),["status","preview","status"])
  const saved=f.log[1][1]
  assert.equal(saved.frozen.source,source)
  assert.equal(saved.frozen.sourceSha256,preview.sourceSha256)
  assert.equal(saved.frozen.ir.qubits,3)
  assert.equal(saved.tag,jobId)
  assert.equal(saved.userId,userId)
  const approval={action:"approve",jobId,credentialVersion:version,shots:4096,sourceSha256:sha(source),approvalId:randomUUID()}
  assert.equal((await f.web(approval)).status,200)
  assert.ok((await f.web({...approval,providerJobId:"other"})).status>=400)
  assert.ok((await f.web({action:"cancel",jobId,providerJobId:"other"})).status>=400)
  assert.equal(f.log.length,4)
})

test("server removes private response fields, refuses unexpected results and sanitizes failures",async()=>{
  const sensitive=secret()
  const f=await fixture({rpc:async()=>({online:true,encrypted:sensitive,credential:{version,label:"CPU",fingerprint:"abcdf0123456",verifiedAt:null,apiKey:sensitive},jobs:[]})})
  let res=await f.web({action:"status"})
  assert.equal(res.status,200)
  assert.equal((await res.text()).includes(sensitive),false)
  const task={action:"finish",jobId,leaseId,outcome:"completed"}
  const result={providerJobId:"demo-id",device:"cpu",shots:4,counts:{"00":2,"11":2},tag:jobId,costUsd:0,runtimeSeconds:0.03,submittedSha256:sha("qasm")}
  for(const bad of [{costUsd:2},{device:"gpu"},{counts:{"00":1}},{counts:{"00":true,"11":3}},{counts:{"00":-1,"11":5}},{tag:randomUUID()},{counts:{"0":2,"11":2}},{apiKey:sensitive}]) {
    assert.ok((await f.worker({...task,result:{...result,...bad}})).status>=400)
  }
  f.deps.rpc=async()=>{throw new Error(sensitive)}
  res=await f.worker({action:"claim"})
  assert.ok(res.status>=400)
  assert.equal((await res.text()).includes(sensitive),false)
})

test("worker authorization accepts the same maximum credential length as the Python transport",async()=>{
  const f=await fixture({workerSecret:"w".repeat(512),rpc:async()=>({task:null})})
  const response=await f.worker({action:"claim"})
  assert.equal(response.status,200)
})

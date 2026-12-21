import assert from "node:assert/strict"
import { createHash,randomUUID } from "node:crypto"
import { inflateSync } from "node:zlib"
import test from "node:test"
import { CANONICAL,quoteRequest,estimatePanel,PLAN } from "../lib/horus-qpu/estimate.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import catalog from "../lib/horus-qpu/catalog.json" with {type:"json"}
import payloads from "../lib/horus-qpu/qpy.json" with {type:"json"}

const token="synthetic-estimate-test"
const sample={orgId:randomUUID(),workspaceId:randomUUID(),apiKey:token,panel:"both",preset:"qualified"}
const request=(data=sample, origin=CANONICAL, headers={})=>new Request(CANONICAL+"/api/horus/studies/estimate",{
  method:"POST",headers:{"content-type":"application/json",origin,...headers},body:typeof data==="string"?data:JSON.stringify(data),
})
const authorized=async()=>randomUUID()
const mock=(list,change=()=>{})=>async(url,options)=>{
  assert.equal(url,"https://app.bluequbit.io/api/v1/jobs")
  assert.equal(options.headers.Authorization,"SDK "+token)
  assert.equal(options.redirect,"error")
  assert.equal(options.cache,"no-store")
  const request=JSON.parse(inflateSync(options.body).toString())
  assert.equal(request.device,"quantum")
  assert.equal(request.estimate_only,true)
  assert.equal(request.force_run,false)
  assert.equal(request.asynchronous,false)
  assert.ok([1000,4096].includes(request.shots))
  assert.equal(request.circuit.length,list.length)
  const rows=request.circuit.map((c,i)=>{
    assert.equal(c.circuit_type,"Qiskit")
    const bytes=Buffer.from(c.circuit,"base64")
    assert.equal(bytes.toString("ascii",0,6),"QISKIT")
    const qpy=payloads.find(x=>x.id===list[i].id)
    assert.equal(qpy.qasmSha256,list[i].qasmSha256)
    assert.equal(createHash("sha256").update(bytes).digest("hex"),qpy.qpySha256)
    return {device:request.device,num_qubits:list[i].width,estimated_cost:request.shots===1000?72:204,warning_message:"This is just an estimate; the actual runtime may be less or more.",qc:c.circuit}
  })
  change(rows)
  return Response.json({data:rows})
}

test("estimate-only, pinned QPY per original program and an explicitly non-dispatchable cost breakdown",async()=>{
  for(const panel of ["spreading","torus","both"]){
    const list=catalog.cases.filter(c=>panel==="both"||panel===c.study)
    for(const preset of ["historical","single","qualified"]){
      const res=await quoteRequest(request({...sample,panel,preset}),authorized,mock(list))
      assert.equal(res.status,200)
      assert.match(res.headers.get("cache-control"),/no-store/)
      const body=await res.text()
      assert.ok(!body.includes(token)&&!body.includes("private")&&!body.includes(sample.workspaceId))
      const {quoteSha256,...q}=JSON.parse(body).quote
      assert.equal(q.planSha256,PLAN)
      assert.equal(jcsSha256Hex(q),quoteSha256)
      assert.equal(q.dispatchAllowed,false)
      assert.equal(q.reason,"ANOM-UNKNOWN-BACKEND")
      assert.deepEqual(q.prices.map(x=>x.id),list.map(x=>x.id))
      const trials=preset==="qualified"?5:1
      assert.equal(q.jobs,list.length*trials)
      assert.equal(q.totalShots,list.length*trials*(preset==="historical"?1000:4096))
      assert.equal(q.projectedCents,list.length*trials*(preset==="historical"?72:204))
    }
  }
})

test("missing membership, cross-site calls, bad options and duplicate fields never reach BlueQubit", async()=>{
  let calls=0
  const send=async()=>{calls++;throw Error("unexpected")}
  for(const [req,actor,status] of [
    [request(),async()=>null,401],
    [request(),async()=>{throw Error("membership")},403],
    [request(sample,"https://example.com"),authorized,403],
    [request(sample,CANONICAL,{"sec-fetch-site":"cross-site"}),authorized,403],
    [request({...sample,estimate_only:false}),authorized,400],
    [request({...sample,shots:1}),authorized,400],
    [request({...sample,apiKey:"bad\nheader"}),authorized,400],
    [request({...sample,panel:"new"}),authorized,400],
    [request({...sample,preset:"submit"}),authorized,400],
    [request({...sample,apiKey:"a".repeat(6500)}),authorized,400],
    [request('{"panel":"both",'+JSON.stringify(sample).slice(1)),authorized,400],
  ])assert.equal((await quoteRequest(req,actor,send)).status,status)
  assert.equal(calls,0)
})

test("truncation, price ambiguity, wrong device, job IDs and private errors fail closed",async()=>{
  const corrupt=[
    rows=>rows.pop(),rows=>{rows[0].device="cpu"},rows=>{rows[0].estimated_cost=0.4},
    rows=>{rows[0].estimated_cost=null},rows=>{rows[0].num_qubits=1},
    rows=>{rows[0].shots=99},rows=>{rows[0].qc="another program"}, rows=>{rows[0].warning_message="unexpected"}, rows=>{rows[0].error_message=token},rows=>{rows[0].job_id="billed"},
  ]
  for(const edit of corrupt)await assert.rejects(estimatePanel("both","single",token,mock(catalog.cases,edit)))
  for(const send of [async()=>{throw Error(token)},async()=>new Response(token,{status:403})]){
    const response=await quoteRequest(request(),authorized,send)
    assert.equal(response.status,502)
    assert.deepEqual(await response.json(),{code:"QUOTE_UNAVAILABLE"})
  }
})

test("concurrent estimate calls for one user do not repeat the provider request",async()=>{
  const id=randomUUID(), actor=async()=>id
  const results=await Promise.all([0,1].map(()=>quoteRequest(request(),actor,mock(catalog.cases))))
  assert.deepEqual(results.map(r=>r.status).sort(),[200,429])
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { applyUnitaryGate, compileSource } from "../lib/quantum/engine.ts"
import { runSimulation,verifySimulation } from "../lib/reversal/run.ts"
import { readPilot } from "../lib/reversal/pilot.ts"
import { POST } from "../app/api/horus/reversal/route.ts"
import programs from "../public/reversal/programs.json" with {type:"json"}

const stamp="2026-12-21T00:00:00.000Z"
const run=runSimulation(77777,stamp)
const site="https://www.quantumagentlab.com"
const req=(other={},body)=>new Request(site+"/api/horus/reversal",{method:"POST",headers:{
  origin:site,"x-horus-experiment":"reversal-v1",...other},body})

test("Readout probes and echo phases have the published ideal distributions",()=>{
  assert.equal(run.planSha256,"ca391d61dee26a86a95bd6019dfe1f963d97ea24bc0f4edcb245ec2389c88e9a")
  assert.equal(programs.cases.length,12)
  for(const c of programs.cases){
    const qc=compileSource(c.qasm)
    const re=new Float64Array(16),im=new Float64Array(16)
    re[0]=1
    for(const g of qc.gates.slice(0,-4))applyUnitaryGate(re,im,4,g)
    for (let i=0;i<16;i++){
      const p=c.oracle[i.toString(2).padStart(4,"0")]??0
      assert.ok(Math.abs(p-re[i]**2-im[i]**2)<1e-10,c.id)
    }
  }
})

test("simulation is replayable, all 12000 shots retained, changed evidence is rejected after rehash",()=>{
  assert.equal(new Set(run.runs.map(r=>r.receipt.seed)).size,12)
  assert.equal(run.runs.flatMap(r=>Object.values(r.counts)).reduce((a,b)=>a+b),12000)
  assert.deepEqual(run.statistics.mapping,[0,1,2,3])
  assert.equal(run.statistics.direction,"declared")
  for (const block of run.statistics.blocks) {
    assert.equal(block.nullStay,1)
    assert.equal(block.piMatch,1)
  }
  assert.equal(run.hardware,false)
  assert.equal(verifySimulation(run).sha256,run.sha256)
  const altered=structuredClone(run)
  altered.hardware=true
  delete altered.sha256
  assert.throws(()=>verifySimulation({...altered,sha256:jcsSha256Hex(altered)}))
})

test("public endpoint accepts only a fixed simulation, rejects foreign origins and credential or budget overrides",async()=>{
  for(const headers of [{origin:"https://elsewhere.invalid"},{authorization:"irrelevant"},{"x-horus-experiment":"submit"},{"content-length":"999"}])
    assert.equal((await POST(req(headers))).status,400)
  assert.equal((await POST(req({}, "payload"))).status,400)
  const r=await POST(req())
  assert.equal(r.status,200)
  assert.match(r.headers.get("cache-control"),/no-store/)
  const payload=verifySimulation(await r.json())
  assert.equal(payload.hardware,false)
  assert.equal(payload.totalShots,12000)
})

test("personal imports stay separate from simulation and cannot declare attestation or omit shots",()=>{
  const sample={schema:"horus.reversal.personal.v1",provider:"BlueQubit",device:"quantum",
    planSha256:run.planSha256,shotsPerCase:1000,counts:Object.fromEntries(run.runs.map(r=>[r.id,r.counts])),
    qasmSha256:Object.fromEntries(run.runs.map(r=>[r.id,r.inputQasmSha256]))}
  const serialize=v=>JSON.stringify({...v,sha256:jcsSha256Hex(v)})
  assert.deepEqual(readPilot(serialize(sample)).statistics,run.statistics)
  for(const delta of [{hardware:true},{provider:"Unknown"},{device:"cpu"},{counts:{...sample.counts,post_q0:{"0001":999}}},
    {shotsPerCase:999},{qasmSha256:{}},{planSha256:"modified"}])assert.throws(()=>readPilot(serialize({...sample,...delta})))
  assert.throws(()=>readPilot(serialize(sample).replace('{"schema"', '{"device":"quantum","schema"')))
})


test("draw and stage boundaries reproduce the committed order with byte-identical parent programs", async()=>{
  const {createHash}=await import("node:crypto")
  const {default:parent}=await import("../public/calibration/programs.json",{with:{type:"json"}})
  assert.equal(parent.planSha256,programs.parentPlanSha256)
  const {drawHex,bit}=programs.randomization
  assert.match(drawHex,/^[a-f0-9]{64}$/)
  assert.equal(createHash("sha256").update(Buffer.from(drawHex,"hex")).digest()[0]&1,bit)
  const stages=[["pre_q0","pre_q1","pre_q2","pre_q3"],
    [bit?"b1_pi":"b1_null"],[bit?"b1_null":"b1_pi"],
    [bit?"b2_null":"b2_pi"],[bit?"b2_pi":"b2_null"],
    ["post_q0","post_q1","post_q2","post_q3"]]
  assert.deepEqual(programs.stages,stages)
  assert.deepEqual(run.runs.map(r=>r.id),stages.flat())
  for (const {originalId,id,...program} of programs.cases){
    assert.equal(originalId,id.replace(/^(pre|post)_/,"probe_").replace(/^b[12]_/,"echo_"))
    assert.deepEqual({id:originalId,...program},parent.cases.find(c=>c.id===originalId))
  }
  assert.equal(run.statistics.status,"agree")
  assert.deepEqual(run.statistics.driftPP,[0,0,0,0])
})

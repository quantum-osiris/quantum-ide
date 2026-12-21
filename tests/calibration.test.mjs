import { test } from "node:test"
import assert from "node:assert/strict"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { applyUnitaryGate, compileSource } from "../lib/quantum/engine.ts"
import { runSimulation,verifySimulation } from "../lib/calibration/run.ts"
import { readPilot } from "../lib/calibration/pilot.ts"
import { POST } from "../app/api/horus/calibration/route.ts"
import programs from "../public/calibration/programs.json" with {type:"json"}

const stamp="2026-12-21T00:00:00.000Z"
const run=runSimulation(77777,stamp)
const site="https://www.quantumagentlab.com"
const req=(other={},body)=>new Request(site+"/api/horus/calibration",{method:"POST",headers:{
  origin:site,"x-horus-experiment":"calibration-v1",...other},body})

test("Calibration probes and echo phases have the published ideal distributions",()=>{
  assert.equal(run.planSha256,"fd9f748c45992bd822cc61a593ab4a1ae6078694c73043623a157ecc3c60521d")
  assert.equal(programs.cases.length,6)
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

test("simulation is replayable, all 6000 shots retained, changed evidence is rejected after rehash",()=>{
  assert.equal(new Set(run.runs.map(r=>r.receipt.seed)).size,6)
  assert.equal(run.runs.flatMap(r=>Object.values(r.counts)).reduce((a,b)=>a+b),6000)
  assert.deepEqual(run.statistics.mapping,[0,1,2,3])
  assert.equal(run.statistics.raw.nullStay,1)
  assert.equal(run.statistics.raw.piMatch,1)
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
  assert.equal(payload.totalShots,6000)
})

test("personal imports stay separate from simulation and cannot declare attestation or omit shots",()=>{
  const sample={schema:"horus.calibration.personal.v1",provider:"BlueQubit",device:"quantum",
    planSha256:run.planSha256,shotsPerCase:1000,counts:Object.fromEntries(run.runs.map(r=>[r.id,r.counts])),
    qasmSha256:Object.fromEntries(run.runs.map(r=>[r.id,r.inputQasmSha256]))}
  const serialize=v=>JSON.stringify({...v,sha256:jcsSha256Hex(v)})
  assert.deepEqual(readPilot(serialize(sample)).statistics,run.statistics)
  for(const delta of [{hardware:true},{provider:"Unknown"},{device:"cpu"},{counts:{...sample.counts,probe_q0:{"0001":999}}},
    {shotsPerCase:999},{qasmSha256:{}},{planSha256:"modified"}])assert.throws(()=>readPilot(serialize({...sample,...delta})))
  assert.throws(()=>readPilot(serialize(sample).replace('{"schema"', '{"device":"quantum","schema"')))
})

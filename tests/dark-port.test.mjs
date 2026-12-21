import { test } from "node:test"
import assert from "node:assert/strict"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"
import { applyUnitaryGate, compileSource } from "../lib/quantum/engine.ts"
import { runSimulation,verifySimulation } from "../lib/dark-port/run.ts"
import { readPilot } from "../lib/dark-port/pilot.ts"
import { POST } from "../app/api/horus/dark-port/route.ts"
import programs from "../public/dark-port/programs.json" with {type:"json"}

const stamp="2026-12-21T00:00:00.000Z"
const run=runSimulation(77777,stamp)
const site="https://www.quantumagentlab.com"
const req=(other={},body)=>new Request(site+"/api/horus/dark-port",{method:"POST",headers:{
  origin:site,"x-horus-experiment":"dark-port-v1",...other},body})

test("Dark Port plan matches the independently solved path sums and nine projector distributions",()=>{
  assert.equal(run.planSha256,"cc8960fcbd3a94309c00f7c5e918416d799fba4d0c86e634895d7f2b77b264fa")
  assert.equal(programs.cases.length,22)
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

test("simulation is replayable, all 22000 shots retained, changed evidence is rejected after rehash",()=>{
  assert.equal(new Set(run.runs.map(r=>r.receipt.seed)).size,22)
  assert.equal(run.runs.flatMap(r=>Object.values(r.counts)).reduce((a,b)=>a+b),22000)
  assert.equal(run.statistics.win,1)
  assert.equal(run.statistics.mixedEqual,.25)
  assert.equal(run.statistics.fidelityLower,1)
  assert.equal(run.hardware,false)
  assert.equal(verifySimulation(run).sha256,run.sha256)
  const altered=structuredClone(run)
  altered.hardware=true
  delete altered.sha256
  assert.throws(()=>verifySimulation({...altered,sha256:jcsSha256Hex(altered)}))
})

test("public endpoint accepts only a fixed simulation, rejects foreign origins and credential or budget overrides",async()=>{
  for(const headers of [{origin:"https://elsewhere.invalid"},{authorization:"irrelevant"},{"x-horus-experiment":"submit"},{"content-length":"999"}])
    assert.equal(POST(req(headers)).status,400)
  const r=POST(req())
  assert.equal(r.status,200)
  assert.match(r.headers.get("cache-control"),/no-store/)
  const payload=verifySimulation(await r.json())
  assert.equal(payload.hardware,false)
  assert.equal(payload.totalShots,22000)
})

test("personal imports stay separate from simulation and cannot declare attestation or omit shots",()=>{
  const sample={schema:"horus.dark-port.personal.v1",provider:"BlueQubit",device:"quantum",
    planSha256:run.planSha256,shotsPerCase:1000,counts:Object.fromEntries(run.runs.map(r=>[r.id,r.counts])),
    qasmSha256:Object.fromEntries(run.runs.map(r=>[r.id,r.inputQasmSha256]))}
  const serialize=v=>JSON.stringify({...v,sha256:jcsSha256Hex(v)})
  assert.deepEqual(readPilot(serialize(sample)).statistics,run.statistics)
  for(const delta of [{hardware:true},{provider:"Unknown"},{device:"cpu"},{counts:{...sample.counts,wire:{"1011":999}}},
    {shotsPerCase:999},{qasmSha256:{}},{planSha256:"modified"}])assert.throws(()=>readPilot(serialize({...sample,...delta})))
  assert.throws(()=>readPilot(serialize(sample).replace('{"schema"', '{"device":"quantum","schema"')))
})

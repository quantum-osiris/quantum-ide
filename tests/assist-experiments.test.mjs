import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import { nativeIntent } from "../lib/horus/native-client.ts"
import { validateNativeResult } from "../lib/horus/native-contract.ts"
import { compilerRequest, compileNative } from "../lib/horus/native-server.ts"
import { ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE as source, LAFLAMME_513_DNA_SOURCE as laflamme } from "../lib/quantum/laflamme-513.ts"

const origin = "https://www.quantumagentlab.com"
const input = {source, mode:"verify", seed:42, shots:1024, noiseKey:"heron"}
const sweep = {...input,mode:"sweep",logical:{slot:5,expected:0}}
const adaptive = {source, mode:"adaptive", seed:42, shots:1024}
const native = {skip: !existsSync("build/horus-native") && "Run pnpm native:prepare on Linux x64"}
const run = (req, access) => compileNative(req, AbortSignal.timeout(12000), access)
const post = (body, auth) => compilerRequest(new Request(origin+"/api/horus/compiler", {
  method:"POST", headers:{origin,"content-type":"application/json"}, body:JSON.stringify(body),
}),auth)
const validate = (request, response) => validateNativeResult(request, JSON.parse(JSON.stringify(response)))
const record = result => JSON.parse(result.files["receipt.json"]).record

test("review commands take precedence over chat, including threshold and adaptive export",()=>{
  for (const s of ["/assist adaptive qir","/assist qir adaptive","/assist compile adaptive QIR","/assist adaptive"]) {
    assert.equal(nativeIntent(s),"adaptive")
  }
  for (const s of ["/assist sweep","/assist threshold","/assist simulate threshold sweep"]) {
    assert.equal(nativeIntent(s),"sweep")
  }
  assert.equal(nativeIntent("please /assist sweep"),null)
  assert.equal(nativeIntent("/assist noisy"),"simulate")
})

test("noise, logical output and export schemas fail closed before quota or native execution",async()=>{
  let authCalls=0
  const reserved=[]
  const deny = async()=>{authCalls++; return {canChat:true,reserve: async n=>{reserved.push(n);return false}}}
  for(const invalid of [
    {...adaptive,noiseKey:"qccd"},{...input,noiseKey:"ideal"},{...input,noiseKey:"ibm"},
    {...input,noiseKey:{readoutError:0}},{...input,model:"test"},{...input,mode:"sweep"},
    {...sweep,logical:{slot:5,expected:2}},{...sweep,logical:{slot:5,expected:0,p:0.2}},
    {...sweep,logical:{slot:-1,expected:0}},{...sweep,logical:null},{...sweep,noiseKey:undefined},
    {...sweep,mode:"simulate"},{...sweep,seed:-1},{...adaptive,llvmIr:"test"},
  ]) assert.equal((await post(invalid,deny)).status,400)
  assert.equal(authCalls,0)
  for(const invalid of [
    {...sweep,logical:{slot:4,expected:0}},
    {...sweep,source:"OPENQASM 3.0; qubit[12] q; bit[6] c; h q[0]; reset q[1]; c[5] = measure q[0];",shots:4096},
    {...input,source:"OPENQASM 3.0; qubit[2] q; h q[0];"},
    {...adaptive,source:"OPENQASM 3.0; qubit[1] q; p(pi/2) q[0];"},
  ]) assert.equal((await post(invalid,deny)).status,422)
  for(const req of [input,sweep,adaptive]) assert.equal((await post(req,deny)).status,429)
  assert.deepEqual(reserved,[1024,7168,0])
})

test("noisy multi-round verification binds the preset, readout, observed slots and exact source",async()=>{
  for (const [noiseKey,errors] of [["heron",65],["qccd",15]]) {
    const req = {...input,noiseKey}
    const r = await validate(req,await run(req))
    assert.equal(r.stats.replayed,true)
    assert.equal(r.stats.conditions.length,9)
    assert.equal(r.stats.resets.length,4)
    assert.equal(r.engine,"statevector")
    assert.equal(record(r).noise.preset,noiseKey)
    assert.equal(record(r).hardware,false)
    assert.equal(record(r).tier,"[SIM]")
    assert.equal(record(r).schema,"qal.native.v3")
    assert.equal(Object.entries(r.counts).reduce((n,[bits,count])=>n+(bits.at(-1)==="1"?count:0),0),errors)
    const other=noiseKey==="heron"?"qccd":"heron"
    await assert.rejects(validate({...req,noiseKey:other},r))
    await assert.rejects(validate(req,{...r,noiseKey:other}))
    assert.deepEqual((await run({...req,mode:"simulate"})).counts,r.counts)
  }
})

test("sweeps execute the submitted circuit at all seven points and preserve null results",async()=>{
  const charges=[]
  const r=await validate(sweep,await run(sweep,{reserve:async n=>{charges.push(n);return true}}))
  assert.deepEqual(charges,[7168])
  assert.equal(r.counts,null)
  assert.equal(r.stats,null)
  assert.equal(r.shots,7168)
  assert.equal(record(r).requestedShots,1024)
  assert.equal(record(r).sweep.logical.slot,5)
  assert.equal(r.files["sweep.csv"].trim().split("\n").length,8)
  assert.deepEqual(JSON.parse(r.files["sweep.json"]),r.sweep)
  assert.deepEqual(r.sweep.points.map(p=>p.failures),[11,20,49,100,208,355,473])
  assert.ok(r.sweep.points.every(p=>p.relativeToP==="above" && p.ci[0]>p.p && p.rate===p.failures/1024))
  const inverse=await run({...sweep,logical:{slot:5,expected:1}})
  for (const [i,p] of inverse.sweep.points.entries()) {
    assert.equal(p.failures+r.sweep.points[i].failures,1024)
    assert.equal(p.preReadoutFailures+r.sweep.points[i].preReadoutFailures,1024)
  }
  for(const mutate of [
    r=>r.sweep.points.pop(), r=>r.sweep.points[1].ci[0]=0, r=>r.sweep.points[2].seed++,
    r=>r.sweep.points[0].preReadoutFailures++, r=>r.sweep.points[1].noise.readoutError=0,
    r=>r.sweep.logical.slot=6, r=>r.files["sweep.csv"]+="bad", r=>r.shots=1024, r=>r.counts={"1":7168},
  ]){
    const bad=structuredClone(r)
    mutate(bad)
    await assert.rejects(validate(sweep,bad))
  }
  const signal = new AbortController()
  await assert.rejects(compileNative(sweep,signal.signal,{reserve:async()=>{signal.abort();return true}}),{name:"AbortError"})
})

test("noisy Clifford uses seeded Stim replay, leaves the original ideal Stim route intact",native,async()=>{
  const req={...input,source:readFileSync("tools/horus-compiler/bell.dna","utf8")}
  const r=await validate(req,await run(req))
  assert.equal(r.engine,"stim")
  assert.equal(r.files["circuit.stim"],"H 0\nDEPOLARIZE1(0.001) 0\nCX 0 1\nDEPOLARIZE1(0.003) 0 1\nM(0.012) 0\nM(0.012) 1\n")
  assert.equal(record(r).verification,"seeded-stim-count-replay")
  assert.ok(r.counts["10"]+r.counts["01"]>0)
  assert.equal(r.support,null)
  const ideal=await run({...adaptive,source:req.source,mode:"verify"})
  assert.equal(ideal.engine,"stim")
  assert.equal(ideal.receiptSha256,"daa877a552ba74265da9dfd9c384bbc3ff61fc836dafaf87cd97104fb7517f59")
})

test("adaptive QIR round trips fresh result handles, repeated writes and copies without sampling",native,async()=>{
  for(const [src,width,count,branches] of [[source,11,9,9],[laflamme,9,9,20]]){
    const req={...adaptive,source:src}
    const charges=[]
    const r=await validate(req,await run(req,{reserve:async n=>{charges.push(n);return true}}))
    assert.deepEqual(charges,[0])
    assert.equal(r.engine,null)
    assert.equal(r.counts,null)
    assert.equal(record(r).tier,"[DRY-RUN]")
    assert.equal(record(r).hardware,false)
    assert.equal(record(r).profile,"QIR 2.0 adaptive_profile")
    assert.equal(r.files["circuit.stim"],undefined)
    assert.ok(Buffer.from(r.files["circuit.bc"],"base64").subarray(0,4).equals(Buffer.from("4243c0de","hex")))
    assert.match(r.files["circuit.ll"],/@__quantum__rt__read_result/)
    const manifest=JSON.parse(r.files["manifest.json"])
    assert.equal(manifest.outputs.length,width)
    assert.equal(manifest.results.length,count)
    assert.equal(manifest.branches,branches)
    assert.equal(manifest.resets,4)
    if(src===source)assert.deepEqual(manifest.outputs.map(x=>x.index),[5,4,3,2,1,0,5,4,8,7,6])
    for(const key of ["circuit.ll","circuit.bc","manifest.json","circuit.ir.json"]){
      await assert.rejects(validate(req,{...r,files:{...r.files,[key]:"bad"}}))
    }
    await assert.rejects(validate({...req,mode:"compile"},r))
  }
})

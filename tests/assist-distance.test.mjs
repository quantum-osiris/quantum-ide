import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { nativeIntent } from "../lib/horus/native-client.ts"
import { validateNativeResult } from "../lib/horus/native-contract.ts"
import { distanceSweep } from "../lib/horus/native-distance.ts"
import { compileNative, compilerRequest } from "../lib/horus/native-server.ts"

const native = {skip: !existsSync("build/horus-native") && "Run pnpm native:prepare on Linux x64"}
const base = {mode:"distance", source:"", shots:1024, seed:42, noiseKey:"heron"}
const compile = (request,access) => compileNative(request,AbortSignal.timeout(12000),access)
const posted = (input,auth) => {
  const origin = "https://www.quantumagentlab.com"
  return compilerRequest(new Request(origin+"/api/horus/compiler", {
    method:"POST", headers:{origin,"content-type":"application/json"}, body:JSON.stringify(input),
  }),auth)
}

test("distance and noisy Stim intents do not change the original single-circuit commands",()=>{
  for (const s of ["distance","multi-distance threshold","threshold d=3,5,7,9","sweep distances","stim multi distance"]) {
    assert.equal(nativeIntent("/assist "+s),"distance")
  }
  for (const s of ["noisy stim","Stim with noise","simulate noisy Stim"]) assert.equal(nativeIntent("/assist "+s),"noisy")
  for (const s of ["threshold","sweep","threshold sweep"]) assert.equal(nativeIntent("/assist "+s),"sweep")
  assert.equal(nativeIntent("/assist explain distance"),null)
  assert.equal(nativeIntent("run /assist noisy stim"),null)
})

test("the family has no source, no user programs, no custom noise or distances and one reservation",async()=>{
  const charges=[]
  let calls=0
  const auth=async()=>{ calls++; return {canChat:true,reserve:async n=>{charges.push(n);return false}} }
  for (const patch of [{source:" "},{source:"organism Test{}"},{noiseKey:undefined},{noiseKey:"ideal"},
    {stim:"M 0"},{distances:[3,5,7,99]},{logical:{slot:0,expected:0}},{shots:4097},{seed:-1},
    {mode:"noisy",noiseKey:undefined,source:"OPENQASM 3.0;"}]) {
    assert.equal((await posted({...base,...patch},auth)).status,400)
  }
  assert.equal(calls,0)
  const source="OPENQASM 3.0; qubit[1] q; bit[1] c; "
  for (const op of ["t q[0];", "reset q[0];", "p(1.0) q[0];"]) {
    assert.equal((await posted({...base,mode:"noisy",source:source+op+" measure q -> c;"},auth)).status,422)
  }
  assert.equal((await posted(base,async()=>({canChat:false}))).status,403)
  assert.equal((await posted(base,auth)).status,429)
  assert.deepEqual(charges,[36*1024])
  const controller=new AbortController()
  await assert.rejects(compileNative(base,controller.signal,{reserve:async()=>{controller.abort();return true}}),{name:"AbortError"})
})

test("adjacent crossing detection distinguishes separation, low power, ties, repeated and absent reversals",()=>{
  const curve = differences => {
    const flat = Array(9).fill(50)
    const other = differences.map(n=>50+n)
    return distanceSweep("heron",42,100,[...flat,...other,...other,...other]).crossings
  }
  assert.deepEqual(curve([0,0,0,0,0,0,0,0,0]),[])
  assert.deepEqual(curve([0,1,1,1,0,2,0,0,0]),[])
  const found = curve([-40,-40,-40,-40,40,1,0,0,-1])
  assert.equal(found.length,2)
  assert.deepEqual(found[0],{lower:3,higher:5,left:.01,right:.02,estimate:.0141421356,direction:"loss",confirmed:true})
  assert.deepEqual(found[1],{lower:3,higher:5,left:.03,right:.1,estimate:.0612372436,direction:"gain",confirmed:false})
  assert.deepEqual(distanceSweep("heron",42,100,Array(36).fill(0)).crossings,[])
  for(const invalid of [-1,0.5,NaN,101])assert.throws(()=>distanceSweep("heron",42,100,Array(36).fill(invalid)))
  assert.throws(()=>distanceSweep("heron",42,100,[]))
})

test("noisy Stim supports wide Clifford circuits and replays the sampled channel",native,async()=>{
  const source="OPENQASM 3.0; qubit[200] q; bit[200] c; h q[0]; for int i in [1:199] {cx q[0],q[i];} measure q -> c;"
  const request={...base,mode:"verify",source,noiseKey:"qccd",shots:256}
  const result=await validateNativeResult(request,await compile(request))
  const receipt=JSON.parse(result.files["receipt.json"]).record
  assert.equal(result.engine,"stim")
  assert.equal(result.stats,null)
  assert.equal(result.support,null)
  assert.equal(receipt.verification,"seeded-stim-count-replay")
  assert.equal(receipt.hardware,false)
  assert.equal(Object.keys(result.counts)[0].length,200)
  assert.ok(Object.keys(result.counts).length>2)
  const actual=await compile({...request,mode:"noisy"})
  assert.deepEqual(actual.counts,result.counts)
  assert.equal(JSON.parse(actual.files["receipt.json"]).record.verification,null)
  const ideal=await compile({...request,noiseKey:undefined,mode:"verify"}).catch(e=>e)
  assert.equal(ideal.status,400)
  const bad=structuredClone(result)
  bad.files["circuit.stim"]=bad.files["circuit.stim"].replace(/DEPOLARIZE1.*\n/g,"")
  await assert.rejects(validateNativeResult(request,bad))
  const fallback=await compile({...request,source:"OPENQASM 3.0; qubit[1] q; bit[1] c; t q[0]; measure q -> c;"})
  assert.equal(fallback.engine,"statevector")
  assert.equal(fallback.stats.replayed,true)
})

test("both presets run all 36 memory circuits, with checked statistics, seeds, files and receipt",native,async()=>{
  for(const noiseKey of ["heron","qccd"]){
    const request={...base,noiseKey,seed:0xffffffff}
    const charges=[]
    const result=await compile(request,{reserve:async n=>{charges.push(n);return true}})
    await validateNativeResult(request,JSON.parse(JSON.stringify(result)))
    assert.deepEqual(charges,[36864])
    const record=JSON.parse(result.files["receipt.json"]).record
    assert.equal(record.tier,"[SIM]")
    assert.equal(record.hardware,false)
    assert.equal(record.engine,"stim")
    assert.equal(record.shots,36864)
    assert.equal(result.files["circuit.qasm"],undefined)
    assert.equal(result.files["distance.csv"].trim().split("\n").length,37)
    const {points}=result.distance
    assert.equal(points.length,36)
    assert.equal(new Set(points.map(p=>p.seed)).size,36)
    assert.deepEqual([...new Set(points.map(p=>p.distance))],[3,5,7,9])
    const programs=JSON.parse(result.files["circuits.json"])
    for(const [i,p] of points.entries()){
      assert.equal(p.rate,p.failures/1024)
      assert.equal(p.delta,i<9?null:p.rate-points[i-9].rate)
      assert.equal(programs[i].stim.match(/^R /gm).length,p.distance)
      assert.equal(programs[i].stim.match(/^M\(/gm).length,p.distance+1)
      assert.equal(p.readout,p.p*2)
    }
    for (const mutate of [
      x=>x.distance.points[4].seed++,x=>x.distance.points[0].ci[0]=1,x=>x.distance.points[10].delta++,
      x=>x.distance.crossings.push({confirmed:true}),x=>x.distance.points.reverse(),x=>x.shots++,
      x=>x.files["circuits.json"]+=" ",x=>x.files["distance.csv"]+="bad",x=>x.files["other"]="bad",
      x=>x.files["manifest.json"]="{}",x=>x.files["receipt.json"]="{}",x=>x.sourceSha256="bad",
    ]){
      const bad=structuredClone(result)
      mutate(bad)
      await assert.rejects(validateNativeResult(request,bad))
    }
  }
})

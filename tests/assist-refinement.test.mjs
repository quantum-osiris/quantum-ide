import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import test from "node:test"
import { nativeIntent } from "../lib/horus/native-client.ts"
import { nativeReceipt, validateNativeResult } from "../lib/horus/native-contract.ts"
import { refinementExample } from "../lib/horus/native-example.ts"
import { fisherTails, refineBudget, refinementPlan, refinementSweep } from "../lib/horus/native-refinement.ts"
import { compileNative, compilerRequest } from "../lib/horus/native-server.ts"

const input = { mode: "refine", source: "", seed: 1, shots: 16, noiseKey: "heron" }
const native = { skip: !existsSync("build/horus-native") && "Run pnpm native:prepare on Linux x64" }
const zero = Array(36).fill(0)

test("adaptive threshold intents keep QIR export and fixed surveys separate", () => {
  for (const command of ["adaptive threshold", "adaptive high-shot QEC sweep", "threshold adaptive",
    "refine", "high shot QEC", "adaptive distance", "adaptive sweep d=3,5,7,9"]) {
    assert.equal(nativeIntent("/assist "+command), "refine")
  }
  assert.equal(nativeIntent("/assist adaptive qir"), "adaptive")
  assert.equal(nativeIntent("/assist adaptive"), "adaptive")
  assert.equal(nativeIntent("/assist distance"), "distance")
  assert.equal(nativeIntent("/assist threshold"), "sweep")
  assert.equal(nativeIntent("explain /assist refine"), null)
})

test("adaptive sampler rejects custom plans before authorization and reserves both stages atomically", async () => {
  const charges = []
  let calls = 0
  const auth = async () => {
    calls++
    return { canChat: true, reserve: async total => { charges.push(total); return false } }
  }
  const send = (patch,access=auth) => {
    const origin = "https://www.quantumagentlab.com"
    return compilerRequest(new Request(origin+"/api/horus/compiler", {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({...input,...patch}),
    }), access)
  }
  for (const patch of [{source:" "},{shots:17},{shots:16385},{shots:0},{shots:1.5},{noiseKey:"ideal"},
    {seed:2**32},{logical:{slot:0,expected:1}},{settings:[]},{confidence:.5},{pilot:1},{mode:"distance",shots:16384}])
    assert.equal((await send(patch)).status, 400)
  assert.equal(calls, 0)
  assert.equal((await send({},async()=>({canChat:false}))).status, 403)
  for (const shots of [16,1024,16384]) assert.equal((await send({shots})).status, 429)
  assert.deepEqual(charges, [720,46080,663552])
  assert.throws(()=>refineBudget(65536))
  const controller = new AbortController()
  await assert.rejects(compileNative(input, controller.signal, {reserve:async()=>{ controller.abort(); return true }}),
    {name:"AbortError"})
})

test("conditional tails match exact enumeration including zero cells, ties and large samples", () => {
  const C = (n,k) => {
    let r = 1
    for (let i = 1; i <= k; i++) r = r*(n-i+1)/i
    return r
  }
  for (let n=1; n<11; n++) for (let a=0; a<=n; a++) for(let b=0; b<=n; b++) {
    const k = a + b
    let l=0, r=0
    for(let x=Math.max(0,k-n); x<=Math.min(k,n); x++) {
      const mass = C(n,x)*C(n,k-x)/C(2*n,k)
      if (x<=a) l+=mass
      if (x>=a) r+=mass
    }
    const [left,right] = fisherTails(a,b,n)
    assert.ok(Math.abs(l-left)<1e-12 && Math.abs(r-right)<1e-12)
  }
  assert.deepEqual(fisherTails(16384,16384,16384),[1,1])
  assert.ok(fisherTails(8192,8192,16384)[0]>.5)
  assert.throws(()=>fisherTails(1.1,2,16))
})

test("pilot prioritizes the stronger weaker endpoint, handles ties and boundary brackets and always uses fresh seeds", () => {
  const row = Array(9).fill(10)
  const pilot = [...row, 9,11,10,10,10,10,4,10,18, ...row,...row]
  const {pairs, pilot:scan} = refinementPlan("heron", 0xffffffff, 128, pilot)
  assert.equal(pairs[0].target.left, .05)
  assert.equal(pairs[0].target.right, .1)
  assert.equal(pairs[0].target.estimate, .075)
  assert.equal(pairs[2].target, null)
  assert.deepEqual(pairs[0].settings.filter((_,i)=>i%2===0).map(r=>r.p),[.03,.05,.0625,.075,.0875,.1])
  const settings = pairs.flatMap(p=>p.settings)
  assert.equal(new Set([...scan.points,...settings].map(r=>r.seed)).size,72)
  for (const pair of pairs) {
    assert.equal(pair.settings.length, 12)
    assert.equal(new Set(pair.settings.map(r=>r.p)).size, 6)
    assert.ok(pair.settings.every(s=>s.pMicro%2===0 && s.pMicro>=1000 && s.pMicro<=100000))
  }
  const flat = refinementSweep("heron",42,128,pilot,zero)
  assert.ok(flat.pairs.every(p=>!p.supported && p.crossings.length===0 && p.points.every(r=>r.adjustedP===1)))
})

test("Holm controls both directions across all pairs, keeps weak reversals descriptive and brackets through ties", () => {
  const fresh = [...zero]
  // One small raw p-value is insufficient after 36 tests.
  fresh.splice(0,4,0,6,6,0)
  const pair = refinementSweep("qccd",42,16,zero,fresh).pairs[0]
  assert.equal(pair.crossings.length, 1)
  assert.equal(pair.supported, null)
  assert.ok(fisherTails(0,6,16)[0] < .05)
  assert.ok(Math.abs(pair.points[0].adjustedP - 36*fisherTails(0,6,16)[0])<1e-12)
  fresh.splice(0,12,0,16,16,0,0,0,16,0,0,16,16,0)
  const strong = refinementSweep("qccd",42,16,zero,fresh).pairs[0]
  assert.equal(strong.crossings.length, 3)
  assert.equal(strong.supported.direction,"gain")
  assert.equal(strong.supported.left,.001)
  assert.equal(strong.supported.right,.01)
  assert.ok(strong.supported.adjustedP<.05)
  assert.throws(()=>refinementSweep("heron",42,16,zero,[...zero,0]))
  assert.throws(()=>refinementSweep("heron",42,16,zero,[17,...zero.slice(1)]))
})

test("all reported confidence values, raw outcomes, settings, shot counts and downloads are bound to the reviewed run", native, async () => {
  const charges=[]
  const result=await compileNative(input, AbortSignal.timeout(20000),{reserve: async n=>{charges.push(n);return true}})
  await validateNativeResult(input,JSON.parse(JSON.stringify(result)))
  assert.deepEqual(charges,[720])
  assert.ok(result.refinement.pairs.every(p=>p.target && !p.supported))
  assert.equal(result.files["refinement.csv"].trim().split("\n").length,19)
  assert.equal(result.files["pilot.csv"].trim().split("\n").length,37)
  assert.equal(JSON.parse(result.files["circuits.json"]).length,72)
  for (const mutate of [
    r=>r.refinement.pilot.points[0].failures++,
    r=>r.refinement.pairs[0].points[0].low.failures++,
    r=>r.refinement.pairs[0].points[1].adjustedP=0,
    r=>r.refinement.pairs[0].points[0].p=.002,
    r=>r.refinement.pairs[0].supported={left:.01,right:.05},
    r=>r.refinement.pairs[0].points.pop(),
    r=>r.files["circuits.json"]+=" ",
    r=>r.files["extra.txt"]="unreviewed",
    r=>r.shots--,
  ]) {
    const copy=structuredClone(result)
    mutate(copy)
    await assert.rejects(validateNativeResult(input,copy))
  }
  await assert.rejects(nativeReceipt({...input,seed:2},result))
})

test("each precomputed reference matches a new full-size native sweep and canonical receipt", native, async () => {
  for(const noiseKey of ["heron","qccd"]) {
    const request = {...input,noiseKey,shots:16384,seed:42}
    const actual = await compileNative(request,AbortSignal.timeout(20000))
    const reference = await refinementExample(noiseKey)
    assert.equal(actual.shots,663552)
    assert.equal(actual.files["receipt.json"],reference.files["receipt.json"])
    assert.deepEqual(actual.files,reference.files)
    assert.ok(actual.refinement.pairs.every(p=>p.supported && p.supported.adjustedP<=.05))
  }
})

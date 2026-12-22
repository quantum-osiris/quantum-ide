import test from "node:test"
import assert from "node:assert/strict"
import {takeStudioCircuit} from "../lib/horus/studio-transfer.ts"
import {ADAPTIVE_QEC_SOURCE as code} from "../lib/quantum/adaptive-qec.ts"
import {simulateSource} from "../lib/quantum/engine.ts"

const id = "4815fb73-6905-415a-9e76-667b9d3b77b8"
function temp(value) {
  return {
    getItem(k){ assert.equal(k, "horus.capture."+id); return value },
    removeItem(k){ assert.equal(k, "horus.capture."+id); value = null }
  }
}
test("Studio handoff is consumed once, and the source survives unchanged",()=>{
  const storage=temp(JSON.stringify({code,filename:"adaptive_qec.dna",at:42}))
  const transfer=takeStudioCircuit(id,storage,50)
  assert.equal(transfer.code,code)
  assert.deepEqual(simulateSource(transfer.code,{shots:1024,seed:42}).counts,{"11000":1024})
  assert.equal(takeStudioCircuit(id,storage,51),null)
})
test("Reject stale and malformed handoffs",()=>{
 for (const doc of [{filename:"../x.dna"},{at:999},{at:0},{code:""},{code:"x".repeat(65537)},{filename:"x.py"}]) {
  const storage=temp(JSON.stringify({code,filename:"bell.dna",at:600000,...doc}))
  assert.equal(takeStudioCircuit(id,storage,600001),null)
 }
 assert.equal(takeStudioCircuit("invalid",temp("no")),null)
})

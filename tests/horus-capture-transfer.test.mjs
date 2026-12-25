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
 for (const doc of [{filename:"../x.dna"},{at:999},{at:0},{code:""},{code:"x".repeat(65537)},{code:"π".repeat(32769)},{filename:"x.py"}]) {
  const storage=temp(JSON.stringify({code,filename:"bell.dna",at:600000,...doc}))
  assert.equal(takeStudioCircuit(id,storage,600001),null)
 }
 assert.equal(takeStudioCircuit("invalid",temp("no")),null)
})

test("Studio leaves valid Unicode intact and consumes expired or malformed entries before rejecting", () => {
  const captured = { code: "// θ = π, 𝜓\n" + code, filename: "lab.dna", at: 50 }
  const edge = takeStudioCircuit(id, temp(JSON.stringify(captured)), 120_050)
  assert.equal(edge.code, captured.code)
  for (const raw of [
    JSON.stringify(captured), "{", "null", "x".repeat(400_001),
    ...[{ code: "a\0b" }, { code: "\uD800" }, { at: 120_052 }, { filename: "a..b.dna" }]
      .map((patch) => JSON.stringify({ ...captured, at: 120_050, ...patch })),
  ]) {
    const session = temp(raw)
    assert.equal(takeStudioCircuit(id, session, 120_051), null)
    assert.equal(session.getItem("horus.capture." + id), null)
  }
})

test("Studio never accepts a draft that cannot be read and removed from session storage", () => {
  const deny = () => { throw new Error("Storage blocked") }
  const valid = JSON.stringify({ code, filename: "lab.dna", at: 50 })
  assert.equal(takeStudioCircuit(id, { getItem: deny, removeItem: deny }, 50), null)
  assert.equal(takeStudioCircuit(id, { getItem: () => valid, removeItem: deny }, 50), null)
})

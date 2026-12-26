import assert from "node:assert/strict"
import { test } from "node:test"
import { applyFoldEdit, circuitBlocks, foldView, gateHint } from "../lib/workbench/editor-tools.ts"
import { revisionGroups } from "../lib/workbench/workspace-disambiguation.ts"

const file = "organism A {\n gene hello on q {\n  helix q; // }\n }\n genome {\n  hello q;\n }\n}\n"
test("folds honor comments, nested definitions and incomplete edits", () => {
  const blocks = circuitBlocks(file)
  assert.deepEqual([...blocks].map(([n,b])=>[n,b.end]), [[2,4],[5,7],[1,8]])
  assert.equal(circuitBlocks("organism broken {\n/* } */\n").size, 0)
  assert.equal(foldView(file,blocks,[1,2,5]).spans.length, 1)
  const view = foldView(file,blocks,[2,5])
  assert.deepEqual(view.rows.map(r=>r.line),[1,2,5,8,9])
  const updated = applyFoldEdit(view,view.value+"// saved",view.value.length+8)
  assert.deepEqual(updated, {source:file+"// saved",caret:file.length+8})
  assert.equal(applyFoldEdit(view,view.value.replace("…","x"),3),null)
  assert.equal(applyFoldEdit(view,"",0),null)
})
test("keyword help uses gate conventions and skips comments", () => {
  for (const [word, op] of Object.entries({fold:"ry", bond:"cx",helix:"h",cz:"cz",toffoli:"ccx",cleave:"c = measure"})) {
    const hint = gateHint("  "+word+" q;",3)
    assert.ok(hint.qasm.startsWith(op))
    assert.ok(hint.matrix.length>5)
    assert.equal(gateHint("// "+word,4),null)
  }
  assert.equal(gateHint("bonding",3),null)
})
test("SHA-256 groups preserve all IDs, isolate drafts and prefer the active revision over recency", () => {
  const records = ["x","y","x","","","x "].map((sourceCode,i)=>({
    id:String(i),sourceCode,language:"dnalang",name:"Save "+i,updatedAt:new Date(1700000000000+1000*i).toISOString()
  }))
  const grouped = revisionGroups(records,null)
  assert.equal(grouped.length,5)
  assert.equal(grouped[0].key.length,64)
  assert.equal(grouped[0].parent.project.id,"2")
  assert.equal(revisionGroups(records,"0")[0].parent.project.id,"0")
  assert.equal(grouped.flatMap(g=>[g.parent,...g.others]).length,records.length)
})

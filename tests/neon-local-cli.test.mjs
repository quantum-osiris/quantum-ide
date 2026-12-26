import assert from "node:assert/strict"
import { test } from "node:test"
import { localRun, localRuns } from "../lib/neon/local-cli.ts"
import { sha256Utf8 } from "../lib/osiris/run-inputs.ts"

const orgId=crypto.randomUUID(), workspaceId=crypto.randomUUID(), projectId=crypto.randomUUID()
const actor={userId:crypto.randomUUID(),memberships:{[orgId]:"admin"}}
const text="organism Bell {}"
const request={orgId,workspaceId,projectId,expectedInputSha256:sha256Utf8(text),
  command:{cmd:"sim",file:"bell.dna",shots:64,noiseModel:"ideal"}}
const never=()=>assert.fail("Unexpected execution")

function fixture(quota=true) {
  const calls=[]
  return {calls, async query(sql,args) {
    calls.push({sql,args})
    if (sql.includes("qal.horus_memberships")) return {rows:[{id:workspaceId}]}
    if (sql.includes("qal.projects")) return {rows:[{
      id:projectId,org_id:orgId,workspace_id:workspaceId,source_code:text,language:"dnalang",
    }]}
    if (sql.includes("consume_org_quota")) return {rows:quota===null ? [] : [{allowed:quota}]}
    if (sql.includes("insert into")) return {rows:[{created_at:new Date(0)}]}
    return {rows:[]}
  }}
}

test("Neon CLI never executes higher tiers or external-only commands, even with an approval",async()=>{
  const tx=fixture()
  for(const cmd of ["submit","agent-council","plan","init","verify","test","qec-decode"]) {
    await assert.rejects(localRun(tx,actor,{...request,command:{cmd},approvedByHuman:true,approvalToken:"unused"},never),/LOCAL_TIER_1_ONLY/)
  }
  assert.equal(tx.calls.length,0)
})

test("Neon CLI stale input, missing workspace or denied quota never reaches the engine",async()=>{
  await assert.rejects(localRun(fixture(),actor,{...request,expectedInputSha256:"f".repeat(64)},never),/INPUT_REVISION_MISMATCH/)
  await assert.rejects(localRun(fixture(),actor,{...request,expectedInputSha256:undefined},never),/INPUT_HASH_REQUIRED/)
  await assert.rejects(localRun({query:async()=>({rows:[]})},actor,request,never),/FORBIDDEN/)
  await assert.rejects(localRun(fixture(false),actor,request,never),/SHOT_QUOTA_EXCEEDED/)
  await assert.rejects(localRun(fixture(null),actor,request,never),/QUOTA_UNAVAILABLE/)
})

test("Neon CLI uses frozen saved bytes and charges once before a scoped simulator record",async()=>{
  const tx=fixture()
  const result=await localRun(tx,actor,request,async options=>{
    assert.deepEqual(options.inputs,[{path:"bell.dna",content:text,sha256:request.expectedInputSha256}])
    assert.deepEqual(tx.calls.at(-1).args,[orgId,64,0,0])
    return {ok:true,exitCode:0,inputSha256:request.expectedInputSha256,stdout:"ok",stderr:"",durationMs:3,artifactSha256:"b".repeat(64)}
  })
  assert.equal(result.hardware,false)
  assert.equal(result.evidenceClass,"SIMULATED")
  assert.match(tx.calls.at(-1).sql,/qal\.actor\(\).*'SIMULATED',false/s)
  await localRuns(tx,orgId,workspaceId,projectId,10)
  assert.match(tx.calls.at(-1).sql,/actor_id=qal\.actor\(\)/)
  assert.deepEqual(tx.calls.at(-1).args,[orgId,[workspaceId],projectId,10])
})

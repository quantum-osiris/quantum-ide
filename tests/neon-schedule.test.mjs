import assert from "node:assert/strict"
import test from "node:test"
import { schedule } from "../infra/workers/neon/runtime.mjs"
import { withWorker } from "../infra/workers/neon/database.mjs"

const env = { NEON_BRANCH_ID:"br-fixture", QAL_BRANCH_ID:"br-fixture",
  QAL_TRIGGER_ID:"trigger-expected", QAL_IDENTITY_BACKEND:"neon" }
const post = (body = {}, id = "invocation", path = "/cron") => new Request("https://example.invalid" + path, {
  method: "POST", headers: { "x-neon-trigger-invocation-id": id },
  body: JSON.stringify({ version:1, invocation_id:"invocation", data:{ scheduled_at:"2026-12-26T20:00:00Z" },
    trigger:{ type:"schedule", name:"qal-cli", id:"trigger-expected" }, ...body }),
})

test("private schedule rejects public posts, inherited triggers, changed paths and wrong workers", async () => {
  let calls = 0
  const log = []
  const run = async () => { calls++; return { claimed:1, completed:1, refused:0 } }
  const handler = schedule("cli",run,env,x=>log.push(x))
  for (const request of [
    new Request("https://example.invalid/cron",{method:"POST"}), post({},"wrong"),
    post({ trigger:{type:"schedule",id:"wrong",name:"qal-cli"} }),
    post({ trigger:{type:"schedule",id:"trigger-expected",name:"qal-verifier"} }),
    post({version:2}), post({},"invocation","/cron?run=now"),
  ]) assert.ok((await handler.fetch(request)).status >= 400)
  for (const change of [{ NEON_BRANCH_ID:"br-clone" },{ QAL_IDENTITY_BACKEND:"legacy" },{ QAL_TRIGGER_ID:"" }])
    assert.equal((await schedule("cli",run,{...env,...change}).fetch(post())).status,403)
  assert.equal(calls,0)
  assert.equal((await handler.fetch(post())).status,204)
  assert.equal(calls,1)
  assert.deepEqual(JSON.parse(log[0]),{ worker:"cli", status:"ok", claimed:1, completed:1, refused:0 })
})

test("only allowlisted counts appear in scheduler logs", async () => {
  for (const run of [async()=>{throw Error("sensitive")}, async()=>({claimed:0,completed:0,refused:0,token:"sensitive"}),
    async()=>({claimed:"sensitive",completed:0,refused:0})]) {
    const logs = []
    const response = await schedule("cli",run,env,x=>logs.push(x)).fetch(post())
    assert.equal(response.status,503)
    assert.equal(await response.text(),"")
    assert.deepEqual(logs.map(x=>JSON.parse(x)),[{worker:"cli",status:"unavailable"}])
  }
})

test("dedicated login must match the worker, transport and database and pass role checks", async () => {
  let closed=0, invoked=0
  class Connection {
    on() {}
    async connect() {}
    async query(){ return {rows:[{safe:false}]} }
    async end(){ closed++ }
  }
  const run=async()=>{ invoked++ }
  for (const url of ["postgresql://owner:dummy@demo.neon.tech/quantum_lab",
    "postgresql://qal_fn_cli:dummy@demo-pooler.neon.tech/other",
    "postgresql://qal_fn_cli:dummy@demo.neon.tech/quantum_lab",
    "postgresql://qal_fn_cli:dummy@demo-pooler.neon.tech/quantum_lab"]) {
    await assert.rejects(withWorker("cli",run,{QAL_WORKER_URL:url},Connection))
  }
  assert.equal(closed,1)
  assert.equal(invoked,0)
})

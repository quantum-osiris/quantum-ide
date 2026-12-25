/** SIMULATED integration. Real UI client, gateway, compiler, worker logic
 * and verifier. Disposable memory substitutes for SQL, auth and provider.
 * No external sockets, real credentials, provider jobs or database writes. */
import test from "node:test"
import assert from "node:assert/strict"
import { createInterface } from "node:readline"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { cloudRequest, confirmedCounts, approvalBlock } from "../components/workbench/bluequbit-client.ts"
import { webRequest, workerRequest } from "../lib/bluequbit/gateway.ts"
import { prepareCircuit } from "../lib/bluequbit/circuit.ts"
import { verifyReceiptText } from "../lib/bluequbit/receipt.ts"

const ide = readFileSync(new URL("../components/workbench/osiris-ide-workbench.tsx",import.meta.url),"utf8")
const catalog = readFileSync(new URL("../components/workbench/workbench-catalog.ts",import.meta.url),"utf8")
const origin="https://fixture.invalid"
const secret=()=>randomBytes(32).toString("hex")
const workerFixture=String.raw`
import json, runpy, sys
from worker.bluequbit_cloud import agent
fixture = runpy.run_path("tests/test_bluequbit_cloud.py")["Driver"]()
def forward(action, **body):
    print(json.dumps(dict(action=action, **body)), file=sys.__stdout__, flush=True)
    response = json.loads(sys.stdin.readline())
    if action == 'claim':
        task = fixture.task = response['task']
        fixture.tag = task['tag']
        fixture.result.tags = {'qal': task['tag']}
        fixture.result.job_id = task.get('providerJobId') or fixture.result.job_id
    if action == 'credential':
        fixture.token = response['apiKey']
    if action == 'mark':
        fixture.marked = body['submittedSha256']
    return response
agent.process_one(forward,fixture.sdk,fixture.qiskit)
print(json.dumps(dict(calls=fixture.calls)), flush=True)
`

async function step(g, expectCalls) {
  const child=spawn(process.env.PYTHON || "python3",["-B","-u","-c",workerFixture],{
    cwd:new URL("../",import.meta.url), env:{PATH:process.env.PATH},timeout:8000,
    stdio:["pipe","pipe","ignore"],
  })
  const exit=once(child,"close")
  let calls
  try {
    for await (const line of createInterface({input:child.stdout})) {
      const msg=JSON.parse(line)
      if (msg.calls) { calls=msg.calls; continue }
      const res=await workerRequest(new Request(origin+"/api/bluequbit/worker",{
        method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+g.workerSecret},body:line
      }),g)
      assert.equal(res.status,200,msg.action)
      child.stdin.write((await res.text())+"\n")
    }
    assert.equal((await exit)[0],0)
    assert.deepEqual(calls,expectCalls)
  } finally { if(child.exitCode===null && child.signalCode===null) child.kill() }
}

test("SIMULATED • personal key to asymmetric circuit to offline export",async()=>{
  const userId=randomUUID(), scope={orgId:randomUUID(),workspaceId:randomUUID()}
  const jobId=randomUUID(),apiKey=secret()
  const source=catalog.split("source: "+String.fromCharCode(96)+"organism BlueQubitCheck {")[1]
  assert.ok(source)
  const circuit="organism BlueQubitCheck {"+source.split(String.fromCharCode(96))[0]
  const draft={projectId:null,shots:4096,sourceSha256:prepareCircuit(circuit).sourceSha256}
  let key, job, operation, leaseId, verifiedAt=null
  function view(){
    return {online:true,credential:key?{...key,verifiedAt}:null,jobs:job?[job]:[]}
  }
  const gateway={origin,enabled:true,workerSecret:secret(),master:secret(),actor:async()=>userId,
    rpc:async(action,d)=>{
      if(action==="claim") {
        leaseId=randomUUID()
        const task={jobId:job.id,tag:job.id,op:operation,leaseId}
        if(operation!=="test") Object.assign(task,{ir:job.frozen.ir,shots:job.shots})
        if(operation==="poll") Object.assign(task,{providerJobId:job.providerJobId,submittedSha256:job.submittedSha256})
        return {task}
      }
      if(["credential","mark","finish"].includes(action)) {
        assert.equal(d.jobId,job.id); assert.equal(d.leaseId,leaseId)
        if(action==="credential") return key
        if(action==="mark") { job.submittedSha256=d.submittedSha256; return {ok:true} }
        if(d.outcome==="verified"){verifiedAt=new Date().toISOString();job.status="verified"}
        if(d.outcome==="estimated"){job.estimatedCostUsd=d.estimatedCostUsd;job.status="ready"}
        if(d.outcome==="submitted"){job.providerJobId=d.providerJobId;job.status="running";operation="poll"}
        if(d.outcome==="completed"){job.status="completed";job.result=d.result}
        return {ok:true}
      }
      assert.equal(d.userId,userId); assert.equal(d.orgId,scope.orgId); assert.equal(d.workspaceId,scope.workspaceId)
      if(action==="save"){assert.ok(!("apiKey" in d)); key=d}
      if(action==="test"||action==="preview"){
        operation=action==="test"?"test":"estimate"
        job={...d,id:d.jobId,kind:action==="test"?"test":"run",createdAt:new Date().toISOString(),
          status:action==="test"?"checking":"estimating",expiresAt:new Date(Date.now()+600000).toISOString(),
          qubits:d.frozen?.ir.qubits}
      }
      if(action==="approve"){operation="submit";job.status="queued"}
      if(action==="receipt") return {job}
      if(action==="disconnect") key=null
      return view()
    }}
  const send=async (url,init)=>{
    const response=await webRequest(new Request(origin+url,{...init,headers:{...init.headers,origin}}),gateway)
    assert.equal((await response.clone().text()).includes(apiKey),false)
    return response
  }
  const call=cmd=>cloudRequest(scope,cmd,AbortSignal.timeout(5000),send)
  const saved=await call({action:"save",apiKey,label:"Simulated CPU",expectedVersion:null})
  const credentialVersion=saved.credential.version
  assert.equal("encrypted" in saved.credential,false)
  await call({action:"test",credentialVersion,jobId:randomUUID()})
  await step(gateway,["search"])
  await call({action:"preview",credentialVersion,jobId,source:circuit,...draft})
  await step(gateway,["estimate"])
  const preview=await call({action:"status"})
  assert.equal(approvalBlock(preview,preview.jobs[0],draft,Date.now()),null)
  await call({action:"approve",credentialVersion,jobId,sourceSha256:draft.sourceSha256,shots:4096,approvalId:randomUUID()})
  await step(gateway,["estimate","run"])
  await step(gateway,["get"])
  const completed=await call({action:"status"})
  assert.deepEqual(confirmedCounts(completed.jobs[0]),{"001":2048,"111":2048})
  const {receipt}=await call({action:"receipt",jobId})
  assert.equal(verifyReceiptText(JSON.stringify(receipt)),true)
  assert.equal(receipt.providerVerified,false)
  assert.equal(receipt.hardware,false)
  assert.equal(receipt.agreement,"PASS")
  receipt.result.counts["001"]++
  assert.equal(verifyReceiptText(JSON.stringify(receipt)),false)
  assert.equal((await call({action:"disconnect",credentialVersion})).credential,null)
})

test("IDE mounts the local draft through the existing browser simulator",()=>{
  const studio=readFileSync(new URL("../components/workbench/studio-project.tsx",import.meta.url),"utf8")
  const controller=readFileSync(new URL("../components/workbench/use-studio-project.ts",import.meta.url),"utf8")
  assert.ok(ide.includes("<StudioExplorer"))
  assert.ok(ide.includes("<StudioDialogs"))
  assert.ok(studio.includes("<HorusCapture"))
  assert.ok(controller.includes("openFile(editorFile(next), circuitFile(next.active))"))
  assert.ok(controller.includes("dirty && !window.confirm("))
  assert.ok(controller.includes("!canReplace(next.title)"))
})

test("receipt file inspection stays local and separate from ledger upload",()=>{
  const page=readFileSync(new URL("../app/verify/page.tsx",import.meta.url),"utf8")
  assert.ok(page.includes("<BlueQubitReceiptCheck"))
  const ui=readFileSync(new URL("../components/workbench/bluequbit-receipt-check.tsx",import.meta.url),"utf8")
  assert.ok(ui.includes("verifyReceiptText("))
  assert.doesNotMatch(ui,/fetch\(|XMLHttpRequest|localStorage|sessionStorage|sendBeacon/)
})

test("privacy text distinguishes individual CPU keys and retained evidence",()=>{
  const page=readFileSync(new URL("../app/privacy/page.tsx",import.meta.url),"utf8")
  assert.ok(page.includes("Personal BlueQubit"))
  assert.ok(page.includes("job history"))
})

test("the CI worker command retains the original suite and includes personal CPU coverage",()=>{
  const script=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8")).scripts["test:worker"]
  assert.match(script,/test_phase2_conformance test_receipt_provenance_defaults/)
  assert.match(script,/test_bluequbit_cloud\.py/)
})

test("the live acceptance harness refuses unattended startup and never accepts a key argument",async()=>{
  const {spawnSync}=await import("node:child_process")
  const run=spawnSync(process.execPath,["scripts/bluequbit-acceptance.mjs"],{cwd:new URL("../",import.meta.url),env:{PATH:process.env.PATH},encoding:"utf8"})
  assert.equal(run.status,2)
  assert.match(run.stderr,/DISABLED/)
  const script=readFileSync(new URL("../scripts/bluequbit-acceptance.mjs",import.meta.url),"utf8")
  assert.doesNotMatch(script,/apiKey|postData|\.fill\(|storageState|screenshot\(|process\.argv\[/)
  assert.match(script,/verifyReceiptText/)
  assert.match(script,/verify_bluequbit_receipt.py/)
})

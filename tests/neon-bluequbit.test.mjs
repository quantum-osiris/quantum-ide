import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomBytes, randomUUID, createHash } from "node:crypto"
import { deflateSync } from "node:zlib"
import { health, tick } from "../infra/workers/neon/bluequbit.mjs"
import { prepareCircuit } from "../lib/bluequbit/circuit.ts"
import { cpuOq2 } from "../lib/bluequbit/oq2.ts"
import { workerRequest } from "../lib/bluequbit/gateway.ts"
import { makeReceipt, verifyReceipt } from "../lib/bluequbit/receipt.ts"
import { encryptSecret } from "../lib/osiris/vault-crypto.ts"
import { jcsSha256Hex } from "../lib/osiris/jcs.ts"

const snapshot = prepareCircuit('OPENQASM 3.0; qubit[2] q; bit[2] c; sx q[0]; p(0.5) q[1]; rzz(0.25) q[0],q[1]; c = measure q;')
const jobId = randomUUID()
const tag = jobId
const shots = 32
const leaseId = randomUUID()
const providerJobId = "mock-provider-id"
const encoded = cpuOq2(snapshot.ir)
const submittedSha256 = createHash("sha256").update(encoded).digest("hex")
const tasks = op => op === "test" ? { op, jobId, tag, leaseId } : { op, jobId, tag, leaseId, ir:snapshot.ir, shots,
  ...(["poll", "cancel"].includes(op) ? { providerJobId, submittedSha256 } : {}) }
const quote = { device: "cpu", estimated_cost: 0, num_qubits: 2 }
const read = {
  device: "cpu", job_id: providerJobId, tags: { qal: tag }, shots, num_qubits: 2, run_status: "COMPLETED",
  top_128: { "00": 16, "01": 16 }, cost: 0,
  qc_unprocessed: deflateSync(JSON.stringify({circuit_type: "Cirq_OQ2", circuit: encoded})).toString("base64"),
}
function fixture(op, opts = {}) {
  const secret = () => randomBytes(32).toString("hex")
  const master = secret(), apiKey = secret(), workerSecret = secret()
  const owner = { userId:randomUUID(), orgId:randomUUID(), workspaceId:randomUUID(), version:randomUUID() }
  const encrypted = encryptSecret(JSON.stringify({ ...owner, apiKey, provider:"bluequbit" }), master)
  const calls = [], requests = [], finished = []
  const origin = "https://qal.invalid"
  const env = { QAL_BLUEQUBIT_ORIGIN:origin, QAL_BLUEQUBIT_WORKER_SECRET:workerSecret }
  const deps = {
    enabled:true, origin, master, workerSecret,
    async rpc(action, data) {
      calls.push(action)
      if (action === "health") return {online:opts.online ?? true}
      if (action === "claim") return {task: op ? opts.task ?? tasks(op) : null}
      assert.equal(data.jobId, jobId)
      assert.equal(data.leaseId, leaseId)
      if (action === "credential") return { ...owner, encrypted }
      if (action === "mark") {
        assert.equal(data.submittedSha256, submittedSha256)
        return {ok:opts.mark ?? true}
      }
      if (action === "finish") { finished.push(data); return {ok:true} }
      assert.fail("unknown action")
    },
  }
  const fetchImpl = async (url, init) => {
    assert.equal(init.redirect,"error")
    assert.equal(init.credentials,"omit")
    if (url === origin+"/api/bluequbit/worker") {
      assert.equal(init.headers.Authorization, "Bearer "+workerSecret)
      return workerRequest(new Request(url,init), deps)
    }
    const body = init.body ? JSON.parse(init.body) : null
    requests.push({ url, body, method:init.method })
    assert.ok(url.startsWith("https://app.bluequbit.io/api/v1/jobs"))
    assert.equal(init.headers.Authorization,"SDK "+apiKey)
    calls.push(init.method + (body?.estimate_only ? "-quote" : ""))
    return opts.provider ? opts.provider(requests) : Response.json({data: []})
  }
  return { run:() => tick({env,fetchImpl}), probe:() => health({env,fetchImpl}), requests, calls, finished }
}

test("BlueQubit probe reads heartbeat without claiming, while an empty tick never reaches a provider", async () => {
  const f=fixture(null,{online:false})
  assert.deepEqual(await f.probe(),{online:0})
  assert.deepEqual(f.calls,["health"])
  assert.deepEqual(await f.run(),{claimed:0, finished:0, review:0, failed:0})
  assert.deepEqual(f.calls,["health","claim"])
  await assert.rejects(tick({env:{}}),/UNCONFIGURED/)
})

test("BlueQubit key test uses filtered read, estimate accepts only a clean CPU quote", async () => {
  const f=fixture("test")
  await f.run()
  assert.deepEqual(f.calls,["claim","credential","GET","finish"])
  assert.match(f.requests[0].url,/created_later_than=/)
  assert.equal(f.finished[0].outcome,"verified")
  const preview=fixture("estimate",{provider:()=>Response.json({data:quote})})
  await preview.run()
  assert.deepEqual(preview.calls,["claim","credential","POST-quote","finish"])
  assert.equal(preview.finished[0].outcome,"estimated")
  for (const patch of [{estimated_cost:1},{estimated_cost:null},{device:"quantum"},{warning_message:"unavailable"},{num_qubits:3}]) {
    const refused=fixture("submit",{provider:()=>Response.json({data:{...quote,...patch}})})
    assert.equal((await refused.run()).failed,1)
    assert.deepEqual(refused.calls,["claim","credential","POST-quote","finish"])
  }
})

test("BlueQubit re-estimates before the durable mark and sends only a typed CPU payload", async () => {
  const provider=rs=>Response.json({data:rs.length===1 ? quote : {job_id:providerJobId}})
  const f=fixture("submit",{provider})
  assert.deepEqual(await f.run(),{claimed:1,finished:1,review:0,failed:0})
  assert.deepEqual(f.calls,["claim","credential","POST-quote","mark","POST","finish"])
  assert.deepEqual(f.requests[1].body,{
    device:"cpu",job_name:null,shots,force_run:false,asynchronous:true,estimate_only:false,
    tags:{qal:tag},circuit:{circuit_type:"Cirq_OQ2",circuit:encoded},
  })
  assert.equal(f.finished[0].providerJobId,providerJobId)
  const denied=fixture("submit",{provider,mark:false})
  await assert.rejects(denied.run(),/GATEWAY/)
  assert.deepEqual(denied.calls,["claim","credential","POST-quote","mark"])
  const lost=fixture("submit",{provider:rs=>rs.length===1 ? provider(rs) : Promise.reject(new Error("private"))})
  assert.equal((await lost.run()).review,1)
  assert.equal(lost.finished[0].error,"SUBMISSION_UNCERTAIN")
  assert.equal(lost.requests.length,2)
})

test("BlueQubit OQ2 refuses unsupported operations, duplicate wires and broken readout before credentials",async()=>{
  for(const ir of [{...snapshot.ir,measurements:[1,0]}, {...snapshot.ir,ops:[{op:"cx",qubits:[0,0],params:[]}]},
    {...snapshot.ir,ops:[{op:"x; reset",qubits:[0],params:[]}]}, {...snapshot.ir,qubits:13}]) {
    const f=fixture("submit",{task:{...tasks("submit"),ir}})
    assert.equal((await f.run()).failed,1)
    assert.deepEqual(f.calls,["claim","finish"])
  }
})

test("BlueQubit readback rejects incompatible device, partial counts, cost, storage redirects and mismatched job identity",async()=>{
  for(const patch of [{cost:1},{cost:null},{job_id:"different"},{tags:{}},{device:"quantum"},{shots:10},{num_qubits:1},
    {top_128:{"00":1}},{top_128:null,results_path:"https://invalid.invalid/"},{qc_unprocessed:"invalid"}]){
    const f=fixture("poll",{provider:()=>Response.json({data:[{...read,...patch}]})})
    assert.equal((await f.run()).review,1)
    assert.deepEqual(f.calls,["claim","credential","GET","finish"])
  }
  const c=fixture("cancel",{provider:rs=>Response.json({data:rs.length===2 ? {ret:"OK"} :
    [{...read,run_status:rs.length===1?"RUNNING":"CANCELED"}]})})
  await c.run()
  assert.deepEqual(c.calls,["claim","credential","GET","PATCH","GET","finish"])
  assert.equal(c.finished[0].outcome,"cancelled")
})

test("BlueQubit CPU fixture exports a distinct reproducible OQ2 profile in both offline verifiers", async () => {
  const f=fixture("poll",{provider:()=>Response.json({data:[read]})})
  await f.run()
  assert.equal(f.finished[0].outcome,"completed")
  const receipt=makeReceipt(snapshot,{jobId,tag,shots,providerJobId,workspaceId:randomUUID(),credentialVersion:randomUUID(),
    estimatedCostUsd:0,createdAt:new Date().toISOString(),result:f.finished[0].result})
  assert.equal(receipt.submittedFormat,"cirq-oq2-utf8")
  assert.equal(receipt.workerProfile.adapter,"qal-neon-oq2-v1")
  assert.equal(receipt.hardware,false)
  assert.equal(receipt.providerVerified,false)
  const verify=r=>spawnSync("python3",["-B","worker/verify_bluequbit_receipt.py","-"],{
    input:JSON.stringify(r),cwd:new URL("../",import.meta.url),encoding:"utf8",
  }).status
  assert.ok(verifyReceipt(receipt))
  assert.equal(verify(receipt),0)
  delete receipt.receipt_sha256
  receipt.submittedFormat="qiskit-qasm2-utf8"
  receipt.receipt_sha256=jcsSha256Hex(receipt)
  assert.equal(verifyReceipt(receipt),false)
  assert.equal(verify(receipt),1)
})

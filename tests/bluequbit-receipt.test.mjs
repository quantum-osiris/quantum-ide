import { test } from "node:test"
import assert from "node:assert/strict"
import { prepareCircuit } from "../lib/bluequbit/circuit.ts"
import { makeReceipt, verifyReceipt, verifyReceiptText } from "../lib/bluequbit/receipt.ts"

const source = "organism BlueQubitCheck { gene check() on a,b,c { flip a; helix b; bond b,c; cleave a -> ca; cleave b -> cb; cleave c -> cc; } genome { check() @ [0,1,2]; } }"
const id = "148490f7-2afd-4490-9796-467782b35c5b"
function metadata(counts = { "001":2048, "111":2048 }) {
  return {
    jobId:id,createdAt:"2026-12-21T12:00:00.000Z",providerJobId:"offline-example-10",workspaceId:"6ea88c9e-193c-453a-bac2-1ea973c09930",
    credentialVersion:"123d7f18-ace8-40e7-b27f-66f2115f9443",shots:4096,tag:id,estimatedCostUsd:0,
    result:{providerJobId:"offline-example-10",device:"cpu",shots:4096,counts,runtimeSeconds:0.03,costUsd:0,tag:id,submittedSha256:"a".repeat(64)},
  }
}

test("offline receipt integrity is distinct from provider identity and physical evidence", () => {
  const r = makeReceipt(prepareCircuit(source), metadata())
  assert.equal(r.hardware,false)
  assert.equal(r.providerVerified,false)
  assert.equal(r.agreement,"PASS")
  assert.equal(verifyReceipt(r),true)
  assert.equal(verifyReceiptText(JSON.stringify(r)),true)
  assert.equal(verifyReceiptText(JSON.stringify(r).replace('{"', '{"hardware":false,"')),false)
  assert.equal(verifyReceipt({...r,hardware:true}),false)
  assert.equal(verifyReceipt({...r,providerVerified:true}),false)
  assert.equal(verifyReceipt({...r,certificate:"spoof"}),false)
  assert.equal(verifyReceipt({}),false)
})

test("independent exact probabilities catch reversed order, forbidden outcomes and skew", () => {
  for (const [program,counts,agreement] of [
    [source,{"001":2172,"111":1924},"PASS"],
    [source,{"001":2173,"111":1923},"FAIL"],
    [source,{"001":2047,"111":2048,"010":1},"FAIL"],
    [source,{"100":2048,"111":2048},"FAIL"],
    [source.replace("flip a;",""),{"000":2048,"110":2048},"PASS"],
    ["organism Bell { genome { helix @ [0]; bond @ [0,1]; readout() @ [0,1]; } }",{"00":2048,"11":2048},"PASS"],
    ["organism GHZ { genome { helix @ [0]; bond @ [0,1]; bond @ [1,2]; readout() @ [0,1,2]; } }",{"000":2048,"111":2048},"PASS"],
    ["organism X { genome { flip @ [0]; readout() @ [0,1]; } }",{"01":4096},"PASS"],
  ]) {
    const r = makeReceipt(prepareCircuit(program),metadata(counts))
    assert.equal(r.agreement,agreement)
    assert.ok(verifyReceipt(r))
  }
})

test("partial or invalid counts, key leakage, mismatched identifiers, device and invalid prices fail closed", () => {
  const f=prepareCircuit(source)
  for (const bad of [{"001":1},{"001":4096.5,"111":-0.5},{"001":"4096"},{"01":4096},{"001":true,"111":4095},{"001":-1,"111":4097},{},[],null]) {
    assert.throws(()=>makeReceipt(f,metadata(bad)))
  }
  for (const patch of [{device:"gpu"},{costUsd:1},{costUsd:null},{shots:4095},{tag:"other"},{providerJobId:"wrong"},{submittedSha256:"fake"},{runtimeSeconds:-1},{apiKey:"not-a-key"}]) {
    const m=metadata()
    Object.assign(m.result,patch)
    assert.throws(()=>makeReceipt(f,m))
  }
  for (const patch of [{irSha256:"b".repeat(64)}, {source:source+" "}, {qasm:"x"}, {sourceSha256:"4".repeat(64)}]) {
    assert.throws(()=>makeReceipt({...f,...patch},metadata()))
  }
})

test("changing any of the evidence, job metadata, compiler bindings or agreement invalidates the receipt", () => {
  const r = makeReceipt(prepareCircuit(source),metadata())
  for (const mutate of [
    v => v.frozen.ir.ops[0].op = "z",
    v => v.frozen.source += " ",
    v => v.frozen.qasm = "",
    v => v.result.providerJobId = "another",
    v => v.job.providerJobId = "wrong",
    v => v.result.device = "gpu",
    v => v.result.shots = 8192,
    v => v.result.submittedSha256 = "b".repeat(64),
    v => v.result.counts = {"001":2047,"111":2049},
    v => v.agreement = "FAIL",
    v => v.receipt_sha256 = "f".repeat(64),
  ]) {
    const altered = structuredClone(r)
    mutate(altered)
    assert.equal(verifyReceipt(altered),false)
  }
})

test("the offline reference model honestly withholds large-circuit agreement",()=>{
  const f=prepareCircuit("organism Big { genome { flip @ [1]; readout() @ [0,1,2,3,4,5,6,7,8]; } }")
  const r=makeReceipt(f,metadata({"000000010":4096}))
  assert.equal(r.agreement,"INCONCLUSIVE")
  assert.ok(verifyReceipt(r))
})

test("the offline Python verifier rejects edited payloads and duplicate keys without SDK access", async () => {
  const {spawnSync} = await import("node:child_process")
  const {fileURLToPath} = await import("node:url")
  const file = fileURLToPath(new URL("../worker/verify_bluequbit_receipt.py", import.meta.url))
  const run = raw => spawnSync("python3", [file,"-"], {input:raw,encoding:"utf8"})
  const f = prepareCircuit(source.replace("flip a;", "flip a; twist(pi/4) a;"))
  const r = makeReceipt(f, metadata())
  const s = JSON.stringify(r)
  const response = run(s)
  assert.equal(response.status,0,response.stderr + response.stdout)
  assert.equal(JSON.parse(response.stdout).providerVerified,false)
  assert.equal(run(s.replace('"001":2048','"001":2049')).status,1)
  assert.equal(run(s.replace('"001":2048','"001":2048,"001":2048')).status,1)
})

test("provider IDs from the lease contract remain exportable across the complete domain", () => {
  for (const name of ["us:trial.2", "x".repeat(160), "x".repeat(161), "../path"]) {
    const data=metadata()
    data.providerJobId=data.result.providerJobId=name
    const build=()=>makeReceipt(prepareCircuit(source),data)
    if (name.includes("/")||name.length>160) assert.throws(build)
    else assert.equal(verifyReceipt(build()),true)
  }
})

test("a recomputed outer digest cannot authorize a different compiler or worker profile",async()=>{
  const {spawnSync}=await import("node:child_process")
  const {jcsSha256Hex}=await import("../lib/osiris/jcs.ts")
  const pristine=makeReceipt(prepareCircuit(source),metadata())
  const rejected=[]
  for (const change of [r=>r.compiler="other",r=>r.workerProfile.device="gpu",r=>r.workerProfile.bluequbit="unknown",r=>r.exportedAt="not-a-date",r=>r.job.createdAt="2026-02-31T00:00:00Z"]){
    const candidate=structuredClone(pristine)
    delete candidate.receipt_sha256
    change(candidate)
    candidate.receipt_sha256=jcsSha256Hex(candidate)
    const result=spawnSync("python3",["-B","worker/verify_bluequbit_receipt.py","-"],{
      cwd:new URL("../",import.meta.url),input:JSON.stringify(candidate),encoding:"utf8"
    })
    rejected.push([!verifyReceipt(candidate),result.status===1 && result.stdout.includes("REJECTED")])
  }
  assert.deepEqual(rejected,Array(5).fill([true,true]))
})

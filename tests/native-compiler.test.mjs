import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import { createHash } from "node:crypto"
import { compileNative, compilerRequest } from "../lib/horus/native-server.ts"
import { nativeIntent } from "../lib/horus/native-client.ts"
import { validateNativeResult } from "../lib/horus/native-contract.ts"
import { StorageError } from "../lib/neon/database.ts"

const source = readFileSync("tools/horus-compiler/bell.dna", "utf8")
const input = {source, mode:"verify", shots:512, seed:42}
const native = { skip: !existsSync("build/horus-native") && "Run pnpm native:prepare on Linux x64" }
const origin = "https://www.quantumagentlab.com"
const request = (body = input, headers = {}) => new Request(origin+"/api/horus/compiler", {
  method:"POST", headers:{origin, "Content-Type":"application/json", ...headers},
  body: typeof body === "string" ? body : JSON.stringify(body),
})
const compile = data => compileNative(data, AbortSignal.timeout(12_000))

test("explicit /assist circuit commands take precedence over model routing", () => {
  for (const [task, mode] of Object.entries({
    "/assist compile":"compile","/assist simulate my circuit":"simulate","/assist verify":"verify",
    "/assist compile, simulate and verify":"verify", "/assist qir":"compile", "/assist stim":"simulate",
    "/assist please compile and simulate":"simulate", "explain /assist verify":null,
    "/assist explain QIR":null, "/assist implement a compiler":null, "/run stim":null,
  })) assert.equal(nativeIntent(task), mode, task)
})

test("origin, schema, private text, auth, role and quota fail closed before native invocation", async () => {
  let checks = 0
  const deny = async () => { checks++; return {canChat:false} }
  for (const [body, headers, status] of [
    [input,{origin:"https://other.test"},403], [input,{authorization:"Bearer ignored"},401],
    [input,{"content-type":"text/plain"},415], ['{"shots":1,"shots":2}',{},400],
    ...[{provider:"ibm"},{model:"paid"},{mode:"run"},{ir:{}},{command:"ls"},{seed:2**32},
      {shots:0},{shots:4097},{shots:1.5},{source:" "},{source:"// secret=synthetic"},
      {source:"界".repeat(22000)}].map(p => [{...input,...p},{},400]),
  ]) assert.equal((await compilerRequest(request(body,headers),deny)).status,status)
  assert.equal(checks,0)
  assert.equal((await compilerRequest(request(),deny)).status,403)
  const noLogin = await compilerRequest(request(),async()=>{throw new StorageError("UNAUTHORIZED",401)})
  assert.equal(noLogin.status,401)
  const reserved = []
  const quota = async () => ({canChat:true,reserve:async n => {reserved.push(n); return false}})
  assert.equal((await compilerRequest(request(),quota)).status,429)
  assert.equal((await compilerRequest(request({...input,mode:"compile"}),quota)).status,429)
  assert.deepEqual(reserved,[512,0])
  await assert.rejects(compileNative(input,AbortSignal.abort()), {name:"AbortError"})
})

test("Rust QIR, native Stim and independent support verification bind the exact unsaved source",native,async () => {
  const approved = async () => ({canChat:true,reserve: async n => n===512})
  const response = await compilerRequest(request(),approved)
  assert.equal(response.status,200)
  assert.match(response.headers.get("cache-control"),/no-store/)
  const result = await validateNativeResult(input,await response.json())
  assert.equal(result.sourceSha256,createHash("sha256").update(source).digest("hex"))
  assert.equal(result.counts["00"]+result.counts["11"],512)
  assert.deepEqual(result.support,{randomBits:1,checkedOutcomes:2})
  assert.deepEqual(result.slots,[1,0])
  assert.equal(JSON.parse(result.files["receipt.json"]).record.hardware,false)
  assert.equal((await compile(input)).receiptSha256,result.receiptSha256)
  for (const name of Object.keys(result.files)) {
    const copy = structuredClone(result)
    copy.files[name] = "a"+copy.files[name]
    await assert.rejects(validateNativeResult(input,copy))
  }
  for (const patch of [{shots:3},{slots:[0,1]},{counts:{"01":512}},{support:null},{receiptSha256:"0".repeat(64)}]) {
    await assert.rejects(validateNativeResult(input,{...result,...patch}))
  }
  await assert.rejects(validateNativeResult({...input,source:source+" "},result))
  await assert.rejects(validateNativeResult({...input,mode:"simulate"},result))
})

test("no implicit measurements or partial sampling, explicit statevector routing",native,async()=>{
  const qasm="OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\n"
  const dry=await compile({...input,mode:"compile"})
  assert.equal(dry.counts,null)
  assert.equal(dry.shots,0)
  const first=await compile({...input,source:qasm+"h q[0];"})
  assert.equal(first.counts,null)
  assert.match(first.skipReason,/measurement/)
  const t=await compile({...input,source:qasm+"t q[0];\nc[1] = measure q[0];"})
  assert.deepEqual(t.counts,{"0":512})
  assert.equal(t.engine,"statevector")
  assert.equal(t.skipReason,null)
  assert.equal(t.stats.replayed,true)
  assert.ok(t.files["circuit.bc"] && !t.files["circuit.stim"])
  const flip=await compile({...input,source:qasm+"x q[1];\nc[0] = measure q[1];\nc[1] = measure q[0];"})
  assert.deepEqual(flip.counts,{"01":512})
  const reset=await compile({...input,source:qasm+"reset q[0];"})
  assert.equal(reset.engine,null)
  assert.match(reset.skipReason,/measurement/)
  const mid=await compile({...input,source:qasm+"c[1] = measure q[0];\nx q[0];"})
  assert.deepEqual(mid.counts,{"0":512})
  assert.equal(mid.dynamic,true)
  assert.ok(!mid.files["circuit.bc"])
  await assert.rejects(compile({...input,source:qasm+"clearly invalid"}),{status:422})
})

test("200-wire GHZ runs without an exponential statevector",native,async()=>{
  const ghz = "OPENQASM 3.0;\nqubit[200] q;\nbit[200] c;\nh q[0];\n"+
    Array.from({length:199},(_,i)=>"cx q[0], q["+(i+1)+"];").join("\n")+"\nmeasure q -> c;"
  const result=await compile({...input,source:ghz})
  assert.equal(result.support.randomBits,1)
  assert.equal(result.counts["0".repeat(200)]+result.counts["1".repeat(200)],512)
})

test("worker transport permits only the pinned native executable and no shell", () => {
  const transport = readFileSync("tools/horus-compiler/worker.ts","utf8")
  assert.match(transport,/const executable = join\(process.cwd\(\), "build\/horus-native"\)/)
  assert.match(transport,/if \(actual !== pin\.sha256\) throw/)
  assert.match(transport,/const executable = await verifiedWorker\(\)/)
  assert.equal(transport.match(/\bexecFile\(/g)?.length,1)
  assert.match(transport,/execFile\(executable, \[\], \{\s*shell: false, encoding: "utf8", env: \{ NODE_ENV: "production" \}/)
  assert.match(transport,/child.stdin\?\.end\(body\)/)
  assert.doesNotMatch(transport,/process\.env|\.\.\.|\b(?:spawn|exec|eval|fork|execSync|spawnSync|execFileSync)\b/)
})

test("dynamic QEC stays on the Workbench profile and binds each measurement, reset, and branch", async () => {
  const source = `OPENQASM 3.0;
qubit[2] q;
bit[3] c;
h q[0];
cx q[0], q[1];
c[2] = measure q[0];
reset q[0];
if (c[2]) x q[1];
c[1] = measure q[0];
c[0] = measure q[1];`
  const req = { ...input, source }
  const usage = []
  const allow = async () => ({ canChat:true, reserve: async shots => { usage.push(shots); return true } })
  const response = await compilerRequest(request(req), allow)
  assert.equal(response.status,200)
  const verified = await validateNativeResult(req,await response.json())
  const {files,stats,counts} = verified
  assert.deepEqual(Object.keys(files).sort(),
    ["circuit.ir.json","circuit.qasm","counts.json","manifest.json","receipt.json","statevector.json"])
  const {record} = JSON.parse(files["receipt.json"])
  assert.equal(record.engine,"statevector")
  assert.equal(record.simulator,"qal-assist-statevector/1.0")
  assert.equal(record.verification,"seeded-replay-and-norm")
  assert.equal(record.llvm,null)
  assert.equal(record.stim,null)
  assert.equal(record.hardware,false)
  assert.equal(record.profile,"Workbench OpenQASM 3")
  assert.equal(counts["000"] + counts["100"],input.shots)
  assert.equal(stats.conditions[0].firedShots,counts["100"])
  assert.equal(stats.resets[0].firedShots,input.shots)
  assert.equal((await compile({...req,source:files["circuit.qasm"]})).stats.conditions[0].firedShots,counts["100"])
  const sim = await (await compilerRequest(request({...req,mode:"simulate"}),allow)).json()
  assert.deepEqual(sim.counts,counts)
  assert.equal(sim.stats.replayed,false)
  const dry = await (await compilerRequest(request({...req,mode:"compile"}),allow)).json()
  assert.equal(dry.engine,null)
  assert.equal(dry.shots,0)
  assert.equal(dry.files["statevector.json"],undefined)
  assert.deepEqual(usage,[512,512,0])

  // Removing just the recovery gate must retain the syndrome split while
  // exposing a wrong data bit on every shot in the nonzero branch.
  const control = await compile({...req, source:source.replace("if (c[2]) x q[1];", "")})
  assert.ok(counts["000"] > 0 && counts["100"] > 0)
  assert.deepEqual(control.counts,{"000":counts["000"],"101":counts["100"]})
  assert.deepEqual(control.stats.conditions,[])
  assert.deepEqual(control.stats.resets,stats.resets)
  assert.notEqual(control.receiptSha256,verified.receiptSha256)

  for (const patch of [{stats:null}, {stats:{...stats,replayed:false}}, {engine:"stim"}, {dynamic:false},
    {slots:[0,1,2]}, {workbenchIR:false}, {support:{randomBits:1,checkedOutcomes:2}}]) {
    await assert.rejects(validateNativeResult(req,{...verified,...patch}))
  }
  for (const name of [...Object.keys(files), "circuit.bc", "circuit.stim"]) {
    await assert.rejects(validateNativeResult(req,{...verified,files:{...files,[name]:"{}"}}))
  }
})

test("statevector quota is reserved once and oversized trajectories are refused before reservation",async()=>{
  const calls=[]
  const deny=async()=>({canChat:true,reserve:async n=>{calls.push(n);return false}})
  for (const gate of ["t q[0];", "reset q[0];"]) {
    const qasm = n=>"OPENQASM 3.0; qubit["+n+"] q; bit[1] c; "+gate+" c[0] = measure q[0];"
    assert.equal((await compilerRequest(request({...input,source:qasm(13)}),deny)).status,422)
    assert.equal((await compilerRequest(request({...input,source:qasm(2)}),deny)).status,429)
  }
  const large = "OPENQASM 3.0; qubit[12] q; bit[1] c; reset q[0]; "+"t q[0];".repeat(20)+" c[0] = measure q[0];"
  assert.equal((await compilerRequest(request({...input,source:large,shots:4096}),deny)).status,422)
  assert.deepEqual(calls,[512,512])
})

test("phase is preserved in Workbench IR and Clifford receipts retain their original schema", native, async()=>{
  const phase = "OPENQASM 3.0; qubit[1] q; bit[1] c; h q[0]; p(pi) q[0]; h q[0]; measure q -> c;"
  const result = await compile({...input,source:phase})
  assert.equal(result.dynamic,false)
  assert.equal(result.engine,"statevector")
  assert.deepEqual(result.counts,{"1":512})
  assert.equal(JSON.parse(result.files["circuit.ir.json"]).gates[1].op,"p")
  assert.equal(result.files["circuit.bc"],undefined)
  const bell = await compile({...input,shots:1024})
  assert.equal(bell.engine,"stim")
  assert.equal(JSON.parse(bell.files["receipt.json"]).record.schema,"qal.native.v1")
})

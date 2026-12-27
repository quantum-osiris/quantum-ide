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

test("no implicit measurements, approximations, resets or partial sampling",native,async()=>{
  const qasm="OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\n"
  const dry=await compile({...input,mode:"compile"})
  assert.equal(dry.counts,null)
  assert.equal(dry.shots,0)
  const first=await compile({...input,source:qasm+"h q[0];"})
  assert.equal(first.counts,null)
  assert.match(first.skipReason,/measurement/)
  const t=await compile({...input,source:qasm+"t q[0];\nc[1] = measure q[0];"})
  assert.equal(t.counts,null)
  assert.match(t.skipReason,/outside/)
  assert.ok(t.files["circuit.bc"] && !t.files["circuit.stim"])
  const flip=await compile({...input,source:qasm+"x q[1];\nc[0] = measure q[1];\nc[1] = measure q[0];"})
  assert.deepEqual(flip.counts,{"01":512})
  for (const program of ["reset q[0];","clearly invalid","c[1] = measure q[0];\nx q[0];"]) {
    await assert.rejects(compile({...input,source:qasm+program}),{status:422})
  }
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

import { strict as assert } from "node:assert"
import { test } from "node:test"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { executeLocal, tick } from "../infra/workers/neon/cli.mjs"
import { verifyNeonBatch, computeOutputSha256 } from "../scripts/osiris-verification.mjs"

const source = 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0],q[1];\nmeasure q -> c;'
const sha = s => createHash("sha256").update(s).digest("hex")
const file = "bell.qasm"
const shotArgs = ["--shots","64","--noise","ideal","--seed","17"]
function job(command, args = [], content = source) {
  return { id:randomUUID(), command, governance_tier:1, args: {
    argv:[command,file,...args], input:{path:file,content,sha256:sha(content)},
  } }
}

test("frozen [SIM] jobs use the deterministic local engine and explicit output parity contract", t => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("External request") })
  const sim = job("sim",shotArgs)
  const result = executeLocal(sim)
  assert.match(result.stdout,/^\[SIM\] BUILTIN_SERVER_SIMULATOR hardware=false/)
  assert.match(result.stdout,/STABILIZER_TABLEAU shots=64 seed=17 noise=ideal/)
  const counts = JSON.parse(/^\[counts\] (.*)$/m.exec(result.stdout)[1])
  assert.equal(counts["00"] + counts["11"],64)
  assert.equal(result.artifact_sha256,computeOutputSha256(sim.args.argv,result.stdout,""))
  assert.equal(result.result_sha256,executeLocal(sim).result_sha256)
  assert.equal(result.artifact_sha256,executeLocal(sim).artifact_sha256)
  assert.match(executeLocal(job("sim",shotArgs,source.replace("h q[0];","h q[0];\nt q[0];"))).stdout,/statevector/)
  assert.match(executeLocal(job("compile",["--target","openqasm3"])).stdout,/OPENQASM 3/)
  assert.match(executeLocal(job("inspect")).stdout,/qubits=2/)
  assert.equal(globalThis.fetch.mock.callCount(),0)
})

test("CLI refuses invalid input, untrusted arguments, provider calls and clamped shots", () => {
  const tampered = job("sim",shotArgs)
  tampered.args.input.content += " "
  for (const request of [
    tampered,job("submit"),job("agent-council"),job("compile",["--target","qiskit"]),
    {...job("sim",shotArgs), governance_tier:3}, {...job("inspect"), plugin_slug:"plugin"},
    job("sim",[...shotArgs,"--allow-cloud"]),job("sim",["--shots","4097","--noise","heron_r2"]),
    job("inspect",[],"not a circuit"),
  ]) assert.ok(executeLocal(request).error)
})

test("lease failure rolls back without leaking a frozen input or forging a completion", async () => {
  const queries = []
  const db = { async query(sql) {
    queries.push(sql)
    if (sql.includes("lease_simulation")) return { rows:[job("sim",shotArgs)] }
    if (sql.includes("complete_builtin_simulation")) throw new Error("private content")
    return { rows:[] }
  } }
  await assert.rejects(tick(db),/^Error: CLI transaction failed$/)
  assert.equal(queries.at(-1),"rollback")
  assert(!queries.includes("commit"))
  assert(queries.includes("set local role qal_worker"))
})

test("verifier requires an explicit cutoff, binds queued input and result, and rejects parity drift", async () => {
  const input = job("sim",shotArgs)
  const out = executeLocal(input)
  const engine = "BUILTIN_SERVER_SIMULATOR"
  const args = {engine,argv:input.args.argv,input_sha256:input.args.input.sha256,result_sha256:out.result_sha256}
  const run = { org_id:randomUUID(),command:"sim",engine_id:engine,args,exit_code:0,stdout_excerpt:out.stdout,
    stderr_excerpt:"",artifact_sha256:out.artifact_sha256 }
  const records = []
  const since = new Date().toISOString()
  const db = { async query(sql,values) {
    if (sql.includes("from qal.cli_runs")) {
      assert.deepEqual(values,[since])
      assert.match(sql,/r\.created_at >= \$1::timestamptz/)
      assert.match(sql,/r\.engine_id is null and jsonb_typeof\(r\.args\)='array'/)
      return {rows:[run,{...run,args:{...args,input_sha256:sha("wrong")}},
        {...run,args:{...args,result_sha256:sha("wrong")}},
        {...run,stdout_excerpt:run.stdout_excerpt.slice(0,-1)}].map(r=>({...r,id:randomUUID()}))}
    }
    records.push(values)
    return {rowCount:1}
  }}
  const key = randomBytes(32).toString("hex")
  await assert.rejects(verifyNeonBatch(db,key,"fixture"),/cutoff/)
  await assert.rejects(verifyNeonBatch(db,"","fixture",since),/secret/)
  assert.deepEqual(await verifyNeonBatch(db,key,"fixture",since),{ inspected:4,verified:1,failedParity:3,skipped:0 })
  assert.deepEqual(records.map(r=>r[2]),["VERIFIED","FAILED_PARITY","FAILED_PARITY","FAILED_PARITY"])
  assert.equal(records[0][4],run.artifact_sha256)
  assert.notEqual(records[0][3],records[1][3])
})

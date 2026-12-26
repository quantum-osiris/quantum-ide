// Runs exclusively inside the disposable PostgreSQL fixture in check-neon-personal.
import { strict as assert } from "node:assert"
import { createHash, randomUUID, randomBytes } from "node:crypto"
import { Client } from "pg"
import { withWorker } from "../infra/workers/neon/database.mjs"
import { tick as cli } from "../infra/workers/neon/cli.mjs"
import { tick as verify } from "../infra/workers/neon/verifier.mjs"
import { signVerificationRecord } from "./osiris-verification.mjs"

export async function checkNeonFunctionCli({ db, port, password, role, enqueue, org }) {
  const connect = async user => {
    const client = new Client({ user, password, port, host: "127.0.0.1", database: "postgres", ssl: false })
    await client.connect()
    return client
  }
  const query = (sql, params) => db.query(sql, params)
  await query("reset role")
  await query(`create role qal_fn_cli login noinherit password '${password}'; grant qal_worker to qal_fn_cli;
    create role qal_fn_verifier login noinherit password '${password}'; grant qal_verifier to qal_fn_verifier`)
  const worker = await connect("qal_fn_cli")
  const verifier = await connect("qal_fn_verifier")
  // Exercise the production preflight query on real no-inherit logins while
  // pinning the socket to this isolated database, regardless of environment.
  class Loopback extends Client {
    constructor({ user }) {
      super({ user, password, port, host: "127.0.0.1", database: "postgres", ssl: false })
    }
  }
  const invoke = (kind, handler) => withWorker(kind, handler, {
    QAL_WORKER_URL: `postgres://qal_fn_${kind}:fixture@ep-test${kind === "cli" ? "-pooler" : ""}.neon.tech/quantum_lab`,
  }, Loopback)
  const secret = randomBytes(32).toString("hex")
  const initialCutoff = process.env.OSIRIS_VERIFIER_NOT_BEFORE
  const initialSecret = process.env.OSIRIS_VERIFIER_HMAC_SECRET
  const restore = (name, prior) => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior }
  try {
    process.env.OSIRIS_VERIFIER_HMAC_SECRET = secret
    process.env.OSIRIS_VERIFIER_NOT_BEFORE = (await query("select now() as ts")).rows[0].ts.toISOString()
    const id = randomUUID()
    const content = 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0],q[1];\nmeasure q -> c;'
    const input = { path: "bell.qasm", content, sha256: createHash("sha256").update(content).digest("hex") }
    const argv = ["sim",input.path,"--shots","64","--noise","ideal","--seed","17"]
    await role()
    await enqueue(id, "sim", { argv, input })
    const finish = "select qal.complete_builtin_simulation(null,null,'{}')"
    await assert.rejects(query(finish), { code: "42501" })
    await assert.rejects(verifier.query(finish), { code: "42501" })
    await assert.rejects(worker.query("select * from qal.verified_dispositions"), { code: "42501" })
    await assert.rejects(cli(verifier), /CLI transaction failed/)
    await assert.rejects(verify(worker), /Verifier transaction failed/)
    // A failed connection after a claim must not strand a running job.
    await worker.query("begin")
    await worker.query("set local role qal_worker")
    assert.equal((await worker.query("select * from qal.lease_simulation('neon-cli:test',4,null)")).rows[0].id,id)
    await assert.rejects(worker.query("select qal.complete_builtin_simulation($1,'neon-cli:foreign','{}')",[id]), { code:"55000" })
    await worker.query("rollback")
    assert.deepEqual(await invoke("cli",cli), { claimed:1, completed:1, refused:0 })
    assert.deepEqual(await cli(worker), { claimed:0, completed:0, refused:0 })
    const run = (await query("select * from qal.cli_runs where id=$1",[id])).rows[0]
    assert.equal(run.engine_id,"BUILTIN_SERVER_SIMULATOR")
    assert.equal(run.args.input_sha256,input.sha256)
    assert.deepEqual(run.args.argv,argv)
    assert(!run.args.input)
    assert.equal(run.hardware,false)
    assert.equal(run.shots_used,64)
    assert.match(run.stdout_excerpt,/STABILIZER_TABLEAU/)
    assert.deepEqual(await invoke("verifier",verify), { inspected:1, verified:1, skipped:0, failedParity:0 })
    assert.deepEqual(await verify(verifier), { inspected:0, verified:0, skipped:0, failedParity:0 })
    const proof = (await query("select * from qal.verified_dispositions where cli_run_id=$1",[id])).rows[0]
    assert.equal(proof.output_sha256,run.artifact_sha256)
    assert.equal(proof.verifier_signature,signVerificationRecord({
      orgId:org, cliRunId:id, verifiedStatus:"VERIFIED",inputSha256:proof.input_sha256,
      outputSha256:run.artifact_sha256,verifierId:proof.verifier_id,
    },secret))
    const bad = randomUUID()
    await enqueue(bad,"sim",{ argv, input:{ ...input, content:"modified" } })
    assert.deepEqual(await cli(worker), { claimed:1,completed:0,refused:1 })
    assert.equal((await query("select status from qal.cli_job_queue where id=$1",[bad])).rows[0].status,"dead_letter")
    await query("reset role")
    assert.equal(+(await query("select shots_used from qal.org_usage_ledger where org_id=$1",[org])).rows[0].shots_used,64)
    await query("update qal.organizations set monthly_shot_quota=64 where id=$1",[org])
    await role()
    const limited = randomUUID()
    await enqueue(limited,"sim",{argv,input})
    assert.deepEqual(await cli(worker), { claimed:1,completed:0,refused:1 })
    assert.equal((await query("select error_message from qal.cli_job_queue where id=$1",[limited])).rows[0].error_message,"QUOTA_EXCEEDED")
    assert.equal((await query("select id from qal.cli_runs where id in ($1,$2)",[limited,bad])).rowCount,0)
    console.log("PASS [SIM] Neon CLI → immutable receipt → independent HMAC parity, replay, quota and role guards")
  } finally {
    await Promise.all([worker.end(),verifier.end()])
    restore("OSIRIS_VERIFIER_HMAC_SECRET",initialSecret)
    restore("OSIRIS_VERIFIER_NOT_BEFORE",initialCutoff)
  }
}

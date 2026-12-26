/** Server and standalone Node worker only. Never use a web or migration credential. */
import { Pool } from "pg"
import { pgConfig, StorageError } from "./database.ts"

type Worker = "cli" | "bluequbit"
const pools = new Map<Worker, Pool>()

export async function workerQuery(kind: Worker, statement: string, params: unknown[]) {
  let pool = pools.get(kind)
  if (!pool) {
    const url = kind === "cli" ? process.env.NEON_WORKER_DATABASE_URL : process.env.NEON_BLUEQUBIT_WORKER_DATABASE_URL
    const localFixture = !process.env.VERCEL && process.env.NODE_ENV === "test" && process.env.QAL_LOCAL_PG_TEST === "1"
    pool = new Pool(pgConfig(url, localFixture))
    pool.on("error", () => console.error("NEON_WORKER_CONNECTION_LOST"))
    pools.set(kind, pool)
  }
  const conn = await pool.connect()
  let destroy = false
  try {
    await conn.query("begin")
    const { rows } = await conn.query(
      `select rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication
       or pg_has_role(current_user,'qal_import','member') or pg_has_role(current_user,'qal_app','member')
       or pg_has_role(current_user,$1::name,'member')
       or exists(select 1 from pg_namespace where nspname in ('qal','qal_bq') and nspowner=r.oid)
       or exists(select 1 from pg_roles n where n.rolname='neon_superuser' and pg_has_role(current_user,n.oid,'member'))
       as unsafe from pg_roles r where rolname=current_user`,
      [kind === "cli" ? "qal_bq_worker" : "qal_worker"],
    )
    if (rows[0]?.unsafe !== false) throw new StorageError("NEON_UNSAFE_WORKER_LOGIN")
    await conn.query(kind === "cli" ? "set local role qal_worker" : "set local role qal_bq_worker")
    await conn.query("set local statement_timeout='7s'")
    const result = await conn.query(statement, params)
    if ((await conn.query("commit")).command !== "COMMIT") throw new StorageError("NEON_WORKER_TRANSACTION_ABORTED")
    return result.rows
  } catch (error) {
    try { await conn.query("rollback") } catch { destroy = true }
    throw error
  } finally {
    conn.release(destroy)
  }
}

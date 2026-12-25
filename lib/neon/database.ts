/** Server-side only. Tenant context comes from authenticated workspace membership, never a request header. */
import { Pool, type PoolClient, type PoolConfig } from "pg"

export interface Principal {
  userId: string
  memberships: Record<string, string>
}
export type SqlClient = Pick<PoolClient, "query">

export class StorageError extends Error {
  readonly status: number
  constructor(code: string, status = 503) {
    super(code)
    this.status = status
  }
}

export function pgConfig(raw: string | undefined, local = false, direct = false): PoolConfig {
  if (!raw) throw new StorageError("NEON_UNCONFIGURED")
  const u = new URL(raw)
  const loopback = local && u.hostname === "127.0.0.1"
  // Use explicit fields: never let query parameters override certificate verification or read a local file.
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    !u.username ||
    !u.password ||
    !/^\/[^/]+$/.test(u.pathname) ||
    (!loopback &&
      (!/^[a-z0-9.-]+\.neon\.tech$/.test(u.hostname) ||
        u.hostname.split(".")[0].endsWith("-pooler") === direct))
  ) {
    throw new StorageError("NEON_INVALID_ENDPOINT")
  }
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.slice(1)),
    ssl: loopback ? false : { rejectUnauthorized: true, servername: u.hostname },
    enableChannelBinding: !loopback,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    max: 3,
    allowExitOnIdle: true,
    application_name: "qal-workspace",
  }
}

let instance: Pool | undefined
export function appPool(): Pool {
  if (!instance) {
    instance = new Pool(
      pgConfig(
        process.env.NEON_DATABASE_URL,
        !process.env.VERCEL && process.env.NODE_ENV !== "production" && process.env.QAL_LOCAL_PG_TEST === "1",
      ),
    )
    instance.on("error", () => console.error("QAL_IDLE_DATABASE_CONNECTION_LOST"))
  }
  return instance
}

export async function transact<T>(
  actor: Principal,
  operation: (tx: SqlClient) => Promise<T>,
  pool: Pool = appPool(),
): Promise<T> {
  const conn = await pool.connect()
  let destroy = false
  try {
    await conn.query("BEGIN ISOLATION LEVEL READ COMMITTED")
    // Never accept a migration connection in the application.
    const { rows } = await conn.query(`select rolsuper or rolbypassrls or rolcreaterole or rolcreatedb
      or pg_has_role(current_user,'qal_import','member') or rolreplication
      or exists (select 1 from pg_namespace where nspname='qal' and nspowner=r.oid)
      or exists(select 1 from pg_roles n where n.rolname='neon_superuser' and pg_has_role(current_user,n.oid,'member')) as unsafe
      from pg_roles r where rolname=current_user`)
    if (rows[0]?.unsafe !== false) throw new StorageError("NEON_UNSAFE_LOGIN")
    await conn.query("SET LOCAL ROLE qal_app")
    await conn.query(
      `select set_config('search_path','pg_catalog,qal,public',true),
      set_config('statement_timeout','7000',true),set_config('lock_timeout','3000',true),
      set_config('idle_in_transaction_session_timeout','15000',true),
      set_config('qal.actor',$1,true),set_config('qal.memberships',$2,true)`,
      [actor.userId, JSON.stringify(actor.memberships)],
    )
    const result = await operation(conn)
    // The research dispatcher returns error responses for domain failures after some writes.
    const abort = result instanceof Response && !result.ok
    const complete = await conn.query(abort ? "ROLLBACK" : "COMMIT")
    if (!abort && complete.command !== "COMMIT") throw new StorageError("NEON_TRANSACTION_ABORTED")
    return result
  } catch (error) {
    try {
      await conn.query("ROLLBACK")
    } catch {
      destroy = true
    }
    throw error
  } finally {
    conn.release(destroy)
  }
}

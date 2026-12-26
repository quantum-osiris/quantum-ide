import { Client } from "pg"
import { pgConfig } from "../../../lib/neon/database.ts"

// Do not use the branch-owner DATABASE_URL injected by the Functions runtime.
const roles = { cli: "qal_worker", verifier: "qal_verifier" }
export async function withWorker(kind, tick, env = process.env, Driver = Client) {
  if (!Object.hasOwn(roles, kind)) throw new Error("Not a database worker")
  const config = pgConfig(env.QAL_WORKER_URL, false, kind === "verifier")
  if (config.user !== "qal_fn_" + kind || config.database !== "quantum_lab") throw new Error("Wrong login")
  const db = new Driver({ ...config, application_name: "qal-" + kind })
  db.on("error", () => {}) // never log low-level connection details
  try {
    await db.connect()
    const { rows } = await db.query(
      `select session_user = current_user and current_user = $1
        and not (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication or rolinherit)
        and not exists(select from pg_namespace where nspname in ('qal','qal_bq','qal_transition') and nspowner=p.oid)
        and (select array_agg(roleid) from pg_auth_members where member=p.oid) = array[$2::regrole::oid]
        as safe from pg_roles p where rolname=current_user`, [config.user, roles[kind]])
    if (rows[0]?.safe !== true) throw new Error("Unsafe worker membership")
    return await tick(db)
  } finally {
    await db.end().catch(() => {})
  }
}

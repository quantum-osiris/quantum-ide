// One organization and one repeatable-read source snapshot. The default is compare-only.
// Run from a trusted migration host. No passwords, project identifiers or content on stdout.
import { Client } from "pg"
import { pgConfig } from "../lib/neon/database.ts"

const local = process.env.QAL_LOCAL_PG_TEST === "1" && !process.env.VERCEL
const scope = process.env.QAL_IMPORT_ORG
const apply = process.argv[2] === "--apply"
const columns =
  "id,org_id,workspace_id,created_by,name,description,language,source_code,compiled_qasm,zenodo_doi,archived,created_at,updated_at"

function config() {
  if (
    process.env.VERCEL ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(scope ?? "") ||
    process.argv.length > 3 ||
    (process.argv[2] && !apply && process.argv[2] !== "--check")
  ) {
    throw new Error("INVALID_IMPORT_SCOPE")
  }
  const db = new URL(process.env.QAL_SOURCE_READ_URL)
  const loopback = local && db.hostname === "127.0.0.1"
  if (
    !["postgres:", "postgresql:"].includes(db.protocol) ||
    !db.username ||
    !db.password ||
    !/^\/[^/]+$/.test(db.pathname) ||
    (!loopback &&
      (!/^(db\.[a-z0-9-]+\.supabase\.co|[a-z0-9-]+\.pooler\.supabase\.com)$/.test(db.hostname) ||
        Number(db.port || 5432) !== 5432))
  )
    throw new Error("INVALID_SOURCE")
  const target = pgConfig(process.env.QAL_IMPORT_DIRECT_URL, local, true)
  if (
    loopback !== (target.host === "127.0.0.1") ||
    (!loopback && process.env.QAL_IMPORT_ENDPOINT !== target.host.split(".")[0])
  )
    throw new Error("INVALID_TARGET")
  return [
    new Client({
      host: db.hostname,
      port: Number(db.port || 5432),
      user: decodeURIComponent(db.username),
      password: decodeURIComponent(db.password),
      database: decodeURIComponent(db.pathname.slice(1)),
      ssl: loopback ? false : { rejectUnauthorized: true, servername: db.hostname },
      connectionTimeoutMillis: 5000,
    }),
    new Client(target),
  ]
}

async function transfer() {
  const [source, target] = config()
  let scanned = 0,
    inserted = 0,
    cursor = null
  try {
    await source.connect()
    await target.connect()
    await source.query("begin isolation level repeatable read read only")
    await target.query(apply ? "begin" : "begin isolation level repeatable read read only")
    for (const db of [source, target]) {
      await db.query(
        "set local statement_timeout='30s'; set local lock_timeout='5s'; set local time zone 'UTC'",
      )
    }
    // Refuse a source login subject to a partial row policy, which could report false parity.
    if ((await source.query("select row_security_active('public.projects') as partial")).rows[0].partial)
      throw new Error("PARTIAL_VISIBILITY")
    await target.query("set local role qal_import")
    await target.query("select set_config('qal.import_org',$1,true)", [scope])
    if (apply)
      await target.query("select pg_advisory_xact_lock(hashtextextended($1,4))", [scope.toLowerCase()])
    for (;;) {
      const rows = (
        await source.query(
          `select to_jsonb(p) as row from
        (select ` +
            columns +
            ` from public.projects where org_id=$1 and ($2::uuid is null or id>$2)
         order by id limit 100) p`,
          [scope, cursor],
        )
      ).rows
      if (!rows.length) break
      for (const { row } of rows) {
        const data = JSON.stringify(row)
        if (apply) {
          await target.query("select set_config('qal.actor',$1,true)", [row.created_by])
          const added = await target.query(
            `insert into qal.projects (` +
              columns +
              `)
            select ` +
              columns +
              ` from jsonb_populate_record(null::qal.projects,$1::jsonb)
            on conflict(id) do nothing`,
            [data],
          )
          if (added.rowCount) {
            await target.query("insert into qal.project_sync(org_id,project_id,revision) values($1,$2,1)", [
              scope,
              row.id,
            ])
            inserted++
          }
        }
        // Compare full values in PostgreSQL to preserve microsecond timestamps and SQL NULLs.
        const checked = await target.query(
          `select (to_jsonb(p)-'revision')=$3::jsonb and
          coalesce(s.revision=p.revision,false) as equal from qal.projects p left join qal.project_sync s
          on p.org_id=s.org_id and p.id=s.project_id where p.org_id=$1 and p.id=$2`,
          [scope, row.id, data],
        )
        if (checked.rows[0]?.equal !== true) throw new Error("MISSING_OR_DIFFERENT")
        scanned++
        cursor = row.id
      }
    }
    const count = Number(
      (await target.query("select count(*) n from qal.projects where org_id=$1", [scope])).rows[0].n,
    )
    if (count !== scanned) throw new Error("EXTRA_DESTINATION_ROWS")
    await source.query("commit")
    const finish = await target.query("commit")
    if (finish.command !== "COMMIT") throw new Error("ABORTED")
    console.log(JSON.stringify({ action: apply ? "apply" : "check", scanned, inserted, parity: true }))
  } finally {
    // Disconnect aborts both outstanding transactions even after a transport failure.
    await Promise.allSettled([source.end(), target.end()])
  }
}
try {
  await transfer()
} catch (error) {
  const safe = [
    "INVALID_IMPORT_SCOPE",
    "INVALID_SOURCE",
    "INVALID_TARGET",
    "PARTIAL_VISIBILITY",
    "MISSING_OR_DIFFERENT",
    "EXTRA_DESTINATION_ROWS",
    "ABORTED",
  ]
  console.error(
    "Transfer stopped",
    safe.includes(error.message) ? error.message : "CHECK_ROLES_TLS_AND_SCHEMA",
  )
  process.exitCode = 1
}

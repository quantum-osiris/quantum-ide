// Requires an authenticated neonctl 9.23 CLI in the operator's own environment.
// No branch reuse. Never accept a production connection as a test target.
import { execFileSync } from "node:child_process"
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { Client } from "pg"
import { pgConfig } from "../lib/neon/database.ts"

const salt = randomBytes(8).toString("hex")
const database = "qal_test_" + salt
const login = "qal_user_" + salt
const password = randomBytes(32).toString("hex")
let stage = "preflight"

// PostgreSQL SCRAM verifier for a random ASCII-only credential. The password never occurs in SQL.
function verifier() {
  const nonce = randomBytes(16)
  const salted = pbkdf2Sync(password, nonce, 4096, 32, "sha256")
  const derive = (label) => createHmac("sha256", salted).update(label).digest()
  return (
    "SCRAM-SHA-256$4096:" +
    nonce.toString("base64") +
    "$" +
    createHash("sha256").update(derive("Client Key")).digest("base64") +
    ":" +
    derive("Server Key").toString("base64")
  )
}
async function admin(config, operation) {
  const db = new Client(config)
  try {
    await db.connect()
    await operation(db)
  } finally {
    await db.end()
  }
}
async function provision() {
  if (process.env.VERCEL) throw new Error()
  if (process.argv.length === 3 && process.argv[2] === "--local" && process.env.QAL_LOCAL_PG_TEST === "1") {
    const direct = new URL(process.env.QAL_LOCAL_ADMIN_URL)
    if (direct.hostname !== "127.0.0.1") throw new Error()
    return { direct, local: true }
  }
  if (process.argv.length !== 2 || process.env.QAL_LOCAL_PG_TEST) throw new Error()
  const project = process.env.NEON_PROJECT_ID,
    parent = process.env.NEON_PARENT_BRANCH_ID
  if (!/^[a-z0-9][a-z0-9-]{3,99}$/.test(project ?? "") || !/^br-[a-z0-9-]{5,99}$/.test(parent ?? ""))
    throw new Error()
  const cli = (...args) =>
    execFileSync("neonctl", [...args, "--project-id", project, "--no-color"], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 180000,
    }).trim()
  const name = "qal-check-" + salt
  const expires = new Date(Date.now() + 4 * 3600000).toISOString()
  stage = "create a new expiring schema-only branch"
  const { branch, endpoints } = JSON.parse(
    cli(
      "branches",
      "create",
      "--name",
      name,
      "--parent",
      parent,
      "--expires-at",
      expires,
      "--schema-only",
      "--no-secrets",
      "--output",
      "json",
    ),
  )
  stage = "verify branch, parent and endpoint"
  const ep = endpoints?.[0]
  if (
    !branch ||
    branch.id === parent ||
    branch.name !== name ||
    branch.parent_id !== parent ||
    branch.project_id !== project ||
    branch.default ||
    branch.primary ||
    !branch.expires_at ||
    Math.abs(Date.parse(branch.expires_at) - Date.parse(expires)) > 60000 ||
    !/^br-[a-z0-9-]+$/.test(branch.id) ||
    endpoints?.length !== 1 ||
    ep.branch_id !== branch.id ||
    ep.type !== "read_write" ||
    !/^ep-[a-z0-9-]+$/.test(ep.id)
  )
    throw new Error()
  console.log("Isolated Neon branch", branch.id, "expires", branch.expires_at)
  stage = "obtain direct migration endpoint"
  const direct = new URL(cli("connection-string", branch.id, "--ssl", "verify-full"))
  if (direct.hostname !== ep.host || direct.hostname.split(".")[0] !== ep.id) throw new Error()
  return { direct, local: false }
}

async function run() {
  const { direct, local } = await provision()
  stage = "create an empty synthetic test database"
  const config = pgConfig(direct.toString(), local, true)
  await admin(config, (db) => db.query("create database " + database))
  config.database = database
  stage = "apply migrations and issue a short-lived application login"
  await admin(config, async (db) => {
    for (const file of ["001_neon_research_projects.sql", "002_neon_workspace.sql"])
      await db.query(readFileSync("db/migrations/" + file, "utf8"))
    const until = new Date(Date.now() + 3600000).toISOString()
    await db.query(
      "create role " + login + " login noinherit password '" + verifier() + "' valid until '" + until + "'",
    )
    await db.query("grant qal_app to " + login)
  })
  const endpoint = direct.hostname.split(".")[0]
  const pooled = new URL(direct.protocol + "//" + direct.host + "/" + database)
  if (!local) pooled.hostname = direct.hostname.replace(endpoint + ".", endpoint + "-pooler.")
  pooled.username = login
  pooled.password = password
  const env = Object.fromEntries(
    [
      "PATH",
      "HOME",
      "TMPDIR",
      "TEMP",
      "TMP",
      "NODE_EXTRA_CA_CERTS",
      "NEXT_TURBOPACK_EXPERIMENTAL_USE_SYSTEM_TLS_CERTS",
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  )
  env.NEON_DATABASE_URL = pooled.toString()
  if (local) env.QAL_LOCAL_PG_TEST = "1"
  else env.NEON_TEST_ENDPOINT = endpoint
  // Never give the Next test child an admin URL, PG* owner credentials or Neon API key.
  for (const mode of ["sql", "legacy", "shadow-outage", "primary-outage", "neon"]) {
    const file = mode === "sql" ? "verify-neon.mjs" : "verify-neon-http.mjs"
    env.QAL_HTTP_TEST_MODE = mode
    stage = file + " " + mode
    const result = execFileSync(process.execPath, ["scripts/" + file], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 240000,
    })
    if (file === "verify-neon.mjs") console.log("PASS database groups", JSON.parse(result).passed)
    else {
      const count = result.match(/PASS HTTP (\d+) requests/)
      if (!count) throw new Error()
      console.log("PASS HTTP requests with synthetic identity", mode, count[1])
    }
  }
  console.log(local ? "Local PostgreSQL rehearsal complete" : "Isolated Neon checks complete")
}

try {
  await run()
} catch {
  console.error("Isolated check failed at", stage, ". Credentials and raw subprocess output suppressed.")
  process.exitCode = 1
}

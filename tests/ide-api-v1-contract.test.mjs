import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"

const repoRoot = path.resolve(import.meta.dirname, "..")
const contractPath = path.join(repoRoot, "contracts", "osiris-ide-api-v1.json")
const workbenchPath = path.join(repoRoot, "lib", "osiris", "workbench.ts")

test("REQ-API-1: contracts/osiris-ide-api-v1.json is major version 1 and matches sibling osiris-cli when present", () => {
  assert.ok(fs.existsSync(contractPath), "contracts/osiris-ide-api-v1.json must exist")
  const raw = fs.readFileSync(contractPath, "utf8")
  const contract = JSON.parse(raw)

  const apiVersion = String(contract.api_version ?? contract.info?.version ?? "")
  assert.match(apiVersion, /^1\.\d+\.\d+$/, `Expected 1.x.x api_version, got ${apiVersion}`)

  const siblingPath = path.resolve(repoRoot, "..", "osiris-cli", "docs", "api", "osiris-ide-api-v1.json")
  if (fs.existsSync(siblingPath)) {
    const localDigest = crypto.createHash("sha256").update(raw).digest("hex")
    const siblingDigest = crypto.createHash("sha256").update(fs.readFileSync(siblingPath, "utf8")).digest("hex")
    assert.equal(localDigest, siblingDigest, "Pinned IDE contract drifted from osiris-cli/docs/api/osiris-ide-api-v1.json")
  }
})

test("REQ-API-1: every /api/v1/* path in lib/osiris/workbench.ts is declared in osiris-ide-api-v1.json", () => {
  const contract = JSON.parse(fs.readFileSync(contractPath, "utf8"))
  const workbenchSrc = fs.readFileSync(workbenchPath, "utf8")

  const declaredPaths = new Set()
  const declaredRoutes = new Set()
  const routeContainer = contract.paths ?? contract.routes ?? contract.endpoints ?? {}
  if (Array.isArray(routeContainer)) {
    for (const r of routeContainer) {
      if (r?.path) declaredPaths.add(r.path)
      if (r?.method && r?.path) declaredRoutes.add(`${String(r.method).toUpperCase()} ${r.path}`)
    }
  } else {
    for (const key of Object.keys(routeContainer)) {
      declaredRoutes.add(key)
      declaredPaths.add(key.replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i, ""))
    }
  }
  assert.ok(declaredRoutes.size >= 31, `Expected at least 31 server routes, found ${declaredRoutes.size}`)
  assert.ok(declaredPaths.size >= 31, `Expected at least 31 unique server paths, found ${declaredPaths.size}`)

  const clientMatches = [...workbenchSrc.matchAll(/["'`](\/api\/v1\/[a-z0-9/_-]+)["'`]/gi)].map((m) => m[1])
  assert.ok(clientMatches.length > 0, "Expected /api/v1/* path literals in lib/osiris/workbench.ts")

  for (const clientPath of new Set(clientMatches)) {
    assert.ok(declaredPaths.has(clientPath), `IDE client path ${clientPath} missing from osiris-ide-api-v1.json`)
  }
})

test("REQ-SEC-4 & REQ-PLAN-1..3: apikey.json gitignored, schemas unified, and quarantined constants absent", () => {
  const gitignore = fs.readFileSync(path.join(repoRoot, ".gitignore"), "utf8").split(/\r?\n/)
  assert.ok(gitignore.includes("apikey.json"), "apikey.json must be listed in .gitignore")
  assert.ok(gitignore.includes("*.apikey.json"), "*.apikey.json must be listed in .gitignore")

  const planV1 = fs.readFileSync(path.join(repoRoot, "contracts", "plan_v1.json"), "utf8")
  const pyPlanV1 = fs.readFileSync(path.join(repoRoot, "osiris", "contracts", "plan_schema_v1.json"), "utf8")
  assert.equal(planV1, pyPlanV1, "contracts/plan_v1.json and osiris/contracts/plan_schema_v1.json must be identical")

  for (const rel of ["osiris/planner.py", "lib/osiris/plan.ts"]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), "utf8")
    assert.ok(!src.includes("0.7734"), `Quarantined constant 0.7734 found in ${rel}`)
    assert.ok(!src.includes("0.95"), `Quarantined constant 0.95 found in ${rel}`)
    assert.ok(!src.includes("51.843"), `Quarantined constant 51.843 found in ${rel}`)
    assert.ok(!src.includes(".sovereign_vault"), `Import-time .sovereign_vault reference found in ${rel}`)
  }
})

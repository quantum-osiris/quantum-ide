// API security and boundary contract tests:
// - /api/pqa/verify local-ledger origin enforcement and body-size guard
// - /api/osiris/editor workspace path traversal rejection
// - /api/osiris/workbench/terminal command injection prevention (strict allow-list, no child_process)
// - /api/mcp body-size and auth boundaries
// - Secret-disclosure hygiene across app/api and lib/
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { validPath } from "../lib/osiris/editor-model.ts"
import { checkLocalOrigin } from "../lib/osiris/local-origin.ts"
import { parseVerifyReply } from "../lib/osiris/verify-view.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) walkFiles(full, out)
    else if (/\.(ts|tsx|mjs|js)$/.test(entry)) out.push(full)
  }
  return out
}

test("/api/pqa/verify guards local ledger lookups against cross-origin and DNS-rebinding probes", () => {
  const route = read("app/api/pqa/verify/route.ts")
  assert.match(route, /import \{ checkLocalOrigin \} from "@\/lib\/osiris\/local-origin"/)
  assert.match(route, /if \(workbenchConfigured\(\)\)[\s\S]*checkLocalOrigin\(request\.headers\.get\("host"\), request\.headers\.get\("origin"\)\)/)
  assert.match(route, /UNAUTHORIZED_ORIGIN/)
  assert.match(route, /status:\s*403/)
  assert.match(route, /MAX_VERIFY_BODY_BYTES/)
  assert.match(route, /status:\s*413/)

  // Verify local-origin verdicts for unauthorized callers
  assert.equal(checkLocalOrigin("127.0.0.1:3100", "https://evil.example").ok, false)
  assert.equal(checkLocalOrigin("evil.example:3100", "http://evil.example:3100").ok, false)
  assert.equal(checkLocalOrigin("localhost:3100", "http://localhost:3100").ok, true)

  // Verify UI display model treats UNAUTHORIZED_ORIGIN as not verified
  const parsed = parseVerifyReply({ verified: false, status: "UNAUTHORIZED_ORIGIN", checks: {} })
  assert.equal(parsed?.verified, false)
  assert.match(parsed?.statusText ?? "", /denied/i)
})

test("/api/osiris/editor validates workspace paths against traversal before forwarding to OSIRIS", () => {
  const route = read("app/api/osiris/editor/route.ts")
  assert.match(route, /import \{ validPath \} from "@\/lib\/osiris\/editor-model"/)
  assert.match(route, /case "files\.create":[\s\S]*workspacePath\(body\.path\)/)
  assert.match(route, /case "files\.rename":[\s\S]*workspacePath\(body\.path\)/)

  // Traversal, absolute paths, backslashes, and control chars must all be rejected
  for (const bad of [
    "../etc/passwd",
    "a/../../secret.dna",
    "/etc/passwd",
    "//server/share/a.dna",
    "dir\\file.dna",
    ".hidden/file.dna",
    "a/./b.dna",
    "a/b\x00.dna",
    "",
    " ".repeat(5),
    "a".repeat(201),
  ]) {
    assert.equal(validPath(bad), false, `expected invalid path: ${JSON.stringify(bad)}`)
  }
  for (const good of ["bell.dna", "src/bell.dna", "notebooks/qec_steane-7.dnanb"]) {
    assert.equal(validPath(good), true, `expected valid path: ${good}`)
  }
})

test("API routes and server libs contain zero shell execution or dynamic code evaluation", () => {
  const files = [...walkFiles(path.join(ROOT, "app/api")), ...walkFiles(path.join(ROOT, "lib"))]
  assert.ok(files.length >= 50)
  for (const full of files) {
    const rel = path.relative(ROOT, full)
    const src = readFileSync(full, "utf8")
    assert.doesNotMatch(src, /from\s+["'](?:node:)?child_process["']|require\(["'](?:node:)?child_process["']\)/, `${rel} imports child_process`)
    assert.doesNotMatch(src, /\beval\s*\(|\bnew Function\s*\(/, `${rel} uses dynamic eval`)
  }

  const terminalRoute = read("app/api/osiris/workbench/terminal/route.ts")
  assert.match(terminalRoute, /const COMMANDS = \["help", "status", "repos", "governance", "jobs", "receipts", "claims", "examples"\] as const/)
  assert.match(terminalRoute, /if \(!COMMANDS\.includes\(command as Command\)\)/)
})

test("public POST endpoints enforce request body size limits and no-store cache headers", () => {
  for (const [rel, pattern] of [
    ["app/api/mcp/route.ts", /MAX_MCP_BODY_BYTES/],
    ["app/api/quantum/run/route.ts", /MAX_RUN_BODY_BYTES/],
    ["app/api/osiris/tasks/route.ts", /MAX_TASK_BODY_BYTES/],
    ["app/api/pqa/verify/route.ts", /MAX_VERIFY_BODY_BYTES/],
  ]) {
    const src = read(rel)
    assert.match(src, pattern, `${rel} missing body-size limit`)
    assert.match(src, /status:\s*413/, `${rel} missing 413 response`)
    assert.match(src, /Cache-Control["']?\s*:\s*["']no-store["']/, `${rel} missing no-store header`)
  }
})

test("source tree contains no high-confidence live secret tokens", () => {
  const dirs = ["app", "components", "lib", "scripts"]
  const secretRe = /\b(AKIA[0-9A-Z]{16}|ghp_[0-9A-Za-z]{36}|gho_[0-9A-Za-z]{36}|sk-proj-[0-9A-Za-z_-]{20,}|sbp_[0-9A-Za-z]{20,}|AIza[0-9A-Za-z_-]{35})\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/
  for (const dir of dirs) {
    for (const full of walkFiles(path.join(ROOT, dir))) {
      const rel = path.relative(ROOT, full)
      const src = readFileSync(full, "utf8")
      assert.doesNotMatch(src, secretRe, `potential secret detected in ${rel}`)
    }
  }
})

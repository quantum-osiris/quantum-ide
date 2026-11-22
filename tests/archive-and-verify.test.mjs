// Legacy /archive demo pages are deleted (404); /verify shows only the server's verdict.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { parseVerifyReply, readBundle } from "../lib/osiris/verify-view.ts"

const root = new URL("..", import.meta.url).pathname
const read = (rel) => readFileSync(join(root, rel), "utf8")

function pages(dir, out = []) {
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name)
    if (statSync(join(root, rel)).isDirectory()) pages(rel, out)
    else if (name === "page.tsx") out.push(rel)
  }
  return out
}

test("legacy /archive directory is deleted so deprecated demo routes return 404 (not redirect)", () => {
  assert.equal(existsSync(join(root, "app/archive")), false, "app/archive must be deleted")
  const cfg = read("next.config.mjs")
  assert.doesNotMatch(cfg, /destination:\s*`\/archive\/\$\{r\}`/)
  assert.match(cfg, /Strict-Transport-Security/)
  assert.match(cfg, /X-Content-Type-Options/)
  assert.match(cfg, /frame-ancestors 'none'/)
})

test("no page in app/ generates numbers with Math.random", () => {
  const offenders = pages("app").filter((p) => /Math\.random/.test(read(p)))
  assert.deepEqual(offenders, [])
})

test("live navigation sends Verify Receipt to /verify and contains zero /archive links", () => {
  assert.match(read("components/navigation.tsx"), /href="\/verify"/)
  assert.doesNotMatch(read("components/navigation.tsx"), /\/archive\//)
  assert.doesNotMatch(read("app/capabilities/page.tsx"), /\/archive\//)
  assert.doesNotMatch(read("components/ide-sidebar.tsx"), /\/archive\//)
  assert.doesNotMatch(read("components/ui/command-palette.tsx"), /\/archive\//)
})

test("verify view is true only when the server says verified with INTEGRITY_VERIFIED", () => {
  const base = { verified: true, status: "INTEGRITY_VERIFIED", checks: { manifest_hash: "MATCH", results_integrity: "MATCH", chain_lookup: "MATCH" } }
  assert.equal(parseVerifyReply(base).verified, true)
  assert.equal(parseVerifyReply({ ...base, status: "DIGEST_MISMATCH" }).verified, false)
  assert.equal(parseVerifyReply({ ...base, verified: false }).verified, false)
  assert.equal(parseVerifyReply({ ...base, verified: "true" }), null)
  assert.equal(parseVerifyReply(null), null)
  const off = parseVerifyReply({ verified: false, status: "UNSUPPORTED_LEDGER_UNAVAILABLE", checks: {} })
  assert.match(off.statusText, /not connected/)
  assert.deepEqual(off.checks.map((c) => c.state), ["NOT_PROVIDED", "NOT_PROVIDED", "NOT_PROVIDED"])
  assert.equal(parseVerifyReply({ verified: false, status: "SOMETHING_NEW" }).statusText.includes("not verified"), true)
})

test("bundle reader rejects non-objects before calling the server", () => {
  assert.equal(readBundle("{").ok, false)
  assert.equal(readBundle("[1]").ok, false)
  assert.equal(readBundle('{"experiment_id":"x"}').ok, true)
})

test("no page in app/ presents the refuted Φ / consciousness claims", () => {
  const offenders = pages("app").filter((p) => /0\.7734|conscious/i.test(read(p)))
  assert.deepEqual(offenders, [])
})

test("live editor and iris pages exist cleanly", () => {
  assert.ok(existsSync(join(root, "app/shift-platform/iris/page.tsx")))
  assert.ok(existsSync(join(root, "app/ide-platform/editor/page.tsx")))
  assert.ok(existsSync(join(root, "app/docs/page.tsx")))
  assert.ok(existsSync(join(root, "app/privacy/page.tsx")))
  assert.ok(existsSync(join(root, "app/terms/page.tsx")))
})

test("setup page does not invent a Fold 7 or time in a found device", () => {
  const setup = read("app/setup/page.tsx")
  assert.doesNotMatch(setup, /Fold 7/)
  assert.doesNotMatch(setup, /setTimeout/)
  assert.doesNotMatch(setup, /setInterval/)
  assert.doesNotMatch(setup, /setTimeout\s*\([\s\S]{0,800}setDeviceFound/)
  assert.doesNotMatch(setup, /setInterval\s*\([\s\S]{0,800}setDeviceFound/)
  assert.match(setup, /\/api\/quantum-bridge\/status/)
  assert.match(setup, /not stored/i)
  assert.doesNotMatch(setup, /ibmQuantumToken/)
})

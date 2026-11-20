// Legacy demo pages live under /archive with a banner; /verify shows only the server's verdict.
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { parseVerifyReply, readBundle } from "../lib/osiris/verify-view.ts"

const root = new URL("..", import.meta.url).pathname
const read = (rel) => readFileSync(join(root, rel), "utf8")
const routes = JSON.parse(read("lib/archive-routes.json"))

function pages(dir, out = []) {
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name)
    if (statSync(join(root, rel)).isDirectory()) pages(rel, out)
    else if (name === "page.tsx") out.push(rel)
  }
  return out
}

test("every archived route lives under app/archive and not at its old path", () => {
  assert.ok(routes.length >= 28)
  for (const r of routes) {
    assert.ok(existsSync(join(root, "app/archive", r, "page.tsx")), r)
    assert.ok(!existsSync(join(root, "app", r, "page.tsx")), `${r} still at old path`)
  }
})

test("no page outside /archive generates numbers with Math.random", () => {
  const offenders = pages("app").filter((p) => !p.startsWith("app/archive/") && /Math\.random/.test(read(p)))
  assert.deepEqual(offenders, [])
})

test("archive layout carries the banner and noindex; old URLs redirect", () => {
  const layout = read("app/archive/layout.tsx")
  assert.match(layout, /Legacy demo — simulated numbers\./)
  assert.match(layout, /index: false/)
  const cfg = read("next.config.mjs")
  assert.match(cfg, /archive-routes\.json/)
  assert.match(cfg, /destination: `\/archive\/\$\{r\}`/)
  assert.match(cfg, /permanent: false/)
})

test("live navigation sends Verify Receipt to /verify, not to an archived page", () => {
  assert.match(read("components/navigation.tsx"), /href="\/verify"/)
  assert.doesNotMatch(read("components/navigation.tsx"), /\/archive\//)
  assert.doesNotMatch(read("app/capabilities/page.tsx"), /\/archive\//)
  const palette = read("components/ui/command-palette.tsx")
  for (const m of palette.matchAll(/href: "\/archive\/[^"]+",\s*category: "([^"]+)"/g)) assert.equal(m[1], "Archive (legacy demos)")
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

test("no live page presents the refuted Φ / consciousness claims", () => {
  const offenders = pages("app").filter((p) => !p.startsWith("app/archive/") && /0\.7734|conscious/i.test(read(p)))
  assert.deepEqual(offenders, [])
})

test("archived parents do not drag live subpages along (exact-path redirects)", () => {
  assert.doesNotMatch(read("next.config.mjs"), /\$\{r\}\/:path\*/)
  assert.ok(existsSync(join(root, "app/shift-platform/iris/page.tsx")))
  assert.ok(existsSync(join(root, "app/ide-platform/editor/page.tsx")))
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

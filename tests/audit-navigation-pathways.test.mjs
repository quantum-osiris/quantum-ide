// Research / Engineering / Enterprise pathways (audit 2026-12-20, directive Phase 7; audit/UX_NAVIGATION.md).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { SITE_PATHWAYS } from "../lib/navigation/pathways.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (p) => readFileSync(path.join(ROOT, p), "utf8")
const pageFile = (route) => path.join("app", route === "/" ? "" : route.slice(1), "page.tsx")

test("the three pathways carry every destination the directive lists", () => {
  const byTitle = Object.fromEntries(SITE_PATHWAYS.map((p) => [p.title, p.links.map((l) => l.label)]))
  assert.deepEqual(byTitle.Research, ["Quantum experiments", "Published evidence", "Reproducibility"])
  assert.deepEqual(byTitle.Engineering, ["DNA-Lang", "OpenQASM", "Compiler optimization", "Backend benchmarking"])
  assert.deepEqual(byTitle.Enterprise, ["Multi-tenant governance", "BYOK credentials", "QPU access controls", "Consulting"])
})

test("every pathway link points at an existing page, and every #anchor exists on that page", () => {
  for (const pathway of SITE_PATHWAYS) {
    for (const link of pathway.links) {
      const [route, anchor] = link.href.split("#")
      const file = pageFile(route)
      assert.ok(existsSync(path.join(ROOT, file)), `${link.label}: ${file} missing`)
      if (anchor) assert.match(read(file), new RegExp(`id="${anchor}"`), `${link.label}: #${anchor} not on ${route}`)
    }
  }
})

test("no pathway sends users to the /quantum-hardware page (QAL-UX-003)", () => {
  for (const pathway of SITE_PATHWAYS) for (const link of pathway.links) assert.doesNotMatch(link.href, /quantum-hardware/)
})

test("the full site footer renders the pathways; the compact workbench footer is unchanged", () => {
  const footer = read("components/layout/site-footer.tsx")
  assert.match(footer, /aria-label="Pathways"/)
  assert.match(footer, /SITE_PATHWAYS\.map/)
  const compact = footer.slice(footer.indexOf('if (pathname === "/")'), footer.indexOf("  return (\n    <footer className=\"border-t border-slate-800"))
  assert.doesNotMatch(compact, /SITE_PATHWAYS/)
})

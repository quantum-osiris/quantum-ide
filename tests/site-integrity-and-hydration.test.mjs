// Site integrity & hydration safety regression tests:
// - Every internal href="/..." on live (non-archive) pages/components resolves to a real route or archive redirect
// - Every static /images/* or /fonts/* reference resolves to an existing file in public/
// - No stochastic or wall-clock SSR hydration mismatches in useQuantumState or /shift-platform/iris
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

function collectAppRoutes(dir, prefix = "", out = new Set(["/"])) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === "api") continue
      collectAppRoutes(full, `${prefix}/${name}`, out)
    } else if (name === "page.tsx") {
      out.add(prefix || "/")
    }
  }
  return out
}

function walkLiveCode(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) {
      if (full === path.join(ROOT, "app", "archive")) continue
      walkLiveCode(full, out)
    } else if (/\.(tsx|ts)$/.test(name)) {
      out.push(full)
    }
  }
  return out
}

test("all internal href links across live pages and components resolve to valid routes or existing public files", () => {
  const routes = collectAppRoutes(path.join(ROOT, "app"))
  const broken = []

  for (const full of [...walkLiveCode(path.join(ROOT, "app")), ...walkLiveCode(path.join(ROOT, "components"))]) {
    const rel = path.relative(ROOT, full)
    const src = readFileSync(full, "utf8")
    for (const m of src.matchAll(/href=["'](\/[^"'#?]*)/g)) {
      const target = m[1].replace(/\/$/, "") || "/"
      if (target.startsWith("/api/") || target.startsWith("/_next/")) continue
      const publicRoot = path.join(ROOT, "public")
      const asset = path.resolve(publicRoot, "." + target)
      const publicFile = asset.startsWith(publicRoot + path.sep) && existsSync(asset) && statSync(asset).isFile()
      if (!routes.has(target) && !publicFile) {
        broken.push(`${rel} -> ${m[1]}`)
      }
    }
  }

  assert.deepEqual(broken, [])
})

test("all static /images and /fonts asset references exist under public/", () => {
  const missing = []
  for (const full of [...walkLiveCode(path.join(ROOT, "app")), ...walkLiveCode(path.join(ROOT, "components"))]) {
    const rel = path.relative(ROOT, full)
    const src = readFileSync(full, "utf8")
    for (const m of src.matchAll(/(?:src|href)=["'](\/(?:images|fonts|icons|assets)\/[^"']+)["']/g)) {
      if (!existsSync(path.join(ROOT, "public", m[1]))) {
        missing.push(`${rel} -> ${m[1]}`)
      }
    }
  }
  assert.deepEqual(missing, [])
})

test("useQuantumState and /shift-platform/iris avoid SSR hydration mismatches", () => {
  const qs = read("lib/dna-lang/quantum-state.ts")
  assert.doesNotMatch(qs, /useState<T>\(\(\) => manager\.measure\(/)

  const iris = read("app/shift-platform/iris/page.tsx")
  assert.doesNotMatch(iris, /useState<Message\[\]>\(\[\s*\{[\s\S]{0,400}new Date\(\)/)
})

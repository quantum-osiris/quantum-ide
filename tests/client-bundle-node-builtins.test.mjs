// Guards the browser bundles of "/" and "/verify" against Node built-ins.
//
// A client-reachable `import ... from "node:crypto"` makes Turbopack ship Node polyfills to every visitor.
// On 2026-12-22 two such imports (benchmarks.ts -> billing.ts for a CSV helper; copilot-circuit.ts ->
// run-inputs.ts for SHA-256) put crypto-browserify and its stream/buffer/util dependencies into the home
// route (about 445 KiB raw by `next analyze`), and /verify pulled the same polyfills for one constant from
// public-proof.ts. This test walks the static import graph from those entry points and fails on any Node
// built-in it reaches.
import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync } from "node:fs"
import { builtinModules } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const NODE_BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]))

// Entry points whose import graph ships to the browser on the first load of "/" (and /verify, which the
// desktop navigation prefetches from "/").
const CLIENT_ENTRIES = ["app/page.tsx", "components/workbench/osiris-ide-workbench.tsx", "app/verify/page.tsx"]

// Known, reviewed exceptions: "<importing file> -> <specifier>". Keep this list short and dated.
const ALLOWED = new Set([
  // 2026-12-22: tenant directory containment check (server use) shares a module with client contracts.
  // Costs path-browserify (~4.5 KiB raw). Follow-up: move resolveTenant* into a server-only module.
  "lib/osiris/cli-contracts.ts -> node:path",
])

const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", ".jsx", "/index.ts", "/index.tsx", "/index.js"]
const rel = (p) => relative(root, p).split("\\").join("/")

function resolveLocal(spec, fromFile) {
  let base
  if (spec.startsWith("@/")) base = join(root, spec.slice(2))
  else if (spec.startsWith("./") || spec.startsWith("../")) base = resolve(dirname(fromFile), spec)
  else return null // npm package or Node built-in
  for (const ext of EXTENSIONS) {
    const candidate = base + ext
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return undefined
}

/** Value imports (static, re-export and dynamic). Type-only imports are erased and skipped. */
export function importSpecifiers(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
  const specs = []
  for (const m of code.matchAll(/\b(import|export)\s+(type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g)) {
    if (!m[2]) specs.push(m[3])
  }
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) specs.push(m[1])
  return specs
}

function walk(entries) {
  const parent = new Map()
  const offenders = []
  const unresolved = []
  const stack = entries.map((e) => [join(root, e), null])
  while (stack.length) {
    const [file, from] = stack.pop()
    if (parent.has(file)) continue
    parent.set(file, from)
    if (!/\.(tsx?|jsx?|mjs)$/.test(file)) continue
    const source = readFileSync(file, "utf8")
    // Server actions and server-only modules are never bundled for the browser.
    if (/^\s*["']use server["']/.test(source) || /import\s+["']server-only["']/.test(source)) continue
    for (const spec of importSpecifiers(source)) {
      if (NODE_BUILTINS.has(spec)) {
        if (ALLOWED.has(`${rel(file)} -> ${spec}`)) continue
        const chain = []
        for (let n = file; n; n = parent.get(n)) chain.unshift(rel(n))
        offenders.push(`${spec} via ${chain.join(" -> ")}`)
        continue
      }
      const local = resolveLocal(spec, file)
      if (local === undefined) unresolved.push(`${rel(file)} -> ${spec}`)
      else if (local) stack.push([local, file])
    }
  }
  return { visited: parent.size, offenders, unresolved }
}

test("the client graphs of / and /verify import no Node built-ins (no crypto-browserify in the browser bundle)", () => {
  const { visited, offenders, unresolved } = walk(CLIENT_ENTRIES)
  assert.ok(visited > 40, `walked only ${visited} modules; the import scanner is broken`)
  assert.deepEqual(unresolved, [], "every local import must resolve")
  assert.deepEqual(offenders, [], "client-reachable modules must not import Node built-ins")
})

test("the import scanner sees value imports and skips type-only imports", () => {
  const specs = importSpecifiers(
    [
      'import { a, type B } from "./x.ts"',
      'import type { C } from "node:crypto"',
      'export type { D } from "node:fs"',
      'export { e } from "../y.ts"',
      'import crypto from "node:crypto"',
      'const lazy = () => import("./z.tsx")',
      "/* import { f } from 'node:path' */",
      '// import { g } from "node:os"',
    ].join("\n"),
  )
  assert.deepEqual(specs, ["./x.ts", "../y.ts", "node:crypto", "./z.tsx"])
})

test("the engine digest used by copilot-circuit.ts equals the node:crypto digest it replaced", async () => {
  const { sha256Hex } = await import("../lib/quantum/engine.ts")
  const { sha256Utf8 } = await import("../lib/osiris/run-inputs.ts")
  const samples = ["", "qubit q[3];", "gene h(q0) { helix q0; }\n".repeat(200), "Δψ ⟨ψ|φ⟩ 量子 🧬", "lone \ud800 surrogate", "\udc00"]
  for (const s of samples) assert.equal(sha256Hex(s), sha256Utf8(s), JSON.stringify(s.slice(0, 20)))
})

test("csv helpers are Node-free and billing.ts still re-exports them for server callers", async () => {
  assert.deepEqual(importSpecifiers(readFileSync(join(root, "lib/osiris/csv.ts"), "utf8")), [])
  const billing = await import("../lib/osiris/billing.ts")
  const csv = await import("../lib/osiris/csv.ts")
  assert.equal(billing.rowsToCsv, csv.rowsToCsv)
  assert.equal(billing.escapeCsvCell, csv.escapeCsvCell)
})

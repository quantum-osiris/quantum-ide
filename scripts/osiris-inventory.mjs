// Inventory of quantum-ide pages and API routes: what each one actually talks to.
// Usage: node scripts/osiris-inventory.mjs . > inventory.json     (read-only; no dependencies)
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join, dirname, relative, resolve } from "node:path"

const root = resolve(process.argv[2])
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === ".git" || name === ".pnpm-store") continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}
const read = (p) => readFileSync(p, "utf8")
const EXT = [".tsx", ".ts", "/index.tsx", "/index.ts"]
const resolveImport = (from, spec) => {
  let base
  if (spec.startsWith("@/")) base = join(root, spec.slice(2))
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec)
  else return null
  for (const e of ["", ...EXT]) if (existsSync(base + e) && statSync(base + e).isFile()) return base + e
  return null
}
const importsOf = (p) => [...read(p).matchAll(/(?:import|export)\s[^"']*?from\s+["']([^"']+)["']|import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
  .map((m) => m[1] ?? m[2] ?? m[3])
const closure = (entry) => {
  const seen = new Set([entry]); const queue = [entry]
  while (queue.length) {
    const p = queue.pop()
    for (const spec of importsOf(p)) {
      const r = resolveImport(p, spec)
      // UI primitives do not fetch or simulate anything
      if (r && !seen.has(r) && !r.includes("/components/ui/")) { seen.add(r); queue.push(r) }
    }
  }
  return [...seen]
}
const packagesOf = (files) => [...new Set(files.flatMap((p) => importsOf(p)).filter((s) => !s.startsWith(".") && !s.startsWith("@/") && !s.startsWith("node:")))]
const count = (text, re) => (text.match(re) ?? []).length
const apiFiles = walk(join(root, "app/api")).filter((p) => /\/route\.ts$/.test(p)).sort()
const apiRoute = (p) => "/api/" + relative(join(root, "app/api"), dirname(p)).replace(/\\/g, "/")
const apiRoutes = apiFiles.map(apiRoute)
const routeForCall = (call) => {
  const path = call.split(/[?#]/, 1)[0]
  return apiRoutes.find((route) => route === path)
    ?? apiRoutes.find((route) => route.includes("[") && path.startsWith(route.slice(0, route.indexOf("["))))
    ?? call
}
const apiCallsOf = (files, text) => {
  const calls = new Set([...text.matchAll(/fetch\(\s*[`"']([^`"'$]+)/g)].map((m) => m[1]))
  for (const match of text.matchAll(/api:\s*["'`]([^"'`]+)["'`]/g)) calls.add(match[1])

  const routeConstants = new Map()
  for (const p of files) {
    for (const match of read(p).matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*["'`]([^"'`]+)["'`]/g)) {
      if (match[2].startsWith("/api/")) routeConstants.set(match[1], match[2])
    }
  }
  for (const match of text.matchAll(/\b[A-Za-z_$][\w$]*\s*\(\s*([A-Za-z_$][\w$]*)/g)) {
    const route = routeConstants.get(match[1])
    if (route && apiRoutes.some((known) => known === route || (known.includes("[") && route.startsWith(known.slice(0, known.indexOf("["))))))
      calls.add(route)
  }
  return [...new Set([...calls].map(routeForCall))].sort()
}

const pages = walk(join(root, "app")).filter((p) => /\/page\.tsx$/.test(p)).sort().map((p) => {
  const files = closure(p)
  const text = files.map(read).join("\n")
  const own = read(p)
  return {
    route: "/" + relative(join(root, "app"), dirname(p)).replace(/\\/g, "/").replace(/^\.$/, ""),
    file: relative(root, p),
    lines: own.split("\n").length,
    api_calls: apiCallsOf(files, text),
    math_random: count(text, /Math\.random\(/g),
    timers: count(text, /set(?:Interval|Timeout)\(/g),
    random_in: files.filter((f) => /Math\.random\(/.test(read(f))).map((f) => relative(root, f)),
    client: /^["']use client["']/m.test(own),
  }
})

const apis = apiFiles.map((p) => {
  const files = closure(p)
  const text = files.map(read).join("\n")
  const own = read(p)
  return {
    route: apiRoute(p),
    file: relative(root, p),
    methods: [...own.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]),
    math_random: count(text, /Math\.random\(/g),
    env: [...new Set([...text.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort(),
    outbound: [...new Set([...text.matchAll(/fetch\(\s*[`"'](https?:\/\/[^`"'/$]+)/g)].map((m) => m[1]))],
    packages: packagesOf(files).filter((s) => !["next/server", "server-only", "next/headers"].includes(s)).sort(),
    local_imports: files.slice(1).map((f) => relative(root, f)),
    spawns_process: /child_process|spawn\(|exec\(/.test(text),
    lines: own.split("\n").length,
  }
})

const python = walk(join(root, "osiris")).filter((p) => p.endsWith(".py")).sort().map((p) => relative(root, p))
console.log(JSON.stringify({ root: relative(process.cwd(), root) || ".", pages, apis, python }, null, 1))

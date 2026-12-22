// Enforced Content-Security-Policy contract (Lighthouse Best Practices: "Ensure CSP is effective against XSS").
// The enforced header must carry script-src and object-src; production must never allow eval or a
// third-party script origin. The stricter whole-site policy stays Report-Only.
import assert from "node:assert/strict"
import test from "node:test"

function parsePolicy(value) {
  const directives = new Map()
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/)
    if (!name) continue
    assert.ok(!directives.has(name), `duplicate directive ${name}`)
    directives.set(name, sources)
  }
  return directives
}

async function headerValue(key) {
  const { default: config } = await import("../next.config.mjs")
  const rules = await config.headers()
  const global = rules.find((r) => r.source === "/:path*")
  assert.ok(global, "a /:path* header rule must exist")
  return global.headers.find((h) => h.key === key)?.value
}

test("the enforced CSP restricts scripts and plugins, not only framing", async () => {
  const value = await headerValue("Content-Security-Policy")
  assert.ok(value, "an enforced Content-Security-Policy header must be sent")
  const csp = parsePolicy(value)
  assert.deepEqual(csp.get("object-src"), ["'none'"])
  assert.deepEqual(csp.get("base-uri"), ["'self'"])
  assert.deepEqual(csp.get("frame-ancestors"), ["'none'"])
  assert.deepEqual(csp.get("form-action"), ["'self'"])
  const scriptSrc = csp.get("script-src")
  assert.ok(scriptSrc?.includes("'self'"), "script-src must be present and same-origin")
  assert.deepEqual(csp.get("worker-src"), ["'self'", "blob:"])
})

test("production script-src allows no eval, no wildcard and no third-party origin", async () => {
  // node --test does not set NODE_ENV=development or VERCEL_ENV=preview, so this is the production policy.
  assert.notEqual(process.env.NODE_ENV, "development")
  const scriptSrc = parsePolicy(await headerValue("Content-Security-Policy")).get("script-src")
  assert.ok(!scriptSrc.includes("'unsafe-eval'"), "eval must stay blocked in production")
  for (const source of scriptSrc) {
    assert.ok(!/^(\*|https?:|data:|blob:)$/.test(source), `scheme or wildcard source ${source} defeats script-src`)
    assert.ok(!/^https?:\/\//.test(source), `third-party script origin ${source} is not allowed in production`)
  }
})

test("the stricter whole-site policy is still observed in Report-Only", async () => {
  const value = await headerValue("Content-Security-Policy-Report-Only")
  assert.ok(value, "the Report-Only policy must remain until it can be enforced")
  assert.deepEqual(parsePolicy(value).get("default-src"), ["'self'"])
})

test("zod runs jitless in the browser, so the eval-free CSP produces no blocked probe", async () => {
  const { config } = await import("zod/v4/core")
  assert.notEqual(config().jitless, true, "precondition: zod defaults to JIT")
  await import("../instrumentation-client.ts")
  assert.equal(config().jitless, true)
})

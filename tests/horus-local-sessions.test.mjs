import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  cleanQuery,
  isLoopbackUrl,
  isSameOriginWrite,
  reasonFromServiceError,
  resolveProxyTarget,
  resolveServiceConfig,
} from "../lib/horus/sessions.ts"

test("hosted deployments report HOSTED instead of reaching for a workstation", () => {
  for (const env of [{ VERCEL: "1" }, { VERCEL_ENV: "production" }, { HORUS_HOSTED: "1" }]) {
    const config = resolveServiceConfig(env)
    assert.equal(config.enabled, false)
    assert.equal(config.reason, "HOSTED")
  }
})

test("only an http loopback service is ever contacted", () => {
  assert.equal(resolveServiceConfig({}).enabled, true)
  assert.equal(resolveServiceConfig({}).baseUrl, "http://127.0.0.1:8775")
  assert.equal(resolveServiceConfig({ HORUS_LOCAL_URL: "http://localhost:9000/" }).baseUrl, "http://localhost:9000")
  for (const bad of ["https://127.0.0.1:8775", "http://evil.example.com:8775", "http://192.168.1.5:8775", "http://user:pw@127.0.0.1:8775", "not a url", "http://127.0.0.1.evil.com"]) {
    const config = resolveServiceConfig({ HORUS_LOCAL_URL: bad })
    assert.equal(config.enabled, false, bad)
    assert.equal(config.reason, "BAD_SERVICE_URL", bad)
    assert.equal(isLoopbackUrl(bad), false, bad)
  }
})

test("only the session endpoints the IDE needs are forwarded", () => {
  assert.deepEqual(resolveProxyTarget("GET", []), { method: "GET", path: "/api/sessions", search: "" })
  assert.deepEqual(resolveProxyTarget("POST", []), { method: "POST", path: "/api/sessions", search: "" })
  assert.deepEqual(resolveProxyTarget("GET", ["hsess_ab12"]), { method: "GET", path: "/api/sessions/hsess_ab12", search: "" })
  assert.equal(resolveProxyTarget("GET", ["hsess_ab12", "diff"]).path, "/api/sessions/hsess_ab12/diff")
  assert.equal(resolveProxyTarget("POST", ["hsess_ab12", "messages"]).path, "/api/sessions/hsess_ab12/messages")
  assert.equal(resolveProxyTarget("POST", ["hsess_ab12", "cancel"]).path, "/api/sessions/hsess_ab12/cancel")
  assert.equal(resolveProxyTarget("POST", ["hsess_ab12", "resume"]).path, "/api/sessions/hsess_ab12/resume")
  assert.equal(resolveProxyTarget("GET", ["hsess_ab12", "resume"]), null)
  // wrong verb, unknown leaf, traversal and malformed ids are refused
  assert.equal(resolveProxyTarget("POST", ["hsess_ab12", "diff"]), null)
  assert.equal(resolveProxyTarget("GET", ["hsess_ab12", "messages"]), null)
  assert.equal(resolveProxyTarget("POST", ["hsess_ab12"]), null)
  assert.equal(resolveProxyTarget("DELETE", ["hsess_ab12"]), null)
  assert.equal(resolveProxyTarget("GET", ["hsess_ab12", "events", "extra"]), null)
  assert.equal(resolveProxyTarget("GET", [".."]), null)
  assert.equal(resolveProxyTarget("GET", ["a/../b", "diff"]), null)
  assert.equal(resolveProxyTarget("GET", ["hsess ab", "diff"]), null)
  assert.equal(resolveProxyTarget("GET", ["x".repeat(200), "diff"]), null)
})

test("event polling forwards only numeric after/live/wait", () => {
  assert.equal(cleanQuery("?after=12&live=40&wait=8&token=secret&x=1"), "?after=12&live=40&wait=8")
  assert.equal(cleanQuery("after=abc&wait=1e9"), "")
  assert.equal(cleanQuery(""), "")
  assert.equal(resolveProxyTarget("GET", ["s1", "events"], "?after=3&wait=5&Authorization=x").search, "?after=3&wait=5")
})

test("writes from another origin are refused; same-origin and command-line writes pass", () => {
  assert.equal(isSameOriginWrite({ origin: "http://localhost:3000", host: "localhost:3000" }), true)
  assert.equal(isSameOriginWrite({ origin: null, host: "localhost:3000" }), true)
  assert.equal(isSameOriginWrite({ origin: "https://evil.example.com", host: "localhost:3000" }), false)
  assert.equal(isSameOriginWrite({ origin: "null", host: "localhost:3000" }), false)
})

test("service refusals map to the reasons the page explains", () => {
  assert.equal(reasonFromServiceError(404, "SESSIONS_OFF"), "SESSIONS_OFF")
  assert.equal(reasonFromServiceError(401, "UNAUTHORIZED"), "REJECTED")
  assert.equal(reasonFromServiceError(403, "BAD_HOST"), "REJECTED")
  assert.equal(reasonFromServiceError(404, "UNKNOWN_SESSION"), null)
})

test("the bearer token stays on the server", () => {
  const route = readFileSync(new URL("../app/api/horus/sessions/[[...path]]/route.ts", import.meta.url), "utf8")
  const client = readFileSync(new URL("../components/horus/live-sessions.tsx", import.meta.url), "utf8")
  assert.match(route, /serve\.token/)
  assert.doesNotMatch(client, /serve\.token|Authorization|Bearer/)
  // the token is only ever used to build the upstream Authorization header, never returned or logged
  assert.doesNotMatch(route, /console\.(log|error|warn)/)
  assert.doesNotMatch(route, /reply\([^\n]*(\$\{token\}|[ (,]token[,)])/)
  assert.equal((route.match(/\$\{token\}/g) ?? []).length, 1)
  assert.match(route, /redirect: "error"/)
})

test("proxy answers only requests addressed to this machine", async () => {
  const { isLoopbackHost } = await import("../lib/horus/sessions.ts")
  for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "localhost"]) assert.equal(isLoopbackHost(host), true, host)
  for (const host of ["192.168.1.20:3000", "evil.example", "localhost.evil.example", "", null]) assert.equal(isLoopbackHost(host), false, String(host))
})

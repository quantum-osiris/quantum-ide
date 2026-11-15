// Tests for the request-origin rule of the workbench routes (lib/osiris/local-origin.ts).
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { checkLocalOrigin, LOOPBACK_HOSTNAMES } from "../lib/osiris/local-origin.ts"

const allowed = (host, origin) => checkLocalOrigin(host, origin).ok
const CROSS_ORIGIN = { ok: false, reason: "Cross-origin request denied." }

test("the application's own pages may call it on every loopback name", () => {
  for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "localhost:3100", "localhost", "127.0.0.1"]) {
    assert.deepEqual(checkLocalOrigin(host, `http://${host}`), { ok: true }, host)
    assert.deepEqual(checkLocalOrigin(host, `https://${host}`), { ok: true }, host)
  }
})

test("a page opened at 127.0.0.1 is not treated as cross-origin", () => {
  // The regression: req.url always says localhost, so this request used to be refused.
  assert.ok(allowed("127.0.0.1:3100", "http://127.0.0.1:3100"))
})

test("a request without an Origin header is accepted on loopback only", () => {
  // Same-origin GETs and non-browser clients send no Origin.
  assert.ok(allowed("127.0.0.1:3100", null))
  assert.ok(allowed("localhost:3100", null))
  assert.ok(!allowed("example.org", null))
  assert.ok(!allowed("192.168.1.20:3100", null))
})

test("another origin is refused, including another port and another loopback name", () => {
  for (const [host, origin] of [
    ["127.0.0.1:3100", "http://evil.example"],
    ["127.0.0.1:3100", "http://evil.example:3100"],
    ["localhost:3100", "http://localhost:8080"],
    ["localhost:3100", "http://localhost"],
    ["localhost:3100", "http://127.0.0.1:3100"],
    ["127.0.0.1:3100", "http://localhost:3100"],
    ["localhost:3100", "http://localhost:3100.evil.example"],
    ["localhost:3100", "http://localhost:3100/"],
    ["localhost:3100", "null"],
    ["localhost:3100", ""],
    ["localhost:3100", "file://"],
  ]) {
    assert.deepEqual(checkLocalOrigin(host, origin), CROSS_ORIGIN, `${origin} -> ${host}`)
  }
})

test("a Host that is not a loopback name is refused even when Origin agrees with it", () => {
  // DNS rebinding: evil.example resolves to 127.0.0.1, so the browser sends both headers as evil.example.
  for (const host of [
    "evil.example", "evil.example:3100", "localhost.evil.example:3100", "127.0.0.1.evil.example", "0.0.0.0:3100",
    "192.168.1.20:3100", "127.0.0.2:3100", "127.1:3100", "[::]:3100", "localhost:3100@evil.example", "localhost:",
    "localhost:abc", "localhost.:3100", " localhost:3100", "user@localhost:3100", "", null,
  ]) {
    const verdict = checkLocalOrigin(host, host === null ? null : `http://${host}`)
    assert.equal(verdict.ok, false, JSON.stringify(host))
    assert.match(verdict.reason, /loopback address only/)
  }
})

test("header case does not matter", () => {
  assert.ok(allowed("LOCALHOST:3100", "http://localhost:3100"))
  assert.ok(allowed("localhost:3100", "HTTP://LOCALHOST:3100"))
})

test("the loopback names are the ones the backend URL check uses", () => {
  assert.deepEqual([...LOOPBACK_HOSTNAMES], ["localhost", "127.0.0.1", "[::1]"])
  assert.match(readFileSync(new URL("../lib/osiris/workbench.ts", import.meta.url), "utf8"), /\["localhost", "127\.0\.0\.1", "\[::1\]"\]\.includes\(url\.hostname\)/)
})

test("every workbench route applies the rule", () => {
  const route = (name) => readFileSync(new URL(`../app/api/osiris/workbench/${name}/route.ts`, import.meta.url), "utf8")
  assert.match(route("status"), /verifyLocalRequest\(req\)/)
  for (const name of ["execute", "terminal", "chat"]) assert.match(route(name), /await readClientJSON\(req\)/)
  const workbench = readFileSync(new URL("../lib/osiris/workbench.ts", import.meta.url), "utf8")
  assert.match(workbench, /export async function readClientJSON\(req: Request\)[^{]*\{\s*verifyLocalPost\(req\)/)
  assert.match(workbench, /export function verifyLocalPost\(req: Request\) \{\s*verifyLocalRequest\(req\)/)
  assert.doesNotMatch(workbench, /new URL\(req\.url\)/)
})

import assert from "node:assert/strict"
import test from "node:test"
import { DEFAULT_OSIRIS_LOOPBACK, validateOsirisLoopbackOrigin } from "../lib/osiris/loopback.ts"

test("OSIRIS local worker defaults to the canonical loopback origin", () => {
  assert.equal(DEFAULT_OSIRIS_LOOPBACK, "http://127.0.0.1:8788")
  assert.deepEqual(validateOsirisLoopbackOrigin(DEFAULT_OSIRIS_LOOPBACK), { ok: true, origin: DEFAULT_OSIRIS_LOOPBACK })
  assert.deepEqual(validateOsirisLoopbackOrigin("http://localhost:8788"), { ok: true, origin: "http://localhost:8788" })
})

test("OSIRIS loopback configuration rejects remote, wildcard, alternate-port, and credentialed origins", () => {
  for (const value of [
    "http://0.0.0.0:8788",
    "http://192.168.1.5:8788",
    "https://127.0.0.1:8788",
    "http://127.0.0.1:8765",
    "http://user:pass@127.0.0.1:8788",
    "http://127.0.0.1:8788/path",
  ]) assert.equal(validateOsirisLoopbackOrigin(value).ok, false, value)
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { enabled, preflight } from "../scripts/verify-horus-activation.mjs"

test("operator checks only run during a bounded explicit production main build", async () => {
  const env = { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main", HORUS_BACKEND_CHECKS: "1",
    HORUS_PREFLIGHT_URL: "fixture", HORUS_PREFLIGHT_UNTIL: String(Date.now() + 600000) }
  assert.ok(enabled(env))
  for (const patch of [{ VERCEL_ENV: "preview" }, { VERCEL_GIT_COMMIT_REF: "next" },
    { HORUS_PREFLIGHT_URL: "" }, { HORUS_BACKEND_CHECKS: "0" }, { HORUS_PREFLIGHT_UNTIL: "invalid" },
    { HORUS_PREFLIGHT_UNTIL: String(Date.now() - 100) }, { HORUS_PREFLIGHT_UNTIL: String(Date.now() + 3700000) }]) {
    const config = { ...env, ...patch }
    assert.equal(enabled(config), false)
    await preflight(config, assert.fail, assert.fail)
  }
})

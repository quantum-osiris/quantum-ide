import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import test from "node:test"
import { renderStudio } from "../scripts/build-studio.mjs"

const sha = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding)

test("Studio embeds only two integrity-pinned scripts and the current Workbench compiler", () => {
  const page = renderStudio()
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
  assert.equal(scripts.length, 2)
  assert.equal(page.match(/<script\b/gi)?.length, 2)
  const policy = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1]
  const allowed = scripts.map(source => "'sha256-" + sha(source, "base64") + "'")
  assert.equal(policy?.match(/script-src ([^;]+)/)?.[1], allowed.join(" "))
  assert.match(policy, /worker-src blob:/)
  assert.match(policy, /connect-src 'self';/)
  assert.doesNotMatch(page, /\{\{[A-Z_]+\}\}/)
  assert.ok(scripts[1].includes(sha(readFileSync(new URL("../lib/quantum/engine.ts", import.meta.url)))))
  assert.doesNotMatch(page, /(?:SUPABASE_SERVICE_ROLE_KEY|OSIRIS_WORKSPACE_SUPABASE|sb_secret_)/)
})

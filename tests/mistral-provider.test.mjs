// Mistral AI (Codestral) BYOK provider completion + quota-label clarity.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { VAULT_PROVIDER_IDS, isVaultProvider } from "../lib/osiris/oauth-providers.ts"
import { classifyCopilotError } from "../lib/osiris/copilot-errors.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")

test("mistral is a first-class vault provider", () => {
  assert.ok(VAULT_PROVIDER_IDS.includes("mistral"))
  assert.equal(isVaultProvider("mistral"), true)
})

test("migration extends the provider CHECK constraint to allow mistral", () => {
  const sql = read("supabase/migrations/20261124000001_osiris_mistral_provider.sql")
  assert.match(sql, /tenant_provider_secrets_provider_check/)
  assert.match(sql, /'mistral'/)
})

test("integrations catalog exposes a well-formed Mistral card", () => {
  const page = read("app/ide-platform/integrations/page.tsx")
  // The previously malformed card used authMode/summary instead of the ProviderCardSpec fields.
  assert.doesNotMatch(page, /authMode:/)
  assert.match(page, /id:\s*"mistral"/)
  assert.match(page, /name:\s*"Mistral AI \(Codestral\)"/)
})

test("ai-model-resolver resolves a tenant BYOK Mistral key", () => {
  const resolver = read("lib/osiris/ai-model-resolver.ts")
  assert.match(resolver, /resolveTenantProviderToken\(supabase, orgId, "mistral"\)/)
  assert.match(resolver, /api\.mistral\.ai\/v1/)
})

test("quota error is attributed to the platform quota, not the AI provider plan", () => {
  const info = classifyCopilotError(new Error("429 Monthly organization token quota exceeded"))
  assert.equal(info?.code, "QUOTA")
  assert.equal(info?.retryable, false)
  assert.match(info?.detail ?? "", /provider plan/i)
})

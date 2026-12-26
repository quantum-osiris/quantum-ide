// Browser login must use the server's Supabase pair and explain rejected API keys.
import { test } from "node:test"
import assert from "node:assert/strict"
import { resolveBrowserSupabaseConfig } from "../lib/osiris-hosted-workspace/browser-config.ts"
import { isProtectedWorkspacePath, workspaceAuthRoute } from "../lib/osiris-hosted-workspace/config.ts"
import {
  describeAuthError,
  isInvalidApiKeyError,
  MISCONFIGURED_KEY_MESSAGE,
} from "../lib/osiris-hosted-workspace/auth-errors.ts"

test("browser prefers the server workspace pair over NEXT_PUBLIC values", () => {
  assert.deepEqual(
    resolveBrowserSupabaseConfig({
      workspaceUrl: "https://server.supabase.co",
      workspaceKey: "sb_publishable_server",
      publicUrl: "https://other.supabase.co",
      publicKey: "sb_publishable_other",
    }),
    { url: "https://server.supabase.co", key: "sb_publishable_server" },
  )
})

test("never mixes a workspace URL with a NEXT_PUBLIC key", () => {
  assert.deepEqual(
    resolveBrowserSupabaseConfig({
      workspaceUrl: "https://server.supabase.co",
      workspaceKey: "eyJlegacy",
      publicUrl: "https://other.supabase.co",
      publicAnonKey: "eyJanon",
    }),
    { url: "https://other.supabase.co", key: "eyJanon" },
  )
})

test("falls back to NEXT_PUBLIC pair and rejects secret keys", () => {
  assert.deepEqual(resolveBrowserSupabaseConfig({ publicUrl: "https://a.supabase.co", publicKey: "sb_publishable_a" }), {
    url: "https://a.supabase.co",
    key: "sb_publishable_a",
  })
  assert.equal(resolveBrowserSupabaseConfig({ publicUrl: "https://a.supabase.co", publicKey: "sb_secret_x" }), null)
  assert.equal(resolveBrowserSupabaseConfig({}), null)
})

test("invalid API key errors become a misconfiguration message", () => {
  assert.equal(isInvalidApiKeyError({ message: "Invalid API key" }), true)
  assert.equal(isInvalidApiKeyError({ message: "Invalid login credentials" }), false)
  assert.equal(describeAuthError({ message: "Invalid API key" }), MISCONFIGURED_KEY_MESSAGE)
  assert.match(describeAuthError({ message: "Invalid login credentials" }), /Invalid email or password/)
  assert.equal(describeAuthError({ message: "Email not confirmed" }), "Email not confirmed")
})

test("read-only guest views (/ide-platform/terminal, /benchmarks) are public while tenant workspace pages stay protected", () => {
  assert.equal(isProtectedWorkspacePath("/benchmarks"), false)
  assert.equal(isProtectedWorkspacePath("/ide-platform/terminal"), false)
  assert.equal(isProtectedWorkspacePath("/ide-platform"), true)
  assert.equal(isProtectedWorkspacePath("/ide-platform/editor"), true)
  assert.equal(isProtectedWorkspacePath("/ide-platform/integrations"), true)
  assert.equal(isProtectedWorkspacePath("/ide-platform/settings"), true)
  assert.equal(isProtectedWorkspacePath("/mission-control/workspace"), true)
  assert.equal(isProtectedWorkspacePath("/mission-control/developer"), true)
})

test("Neon protects the entire workspace and all service routes with one identity", () => {
  for (const name of ["integrations", "settings"]) {
    const path = "/ide-platform/" + name
    assert.equal(workspaceAuthRoute(path, "neon"), "neon-page")
    assert.equal(workspaceAuthRoute(path, "supabase"), "legacy")
    assert.equal(workspaceAuthRoute(path + "/other", "neon"), "neon-page")
  }
  for (const path of ["/api/osiris/integrations", "/api/osiris/audit-export", "/api/osiris/audit/export", "/api/osiris/cli"]) {
    assert.equal(workspaceAuthRoute(path, "neon"), "neon-api")
    assert.equal(workspaceAuthRoute(path, undefined), "legacy")
  }
  for (const path of ["/auth","/auth/callback","/mission-control/workspace/sign-in"]) {
    assert.equal(workspaceAuthRoute(path, "neon"), "neon-sign-in")
  }
  assert.equal(workspaceAuthRoute("/mission-control/workspace","neon"),"neon-page")
  assert.equal(workspaceAuthRoute("/ide-platform/terminal","neon"),"neon-public")
  for (const path of ["/api/osiris/cli/queue", "/api/osiris/plugins", "/api/osiris/webhooks", "/api/osiris/council"]) {
    assert.equal(workspaceAuthRoute(path, "neon"), "neon-api")
  }
})

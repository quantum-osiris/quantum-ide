import { expect, test } from "@playwright/test"

const scope = {
  owner: "10000000-0000-4000-8000-000000000001",
  orgId: "20000000-0000-4000-8000-000000000002",
  workspaceId: "30000000-0000-4000-8000-000000000003",
}

test("native HORUS discovers only the signed-in workspace's models and rejects stale capabilities", async ({ page, baseURL }) => {
  test.skip(process.env.QAL_IDENTITY_BACKEND !== "neon", "Run with the native Neon server configuration")
  const discovery: string[] = []
  const searches: Record<string, unknown>[] = []
  const turns: Record<string, unknown>[] = []
  let matching = true
  await page.route("**/*", route => {
    const request = route.request()
    const url = new URL(request.url())
    if (!baseURL || url.origin !== new URL(baseURL).origin) return route.abort()
    if (url.pathname === "/api/horus/identity") return route.fulfill({ json: { ...scope, role: "member" } })
    if (url.pathname === "/api/osiris/projects") return route.fulfill({ json: { ok: true, ...scope, projects: [] } })
    if (url.pathname === "/api/osiris/onboarding" || url.pathname === "/api/osiris/capabilities") {
      discovery.push(url.pathname + url.search)
      if (url.pathname === "/api/osiris/onboarding") return route.fulfill({ json: { ok: true, ...scope } })
      return route.fulfill({ json: {
        ...scope, owner: matching ? scope.owner : scope.workspaceId, canChat: true,
        copilot: { expectedSource: "tenant_byok", verified: false, availableModels: [{
          id: "openai:fixture", provider: "openai", modelId: "fixture", label: "Fixture model",
          source: "tenant_byok", supportsTools: true, verified: false, family: "openai",
        }] },
      } })
    }
    if (url.pathname === "/api/osiris/research-radar") {
      searches.push(request.postDataJSON())
      return route.fulfill({ json: { query: "Bell state", combined: [] } })
    }
    if (url.pathname === "/api/osiris/copilot") {
      turns.push(request.postDataJSON())
      return route.fulfill({ status: 429, json: { error: "Fixture quota exhausted" } })
    }
    if (url.pathname.startsWith("/api/") || request.method() !== "GET") return route.abort()
    return route.continue()
  })
  await page.goto("/")
  const model = page.getByTestId("copilot-model-selector")
  await expect(model).toHaveValue("openai:fixture")
  await expect(page.getByTestId("copilot-key-storage-posture")).toContainText("not yet verified")
  const params = "?" + new URLSearchParams({ orgId: scope.orgId, workspaceId: scope.workspaceId })
  expect(discovery).toContain("/api/osiris/onboarding" + params)
  expect(discovery).toContain("/api/osiris/capabilities" + params)
  const prompt = page.locator("#osiris-copilot-prompt")
  await prompt.fill("Fixture only")
  await prompt.press("Enter")
  await expect.poll(() => turns.length).toBe(1)
  expect(turns[0]).toMatchObject({ expectedOwner: scope.owner, orgId: scope.orgId, workspaceId: scope.workspaceId })
  await page.getByTestId("right-tab-radar").click()
  await page.getByLabel("Research radar keywords").fill("Bell state")
  await page.getByRole("button", { name: "Scan", exact: true }).click()
  await expect.poll(() => searches.length).toBe(1)
  expect(searches[0]).toMatchObject({ expectedOwner: scope.owner, orgId: scope.orgId, workspaceId: scope.workspaceId })
  matching = false
  await page.reload()
  await expect(page.locator('[data-copilot-model="fallback"]')).toBeVisible()
  await expect(model).toHaveCount(0)
  await prompt.fill("Explain this circuit")
  await prompt.press("Enter")
  await expect(page.getByTestId("copilot-local-turn").first()).toBeVisible()
  expect(turns).toHaveLength(1)
})

import { expect, test } from "@playwright/test"

test("native account management uses Neon login for all protected surfaces", async ({ request, baseURL }) => {
  test.skip(process.env.QAL_IDENTITY_BACKEND !== "neon", "Requires the native Neon build")
  for (const path of ["/ide-platform/settings", "/ide-platform/integrations", "/mission-control/workspace", "/mission-control/developer", "/ide-platform/marketplace"]) {
    const response = await request.get(path, { maxRedirects: 0 })
    expect(response.status()).toBe(307)
    expect(new URL(response.headers().location, baseURL).pathname).toBe("/")
    expect(new URL(response.headers().location, baseURL).search).toBe("?account=neon")
    expect(response.headers()["cache-control"]).toContain("no-store")
  }
  const previous = await request.get("/auth", { maxRedirects: 0 })
  expect(new URL(previous.headers().location, baseURL).search).toBe("?account=neon")
})

test("an administrator can reach settings and integrations without abandoning the current editor", async ({ page, baseURL }) => {
  test.skip(process.env.QAL_IDENTITY_BACKEND !== "neon", "Requires the native Neon build")
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin) return route.abort()
    if (url.pathname === "/api/horus/identity") return route.fulfill({ json: {
      owner: "10000000-0000-4000-8000-000000000001", orgId: "20000000-0000-4000-8000-000000000002",
      workspaceId: "30000000-0000-4000-8000-000000000003", role: "admin",
    } })
    if (url.pathname.startsWith("/api/") || route.request().method() !== "GET") return route.abort()
    return route.continue()
  })
  await page.goto("/?account=neon")
  const account = page.getByRole("dialog", { name: "Workspace account" })
  await expect(account).toContainText("Administrator")
  const nav = account.getByRole("navigation", { name: "Workspace management" })
  for (const path of ["settings", "integrations"]) {
    await expect(nav.locator(`a[href="/ide-platform/${path}"]`)).toHaveAttribute("target", "_blank")
  }
})

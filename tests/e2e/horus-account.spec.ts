import { expect, test, type Page } from "@playwright/test"

const scope = {
  owner: "10000000-0000-4000-8000-000000000001",
  orgId: "20000000-0000-4000-8000-000000000002",
  workspaceId: "30000000-0000-4000-8000-000000000003",
}
const trigger = (page: Page) => page.getByRole("button", { name: "Workspace account", exact: true })
const account = (page: Page) => page.getByRole("dialog", { name: "Workspace account" })

// All session exchanges are in-process fixtures. No live account or provider calls.
test("Neon login shows the verified administrator scope and logout clears it", async ({ page }) => {
  let signedIn = false
  const requests: unknown[] = []
  await page.route("**/api/horus/identity*", route => route.fulfill(signedIn
    ? { json: { ...scope, role: "admin" } }
    : { status: 401, json: { error: "UNAUTHORIZED" } }))
  await page.route("**/api/horus/auth", route => {
    const body = route.request().postDataJSON()
    requests.push(body)
    signedIn = body.action === "sign-in"
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto("/")
  await trigger(page).click()
  const dialog = account(page)
  await expect(dialog.getByText("Powered by")).toBeVisible()
  await expect(dialog.getByRole("img", { name: "Neon" })).toHaveAttribute("src", /light-color-safe-area\.svg$/)
  await dialog.getByLabel("Email").fill("fixture@example.invalid")
  await dialog.getByLabel("Password").fill("fixture-password")
  await dialog.getByRole("button", { name: "Sign in" }).click()
  await expect(dialog.getByRole("status")).toContainText("Administrator")
  await expect(dialog).toContainText(scope.workspaceId)
  await expect(dialog).toContainText(scope.owner)
  await expect(dialog).not.toContainText("fixture-password")
  await dialog.getByRole("button", { name: "Sign out" }).click()
  await expect(dialog.getByLabel("Password")).toBeEmpty()
  await expect(dialog).not.toContainText(scope.workspaceId)
  await dialog.getByRole("button", { name: "Close account" }).click()
  await expect(trigger(page)).not.toContainText("admin")
  expect(requests).toEqual([
    { action: "sign-in", email: "fixture@example.invalid", password: "fixture-password" },
    { action: "sign-out" },
  ])
})

test("a verified account without membership can sign out on a narrow dark display", async ({ page }) => {
  let signedIn = true
  await page.setViewportSize({ width: 360, height: 780 })
  await page.route("**/api/horus/identity*", route => route.fulfill({
    status: signedIn ? 403 : 401, json: { error: signedIn ? "FORBIDDEN" : "UNAUTHORIZED" },
  }))
  await page.route("**/api/horus/auth", route => {
    expect(route.request().postDataJSON()).toEqual({ action: "sign-out" })
    signedIn = false
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto("/")
  await page.getByRole("button", { name: "Switch to dark mode" }).click()
  await trigger(page).click()
  const dialog = account(page)
  await expect(dialog.getByRole("status")).toContainText("assign a workspace")
  await expect(dialog.getByRole("img", { name: "Neon" })).toHaveAttribute("src", /dark-color-safe-area\.svg$/)
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  await dialog.getByRole("button", { name: "Sign out" }).click()
  await expect(dialog.getByRole("button", { name: "Sign in" })).toBeVisible()
  expect(signedIn).toBe(false)
})

test("failed login and invalid role data cannot activate administrator UI", async ({ page }) => {
  let malformed = false
  await page.route("**/api/horus/identity*", route => route.fulfill(malformed
    ? { json: { ...scope, workspaceId: null, role: "admin" } }
    : { status: 401, json: { error: "UNAUTHORIZED" } }))
  await page.route("**/api/horus/auth", route => route.fulfill({ status: 401, json: { error: "sensitive" } }))
  await page.goto("/")
  await trigger(page).click()
  const dialog = account(page)
  await dialog.getByLabel("Email").fill("fixture@example.invalid")
  await dialog.getByLabel("Password").fill("wrong")
  await dialog.getByRole("button", { name: "Sign in" }).click()
  await expect(dialog.getByRole("alert")).toContainText("Sign-in failed")
  await expect(dialog.getByLabel("Password")).toBeEmpty()
  await expect(dialog).not.toContainText("sensitive")
  malformed = true
  await dialog.getByRole("button", { name: "Refresh account" }).click()
  await expect(dialog.getByRole("status")).toContainText("unavailable")
  await expect(dialog).not.toContainText("Administrator")
})

import { expect, test, type Page } from "@playwright/test"

const scope = {
  owner: "10000000-0000-4000-8000-000000000001",
  orgId: "20000000-0000-4000-8000-000000000002",
  workspaceId: "30000000-0000-4000-8000-000000000003",
}
const trigger = (page: Page) => page.getByRole("button", { name: "Workspace account", exact: true })
const account = (page: Page) => page.getByRole("dialog", { name: "Workspace account" })
const nav = (page: Page) => page.getByRole("banner")

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url())
    if (!baseURL || origin !== new URL(baseURL).origin || pathname.startsWith("/api/")) return route.abort()
    return route.continue()
  })
})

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
  await expect(dialog.getByRole("button", { name: "Use an email code" })).toHaveCount(0)
  await expect(dialog.getByRole("img", { name: "Neon" })).toHaveAttribute("src", /light-color-safe-area\.svg$/)
  await dialog.getByLabel("Email").fill("fixture@example.invalid")
  await dialog.getByLabel("Password").fill("fixture-password")
  await dialog.getByRole("button", { name: "Sign in" }).click()
  await expect(dialog.getByRole("status")).toContainText("Administrator")
  await expect(dialog).toContainText(scope.workspaceId)
  await expect(dialog).toContainText(scope.owner)
  await expect(dialog).not.toContainText("fixture-password")
  await dialog.getByRole("button", { name: "Close account" }).click()
  await nav(page).getByRole("button", { name: "Neon account" }).click()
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

test("email sign-in requires an explicit request and a successful code before loading a workspace role", async ({ page }) => {
  const email = "fixture@example.invalid"
  let signedIn = false
  const requests: unknown[] = []
  await page.route("**/api/horus/identity*", route => route.fulfill(signedIn
    ? { json: { ...scope, role: "member" } }
    : { status: 401, json: { error: "UNAUTHORIZED", emailOtp: true } }))
  await page.route("**/api/horus/auth", route => {
    const payload = route.request().postDataJSON()
    requests.push(payload)
    if (payload.action === "send-otp") return route.fulfill({ status: 202, json: { ok: true } })
    signedIn = payload.action === "verify-otp" && payload.otp === "012345"
    return route.fulfill(signedIn
      ? { json: { ok: true } }
      : { status: 401, json: { error: "private provider response" } })
  })
  await page.goto("/")
  await nav(page).getByRole("button", { name: "Sign in to Neon" }).click()
  const dialog = account(page)
  await expect(dialog.getByRole("button", { name: "Send code" })).toBeVisible()
  await dialog.getByRole("button", { name: "Use a password" }).click()
  await expect(dialog.getByLabel("Password")).toBeVisible()
  await dialog.getByRole("button", { name: "Use an email code" }).click()
  await expect(dialog.getByLabel("Password")).toHaveCount(0)
  await dialog.getByLabel("Email").fill(email)
  expect(requests).toEqual([])
  await dialog.getByRole("button", { name: "Send code" }).click()
  await expect(dialog.getByRole("status")).toContainText("is eligible")
  await expect(dialog.getByRole("button", { name: /Resend/ })).toBeDisabled()
  const code = dialog.getByLabel("Sign-in code")
  const verify = dialog.getByRole("button", { name: "Verify code" })
  await expect(code).toHaveAttribute("autocomplete", "one-time-code")
  await expect(code).toBeEmpty()
  await expect(code).toBeFocused()
  await code.fill("12ab")
  await verify.click()
  expect(requests).toEqual([{ action: "send-otp", email }])
  await code.fill("123456")
  await verify.click()
  await expect(dialog.getByRole("alert")).toContainText("invalid or expired")
  await expect(code).toBeEmpty()
  await expect(dialog).not.toContainText("private provider response")
  await expect(dialog).not.toContainText(scope.workspaceId)
  await code.fill("012345")
  await verify.click()
  await expect(dialog.getByRole("status")).toContainText("Member")
  await expect(dialog).toContainText(scope.workspaceId)
  await expect(dialog).not.toContainText("012345")
  expect(requests).toEqual([
    { action: "send-otp", email },
    { action: "verify-otp", email, otp: "123456" },
    { action: "verify-otp", email, otp: "012345" },
  ])
})

test("Neon direct link opens once on mobile and uses the selected login backend", async ({ page }) => {
  const requests: string[] = []
  await page.setViewportSize({ width: 360, height: 780 })
  await page.route("**/api/horus/identity*", route => route.fulfill({
    status: 401, json: { error: "UNAUTHORIZED", emailOtp: true },
  }))
  await page.route("**/api/horus/auth", route => {
    requests.push(route.request().method())
    return route.abort()
  })
  await page.goto("/?account=neon&keep=1#editor")
  const dialog = account(page)
  await expect(dialog.getByRole("button", { name: "Send code" })).toBeVisible()
  const legacyLink = dialog.getByRole("link", { name: "Sign in to your previous account" })
  if (process.env.QAL_IDENTITY_BACKEND === "neon") await expect(legacyLink).toHaveCount(0)
  else await expect(legacyLink).toHaveAttribute("href", "/auth")
  await expect(page).toHaveURL(/\/?\?keep=1#editor$/)
  await dialog.getByRole("button", { name: "Close account" }).click()
  await expect(dialog).toHaveCount(0)
  for (const width of [360, 1024, 1280, 1536]) {
    await page.setViewportSize({ width, height: 780 })
    const header = nav(page)
    await expect(header.getByRole("button", { name: "Sign in to Neon" })).toBeVisible()
    await expect(header.getByRole("link", { name: "Sign In or Create Account" })).toHaveCount(0)
    expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  }
  expect(requests).toEqual([])
})

test("disabled Neon keeps direct legacy sign-in and never opens the account dialog", async ({ page }) => {
  await page.route("**/api/horus/identity*", route => route.fulfill({ json: { configured: false } }))
  const status = page.waitForResponse("**/api/horus/identity")
  await page.goto("/?account=neon")
  await status
  await expect(account(page)).toHaveCount(0)
  await expect(nav(page).getByRole("button", { name: "Sign in to Neon" })).toHaveCount(0)
  await expect(nav(page).getByRole("link", { name: "Sign In or Create Account" })).toHaveAttribute("href", "/auth")
})

test("backend checks follow the active Neon workspace and clear stale results on account changes", async ({ page }) => {
  let active: typeof scope | null = scope
  const queries: string[] = []
  const actions: unknown[] = []
  await page.route("**/api/horus/identity*", route => route.fulfill(active
    ? { json: { ...active, role: "admin" } }
    : { status: 401, json: { error: "UNAUTHORIZED" } }))
  await page.route("**/api/horus/backends*", route => {
    const req = route.request()
    if (req.method() === "POST") {
      actions.push(req.postDataJSON())
      return route.fulfill({ json: {
        provider: "ibm_quantum", connectionChecked: true, checkedAt: "2026-01-01T00:00:00Z", listedTargets: ["ibm_fez"],
      } })
    }
    queries.push(new URL(req.url()).search)
    // Return the old workspace deliberately after the second identity lookup.
    return route.fulfill({ json: {
      schema: "horus.backends/1", scope: { kind: "workspace", ...scope }, role: "admin", canReview: false,
      providers: [{ id: "ibm_quantum", name: "IBM Quantum", status: "present", canCheck: true, targets: [] }],
    } })
  })
  await page.goto("/")
  await expect(trigger(page)).toContainText("admin")
  await page.getByRole("button", { name: "Backends", exact: true }).click()
  const panel = page.getByRole("dialog", { name: "Quantum backends" })
  const check = panel.getByRole("button", { name: "Check IBM Quantum" })
  await expect(check).toBeVisible()
  expect(actions).toHaveLength(0)
  await check.click()
  await expect(panel).toContainText("ibm_fez")
  expect(actions).toEqual([{ action: "check", provider: "ibm_quantum", ...scope }])

  active = { ...scope, workspaceId: "40000000-0000-4000-8000-000000000004" }
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")) })
  await expect(panel).toContainText("Workspace access changed")
  await expect(panel).not.toContainText("ibm_fez")
  await expect(check).toHaveCount(0)
  expect(queries).toContain("?orgId=" + scope.orgId + "&workspaceId=" + scope.workspaceId)
  expect(queries.at(-1)).toBe("?orgId=" + active.orgId + "&workspaceId=" + active.workspaceId)
  active = null
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")) })
  await expect(panel.getByRole("button", { name: "Sign in" })).toBeVisible()
  await expect(check).toHaveCount(0)
  expect(queries).not.toContain("")
  expect(actions).toHaveLength(1)
})

import { expect, test } from "@playwright/test"

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin) return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { configured: false } })
    return route.continue()
  })
  await page.goto("/")
})

test("worker sweep and verified feed-forward leave the active source intact", async ({ page }) => {
  await page.getByTestId("tab-state").click()
  const editor = page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
  const initial = await editor.inputValue()
  const sweep = page.getByTestId("logical-error-sweep")
  await expect(page.getByTestId("logical-error-chart")).toBeVisible()
  await expect(sweep).toContainText("Web Worker (TypeScript)")
  await sweep.getByRole("button", { name: "d = 5" }).click()
  await expect(sweep).toContainText("d = 5 · 100,000")
  await sweep.locator("summary").click()
  await expect(sweep.locator("tbody tr")).toHaveCount(13)
  const recovery = page.getByTestId("recovery-preview")
  await recovery.getByRole("button", { name: "Preview feed-forward" }).click()
  await expect(recovery).toContainText("Data and syndrome equivalent")
  await expect(recovery.getByRole("table")).toHaveCount(2)
  await recovery.locator("summary").click()
  await expect(recovery.locator("pre")).toContainText("if (c[3] == 1 && c[4] == 1) x q[1]")
  await expect(recovery.locator("pre")).toContainText("reset q[4];")
  await expect(editor).toHaveValue(initial)
})

test("pass preview and backend matrix display static native bases and routing costs", async ({ page }) => {
  const counts = page.getByTestId("native-counts")
  await page.getByTestId("tab-visualizer").click()
  await page.getByRole("tab", { name: "Pass-Optimized IR" }).click()
  for (const view of ["pass", "matrix"]) {
    if (view === "matrix") await page.getByTestId("tab-decision-matrix").click()
    await expect(counts).toContainText("CZ ×")
    await expect(counts).toContainText("SX ×")
    await expect(counts).toContainText("ZZPhase ×")
    await expect(counts).toContainText("0 routing SWAPs")
  }
})

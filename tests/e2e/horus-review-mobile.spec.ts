import { test, expect } from "@playwright/test"
import { createHash } from "node:crypto"

const hash = (s: string) => createHash("sha256").update(s).digest("hex")
const evaluation = {
  schema: "horus.component-review.v1", component: "synthetic-test-only",
  baseline_sha256: hash("base"), candidate_sha256: hash("candidate"),
  suite_sha256: hash("suite"), protocol_sha256: hash("protocol"), primary: "completion",
  pairs: Array.from({ length: 50 }, (_, i) => ({
    task_id: "task-" + i, input_sha256: hash("input" + i), acceptance_sha256: hash("acceptance" + i),
    baseline: { receipt_sha256: hash("baseline" + i), integrity: "PASS", acceptance: i < 10 ? "FAIL" : "PASS", interventions: 0, recurrences: 0, governance_violations: 0 },
    candidate: { receipt_sha256: hash("candidate" + i), integrity: "PASS", acceptance: "PASS", interventions: 0, recurrences: 0, governance_violations: 0 },
  })),
}

for (const width of [360, 768, 1440]) {
  test("HORUS review supports " + width + "px viewport and labels untrusted imports", async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/horus")
    await expect(page.getByRole("heading", { name: "HORUS Engineering Review" })).toBeVisible()
    await expect(page.getByText("No evaluation loaded")).toBeVisible()
    await page.locator("#horus-evaluation").setInputFiles({ name: "synthetic.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(evaluation)) })
    const result = page.getByTestId("horus-review-result")
    await expect(result).toContainText("REVIEW REQUIRED")
    await expect(result).toContainText("untrusted observations")
    await expect(result).toContainText("+20.0 pp")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
    await page.screenshot({ path: testInfo.outputPath("horus-review-" + width + ".png"), fullPage: true })
    await page.getByRole("button", { name: "Clear" }).click()
    await expect(page.getByText("No evaluation loaded")).toBeVisible()
  })
}

test("bridge denial remains unavailable and never renders fabricated graphs", async ({ page }) => {
  await page.route("**/api/osiris/workbench/task-graph", route => route.fulfill({
    status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Local service disconnected" }),
  }))
  await page.goto("/horus")
  await page.getByRole("button", { name: "Refresh" }).click()
  await expect(page.getByText("Local service disconnected")).toBeVisible()
  await expect(page.getByText("No local data was substituted.")).toBeVisible()
})

test("Android-width code-focus preset cannot leave the Copilot tab blank", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto("/workbench")
  await page.getByTestId("topnav-command-palette-btn").click()
  await page.getByText("Code & Circuit Focus", { exact: false }).first().click()
  const dock = page.getByTestId("mobile-bottom-tabbar")
  await dock.getByRole("button", { name: "Copilot" }).click()
  await expect(page.getByRole("complementary", { name: "Quantum Agent Lab AI Copilot and Research Radar" })).toBeVisible()
  await expect(dock.getByRole("button", { name: "Copilot" })).toHaveAttribute("aria-pressed", "true")
})

test("foldable circuits drawer supports Escape and focus restoration", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 900 })
  await page.goto("/workbench")
  const trigger = page.getByRole("button", { name: "Expand Starter Circuits rail" })
  await trigger.click()
  const dialog = page.getByRole("dialog", { name: "Starter Circuits Drawer" })
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

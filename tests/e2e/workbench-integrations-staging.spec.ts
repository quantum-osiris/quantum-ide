import { test, expect } from "@playwright/test"

test.describe("Quantum Agent Lab — merged workbench panels", () => {
  test("GitHub & Zenodo integration panel and PCID v2 hardware staging drawer render from the workbench", async ({ page }) => {
    await page.goto("/workbench")
    await expect(page.getByTestId("workbench-root-shell")).toBeVisible()
    await expect(page.getByTestId("workbench-target-backend-select")).toBeEnabled()

    // Right-pane integrations tab (snapshot-merged ResearchIntegrationsPanel)
    await page.getByTestId("right-tab-integrations").click()
    await expect(page.getByTestId("research-integrations-panel")).toBeVisible()
    await expect(page.getByRole("heading", { name: "GitHub & Zenodo" })).toBeVisible()

    const integrationView = page.getByRole("group", { name: "Research integration view" })
    await integrationView.getByRole("button", { name: "Zenodo" }).click()
    await expect(page.getByRole("button", { name: "Search", exact: true })).toBeVisible()

    // Tier 3 pre-flight strip exposes the PCID v2 staging drawer
    const tier = page.getByLabel("Execution tier", {exact:true})
    if (await tier.isVisible()) await tier.selectOption("tier3_hardware")
    else await page.getByTestId("exec-tier-hardware").click()
    const stagingTrigger = page.getByTestId("open-pcid-staging-btn")
    await expect(stagingTrigger).toBeVisible()
    await stagingTrigger.click()

    const drawer = page.getByRole("dialog", { name: "Hardware staging & dispatch" })
    await expect(drawer).toBeVisible()
    await expect(drawer).toContainText("Fail-closed dispatch boundary")
    await expect(drawer).toContainText(/RFC 8785 manifest SHA-256/)
    await expect(drawer.getByRole("button", { name: "Export preregistered bundle" })).toBeEnabled()

    await drawer.getByRole("button", { name: "Close hardware staging drawer" }).click()
    await expect(drawer).toHaveCount(0)
  })
})

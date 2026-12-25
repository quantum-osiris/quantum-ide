import { expect, test, type Page } from "@playwright/test"

// Layout and visualization regressions for the Workbench overhaul. Offline: no provider calls, no QPU.

async function open(page: Page, theme: "light" | "dark") {
  await page.addInitScript((t) => localStorage.setItem("qal-theme", t), theme)
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
}

/** Toolbar height: one row of controls is ~40px including padding, so two rows stay under 96px. */
async function toolbarHeight(page: Page) {
  return page.getByTestId("workbench-primary-toolbar").evaluate((el) => el.getBoundingClientRect().height)
}

for (const theme of ["light", "dark"] as const) {
  for (const [width, height] of [[1920, 1080], [1280, 800]] as const) {
    test(`toolbar ≤2 rows, ≥30 editor lines, no rail overflow · ${theme} ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await open(page, theme)
      expect(await toolbarHeight(page)).toBeLessThan(96)
      await expect(page.getByText(/^(3\d|[4-9]\d) visible lines$/)).toBeVisible()
      const rail = page.getByRole("complementary", { name: "Starter templates and workspace files" }).first()
      expect(await rail.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
      const tabs = page.getByTestId("inspection-tab-bar")
      const tabTops = await tabs.getByRole("tab").evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size)
      expect(tabTops).toBe(1)
      if (width >= 1920) expect(await tabs.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
      for (const label of ["Browser Sim", "ISA Dry-Run", "Hardware QPU"]) {
        const el = page.getByTestId("execution-target-switcher").getByText(label, { exact: true })
        expect(await el.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
      }
      await page.screenshot({ path: `/tmp/workbench-ui-review/workbench-${theme}-${width}.png` })
    })
  }
}

test("topology map, Bloch array, syndrome cards and qubit cross-highlighting", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await open(page, "dark")
  await page.getByTestId("run-in-browser-btn").click()

  await page.getByTestId("circuit-view-topology").click()
  await expect(page.getByTestId("topology-maps")).toBeVisible()
  await expect(page.getByTestId("qccd-swaps")).toHaveText("0 routing SWAPs")
  await page.getByRole("button", { name: "Ion q[1]" }).hover()
  await expect(page.getByTestId("qubit-info-strip")).toContainText("q[1]")
  await page.screenshot({ path: "/tmp/workbench-ui-review/topology-dark.png" })

  await page.getByTestId("circuit-view-ir").click()
  await expect(page.getByTestId("ir-rewrite-footer")).toContainText("merkle")

  await page.getByTestId("tab-state-qec").click()
  await expect(page.getByTestId("bloch-array")).toBeVisible()
  await page.getByTestId("bloch-q2").focus()
  await expect(page.getByTestId("qubit-info-strip")).toContainText("q[2]")
  await expect(page.getByTestId("syndrome-card-injected")).toBeVisible()
  await expect(page.getByTestId("syndrome-card-control").getByTestId("recovery-badge")).toHaveText("RECOVERY 100%")
  await page.getByTestId("fault-target-x_q0").click()
  await expect(page.getByTestId("syndrome-card-injected")).toContainText("X on q0")
  await page.screenshot({ path: "/tmp/workbench-ui-review/state-qec-dark.png", fullPage: true })

  await page.getByTestId("tab-visualizer").click()
  await page.getByTestId("circuit-view-wire").click()
  await page.getByTestId("circuit-wire-q3").click()
  await expect(page.getByTestId("circuit-wire-q3")).toHaveAttribute("aria-pressed", "true")
  await page.getByTestId("tab-state-qec").click()
  await expect(page.getByTestId("qubit-info-strip")).toContainText("q[3]")
})

test("mobile 390x844 has no horizontal page overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, "light")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  await page.screenshot({ path: "/tmp/workbench-ui-review/mobile-390-light.png" })
})

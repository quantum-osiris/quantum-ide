import { expect, test, type Page } from "@playwright/test"

// Layout and visualization regressions for the Workbench overhaul. Offline: no provider calls, no QPU.

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin || route.request().method() !== "GET") return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } })
    return route.continue()
  })
})

async function open(page: Page, theme: "light" | "dark") {
  await page.addInitScript((t) => localStorage.setItem("qal-theme", t), theme)
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await expect(page.locator("html")).toHaveCSS("color-scheme", theme)
  await page.evaluate(() => document.fonts.ready)
}

/** Toolbar height: one row of controls is ~40px including padding, so two rows stay under 96px. */
async function toolbarHeight(page: Page) {
  return page.getByTestId("workbench-primary-toolbar").evaluate((el) => el.getBoundingClientRect().height)
}

for (const theme of ["light", "dark"] as const) {
  for (const [width, height] of [[1920, 1080], [1280, 800]] as const) {
    test(`toolbar ≤2 rows, measured editor, visible inspector and no rail overflow · ${theme} ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await open(page, theme)
      expect(await toolbarHeight(page)).toBeLessThan(96)
      const lines = await page.getByTestId("dna-code-editor").locator("textarea").evaluate(input => {
        const style = getComputedStyle(input)
        return Math.floor((input.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight))
      })
      expect(lines).toBeGreaterThanOrEqual(height >= 1080 ? 30 : 14)
      const divider = page.getByTestId("editor-height-splitter")
      await expect(divider).toBeInViewport({ ratio: 1 })
      await expect(divider).toContainText(lines + " visible lines")
      const rail = page.getByRole("complementary", { name: "Starter templates and workspace files" }).first()
      expect(await rail.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
      const tabs = page.getByTestId("inspection-tab-bar")
      const tabTops = await tabs.getByRole("tab").evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size)
      expect(tabTops).toBe(1)
      await expect(tabs).toBeInViewport({ ratio: 1 })
      expect(await tabs.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
      await expect(tabs.getByRole("tab", { name: "RFC 8785 Receipt" })).toBeInViewport({ ratio: 1 })
      const tiers = ["Browser Sim", "ISA Dry-Run", "Hardware QPU"]
      if (width >= 1920) {
        for (const label of tiers) {
          const el = page.getByTestId("execution-target-switcher").getByRole("button", { name: label, exact: true })
          await expect(el).toBeVisible()
          expect(await el.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
        }
      } else {
        const select = page.getByRole("combobox", { name: "Execution tier" })
        await expect(select).toBeVisible()
        await expect(select.locator("option")).toHaveText(tiers)
        expect(await select.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
      }
      await page.screenshot({ path: `/tmp/workbench-ui-review/workbench-${theme}-${width}.png` })
    })
  }
}

test("topology map, Bloch array, syndrome cards and qubit cross-highlighting", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await open(page, "dark")
  await page.getByTestId("run-in-browser-btn").click()

  const readout = page.getByTestId("inspection-highlight-label")
  const maps = page.getByTestId("coupling-map")
  await page.getByRole("tab", { name: "Heavy-Hex vs QCCD Map" }).click()
  await expect(maps).toBeVisible()
  await expect(maps.getByText("0 routing SWAPs", { exact: true })).toBeVisible()
  await maps.getByRole("button", { name: "QCCD · q[1]" }).hover()
  await expect(readout).toContainText("q[1]")
  await page.screenshot({ path: "/tmp/workbench-ui-review/topology-dark.png" })

  await page.getByRole("tab", { name: "Pass-Optimized IR" }).click()
  await expect(page.getByTestId("circuit-stats")).toContainText(/Merkle · [a-f0-9]{12}/)

  await page.getByTestId("tab-state").click()
  await expect(page.getByRole("region", { name: "Per-qubit Bloch spheres" })).toBeVisible()
  await page.getByTestId("bloch-q2").focus()
  await expect(readout).toContainText("q[2]")
  const injected = page.getByTestId("qec-injected")
  await expect(injected).toBeVisible()
  await expect(page.getByTestId("qec-control").getByText("Recovery 100%", { exact: true })).toBeVisible()
  const fault = page.getByTestId("fault-target-x_q0")
  await expect(fault).toHaveText("X on q0")
  await fault.click()
  await expect(fault).toHaveAttribute("aria-pressed", "true")
  await expect(injected).toContainText("|01000⟩")
  await page.screenshot({ path: "/tmp/workbench-ui-review/state-qec-dark.png", fullPage: true })

  await page.getByTestId("tab-visualizer").click()
  await page.getByRole("tab", { name: "Parallel Wire Diagram" }).click()
  const wire = page.getByTestId("circuit-wires").getByRole("button", { name: "Wire · q[3]" })
  await wire.getByText("q[3]", { exact: true }).click()
  await expect(wire).toHaveAttribute("data-highlighted", "true")
  await page.getByTestId("tab-state").click()
  await expect(readout).toContainText("q[3]")
  await expect(page.getByTestId("bloch-q3")).toHaveAttribute("aria-pressed", "true")
})

test("mobile 390x844 has no horizontal page overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, "light")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  await page.screenshot({ path: "/tmp/workbench-ui-review/mobile-390-light.png" })
})

test("inspector expansion and resizing keep the divider aligned with the visible editor", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await open(page, "light")
  const viewport = page.getByTestId("dna-code-editor-viewport")
  const divider = page.getByTestId("editor-height-splitter")
  const tabs = page.getByTestId("inspection-tab-bar")
  await tabs.getByRole("tab", { name: "State & QEC" }).click()
  await expect(page.getByRole("button", { name: "Restore editor" })).toBeVisible()
  const start = await viewport.evaluate(el => el.clientHeight)
  await expect(divider).toHaveAttribute("aria-valuenow", String(start))
  await divider.press("ArrowUp")
  await expect.poll(() => viewport.evaluate(el => el.clientHeight)).toBe(start - 20)
  await expect(divider).toHaveAttribute("aria-valuenow", String(start - 20))
  await page.getByRole("button", { name: "Side-by-Side Split" }).click()
  await expect(divider).toBeHidden()
  await expect(tabs).toBeInViewport({ ratio: 1 })
  await expect(tabs.getByRole("tab", { name: "Frontier Discovery" })).toBeInViewport({ ratio: 1 })
  const editorBox = await viewport.boundingBox()
  const tabBox = await tabs.boundingBox()
  expect(editorBox!.x + editorBox!.width).toBeLessThan(tabBox!.x)
  await page.getByRole("button", { name: "Stacked" }).click()
  await expect(divider).toBeInViewport({ ratio: 1 })
  await expect.poll(() => viewport.evaluate(el => el.clientHeight)).toBe(start - 20)
})

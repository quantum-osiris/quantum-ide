import { test, expect } from "@playwright/test"

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin || route.request().method() !== "GET") return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } })
    return route.continue()
  })
  await page.setViewportSize({width:1920, height:1080})
  await page.goto("/")
  await expect(page.getByTestId("telemetry-receipt-link")).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
})

for (const theme of ["light", "dark"]) {
  test(theme + " layout fits the rails, controls and 30 source lines at 1080p", async ({ page }) => {
    if (theme === "dark") await page.getByTestId("theme-toggle").click()
    await expect(page.locator("html")).toHaveCSS("color-scheme", theme)
    for (const width of [1920, 1440, 1280, 1024, 820, 768, 390, 360, 320]) {
      await page.setViewportSize({width, height:1080})
      await expect(page.getByTestId("run-in-browser-btn")).toBeVisible()
      const result = await page.evaluate(() => {
        const editor = document.querySelector<HTMLTextAreaElement>("[data-testid=dna-code-editor] textarea")!
        const frame = editor.closest(".wb-center")!.getBoundingClientRect()
        const style = getComputedStyle(editor)
        const mirror = getComputedStyle(document.querySelector("[data-testid=dna-code-editor-mirror]")!)
        const sameMetrics = ["font-family", "font-size", "line-height", "padding-left", "padding-top"].every(key =>
          style.getPropertyValue(key) === mirror.getPropertyValue(key))
        const rect = editor.getBoundingClientRect()
        const viewport = Math.min(editor.clientHeight, Math.min(frame.bottom, innerHeight) - rect.top)
        const lines = Math.floor((viewport - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight))
        const overflows = [...document.querySelectorAll<HTMLElement>("aside, .wb-rail *, .wb-primary, .wb-primary button, .wb-telemetry, .wb-stats, .horus-tools, aside [class*=truncate]")]
          .filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
          .map(e => e.tagName + " " + e.textContent?.slice(0, 40))
        const bar = document.querySelector<HTMLElement>("[data-testid=inspection-tab-bar]")!
        const dock = bar.getBoundingClientRect()
        const dockFits = dock.top >= 0 && dock.bottom <= Math.min(frame.bottom, innerHeight)
          && bar.scrollWidth <= bar.clientWidth + 1
        const tabs = [...bar.querySelectorAll<HTMLElement>("button")]
        const rows = (selector: string) => new Set([...document.querySelectorAll<HTMLElement>(selector)]
          .filter(e => e.clientWidth).map(e => Math.round((e.getBoundingClientRect().top + e.offsetHeight / 2) * 2))).size
        return {lines, dockFits, sameMetrics, overflows, width:document.documentElement.scrollWidth, tabRows: new Set(tabs.map(e => e.offsetTop)).size,
          primaryRows:rows(".wb-primary > div,.wb-primary > button,.wb-primary > select"),
          telemetryRows:rows(".wb-telemetry > label,.wb-stats")}
      })
      expect(result.width).toBeLessThanOrEqual(width)
      expect(result.overflows, "overflow at " + width).toEqual([])
      expect(result.sameMetrics, "caret alignment at " + width).toBe(true)
      expect(result.tabRows).toBe(1)
      if (width >= 1024) {
        expect(result.lines, "visible source lines at " + width).toBeGreaterThanOrEqual(30)
        expect(result.dockFits, "inspection tabs visible at " + width).toBe(true)
        await expect(page.getByTestId("editor-height-splitter")).toContainText(result.lines + " visible lines")
      }
      if (width === 1920) {
        expect(result.primaryRows).toBe(1)
        expect(result.telemetryRows).toBe(1)
        for (const name of ["Browser Sim", "ISA Dry-Run", "Hardware QPU"]) {
          await expect(page.getByRole("button", { name, exact: true })).toBeInViewport()
        }
      }
      if (width < 768) {
        const dock = page.getByTestId("mobile-bottom-tabbar")
        await dock.getByRole("button", {name:"Circuits"}).press("Enter")
        await expect(page.locator(".wb-rail:visible").getByRole("button", {name:"New", exact:true})).toBeVisible()
        expect(await page.locator(".wb-rail:visible").evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
        await dock.getByRole("button", {name:"Editor"}).press("Enter")
      }
    }
  })
}

test("New opens a local project and guards edits before a second replacement", async ({page}) => {
  const create = page.getByRole("region", { name:"Studio project explorer" }).getByRole("button", {name:"New", exact:true})
  await create.click()
  const editor = page.getByTestId("dna-code-editor").locator("textarea")
  await expect(page.getByRole("group", { name:"Project files" })).toContainText("circuit.qasm")
  await expect(editor).toHaveValue(/^OPENQASM/)
  const draft = await editor.inputValue() + "// local edits"
  await editor.fill(draft)
  const confirmation = page.waitForEvent("dialog")
  page.once("dialog", dialog => dialog.dismiss())
  await create.click()
  expect((await confirmation).message()).toContain("unsaved project")
  await expect(editor).toHaveValue(draft)
})

test("backend review and fixture placement preserve the IBM target and circuit", async ({page}) => {
  const target = page.getByTestId("workbench-target-backend-select")
  const editor = page.getByTestId("dna-code-editor").locator("textarea")
  const source = await editor.inputValue()
  await target.selectOption("ibm_kingston")
  await target.selectOption("open_quantum")
  const dialog = page.getByRole("dialog", {name:"Quantum backends"})
  await expect(dialog.getByRole("heading", {name:"Open Quantum"})).toBeVisible()
  await dialog.getByRole("button", {name:"Close backends"}).click()
  await expect(target).toHaveValue("ibm_kingston")
  await page.getByRole("tab", { name:"Heavy-Hex vs QCCD Map" }).click()
  const map = page.getByTestId("coupling-map")
  await expect(map).toContainText("27 routing SWAPs")
  await page.getByLabel("Heavy-Hex placement").selectOption("degree_centered")
  await expect(map).toContainText("9 routing SWAPs")
  await page.getByTestId("tab-visualizer").press("ArrowRight")
  await expect(page.getByTestId("tab-state")).toHaveAttribute("aria-selected", "true")
  await page.getByTestId("tab-state").press("Home")
  await expect(page.getByLabel("Heavy-Hex placement")).toHaveValue("degree_centered")
  await expect(map).toContainText("0 routing SWAPs")
  await expect(editor).toHaveValue(source)
})

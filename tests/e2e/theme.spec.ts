import { expect, test } from "@playwright/test"

test.use({ colorScheme: "dark" })

test("Light is the first-visit default and explicit choices survive reloads", async ({ page }) => {
  await page.goto("/")
  const root = page.locator("html")
  const toggle = page.getByTestId("theme-toggle")
  const chrome = page.locator('meta[name="theme-color"]')
  await expect(root).toHaveCSS("color-scheme", "light")
  await expect(toggle).toHaveAccessibleName("Switch to dark mode")
  await toggle.focus()
  await page.keyboard.press("Space")
  await expect(root).toHaveCSS("color-scheme", "dark")
  await expect(chrome).toHaveAttribute("content", "#060b13")
  await page.reload()
  await expect(root).toHaveCSS("color-scheme", "dark")
  await expect(toggle).toHaveAccessibleName("Switch to light mode")
  await toggle.click()
  await expect(root).toHaveCSS("color-scheme", "light")
  await page.reload()
  await expect(root).toHaveCSS("color-scheme", "light")
  await expect(chrome).toHaveAttribute("content", "#eef2f6")
})

test("The phone theme control remains usable when storage is unavailable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Storage denied", "SecurityError") },
    })
  })
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  await page.goto("/")
  const toggle = page.getByTestId("theme-toggle")
  await expect(toggle).toBeInViewport()
  await expect(page.locator("html")).toHaveClass(/\blight\b/)
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light")
  await toggle.click()
  await expect(toggle).toHaveAccessibleName("Switch to light mode")
  await toggle.click()
  await expect(toggle).toHaveAccessibleName("Switch to dark mode")
  expect(errors).toEqual([])
})

test("Mission Control keeps the council policy visible on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto("/mission-control")
  await expect(page.getByText("Tier 3 Governed · Zero Autonomous Writes")).toBeVisible()
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const width of [320, 1280]) {
  test("HORUS tools and composer reflow at " + width + "px in both themes", async ({ page }) => {
    await page.setViewportSize({ width, height: 840 })
    await page.goto("/")
    if (width < 768) await page.getByTestId("mobile-bottom-tabbar").getByRole("button", { name: "Copilot" }).click()
    const panel = page.getByRole("complementary", { name: "Quantum Agent Lab AI Copilot and Research Radar" })
    const tools = panel.getByRole("group", { name: "HORUS tools" })
    await expect(panel.getByTestId("osiris-cli-connection-badge")).toHaveText("HORUS Tier 1")
    await expect(tools.getByRole("button")).toHaveText(["Compile", "Run", "Drive", "Vercel"])
    const prompt = panel.getByLabel("Quantum Agent Lab Copilot prompt")
    await prompt.fill("Line one\nLine two\nLine three")
    for (const mode of ["light", "dark"]) {
      if (mode === "dark") await page.getByTestId("theme-toggle").click()
      await expect(page.locator("html")).toHaveCSS("color-scheme", mode)
      await expect(prompt).toBeInViewport()
      await expect(panel.getByTestId("right-tab-copilot")).toHaveAttribute("aria-pressed", "true")
      await expect.poll(() => panel.evaluate(root => {
        const labels = root.querySelectorAll('button, button span, [role="group"], form, [data-testid="copilot-workbench-context-bar"]')
        return Array.from(labels).filter(label => label.clientWidth > 1 && label.scrollWidth > label.clientWidth + 1)
          .map(label => label.textContent)
      })).toEqual([])
      const stream = await panel.getByTestId("copilot-workbench-context-bar").evaluate(el => el.parentElement!.getBoundingClientRect().bottom)
      expect(stream).toBeLessThanOrEqual((await tools.boundingBox())!.y)
      await expect(prompt).toHaveValue("Line one\nLine two\nLine three")
    }
    await panel.getByRole("button", { name: "Workbench shortcuts" }).press("Enter")
    await expect(panel.getByRole("group", { name: "Workbench shortcuts" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(prompt).toBeFocused()
  })
}

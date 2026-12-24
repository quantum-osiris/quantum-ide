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
  await expect(chrome).toHaveAttribute("content", "#07090e")
  await page.reload()
  await expect(root).toHaveCSS("color-scheme", "dark")
  await expect(toggle).toHaveAccessibleName("Switch to light mode")
  await toggle.click()
  await expect(root).toHaveCSS("color-scheme", "light")
  await page.reload()
  await expect(root).toHaveCSS("color-scheme", "light")
  await expect(chrome).toHaveAttribute("content", "#f3f6fa")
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

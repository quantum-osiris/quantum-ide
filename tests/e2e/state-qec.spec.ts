import { expect, test, type Page } from "@playwright/test"

const bell = `OPENQASM 3.0;
include "stdgates.inc";
qubit[2] q;
bit[2] c;
h q[0];
cx q[0], q[1];
c[0] = measure q[0];
c[1] = measure q[1];
`

const editor = (page: Page) => page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
const state = (page: Page) => page.getByTestId("state-qec-panel")
const sphere = (page: Page, q: number) => page.getByTestId("bloch-q" + q)

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin) return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { configured: false } })
    return route.continue()
  })
  await page.goto("/")
  await page.getByTestId("tab-state").click()
  await expect(sphere(page, 4)).toBeVisible()
})

test("keyboard selection links syndrome bits and Bloch cards, with measured control and phase failure", async ({ page }) => {
  const injected = page.getByTestId("qec-injected"), control = page.getByTestId("qec-control")
  await expect(injected).toContainText("|11000⟩")
  await expect(state(page).locator("[data-executor]")).toHaveAttribute("data-executor", "Web Worker (TypeScript)")
  await expect(injected).toContainText("Recovery 100%")
  await expect(control).toContainText("|00000⟩")
  await injected.getByRole("button", { name: /Outcome q\[1\]/ }).press("Enter")
  await expect(sphere(page, 1)).toHaveAttribute("aria-pressed", "true")
  await expect(control.getByRole("button", { name: /Outcome q\[1\]/ })).toHaveAttribute("aria-pressed", "true")
  const q3 = injected.getByRole("button", { name: /Syndrome q\[3\]/ })
  await q3.focus()
  await q3.press("Enter")
  await expect(sphere(page, 3)).toHaveAttribute("aria-pressed", "true")
  await sphere(page, 4).press("Space")
  await expect(control.getByRole("button", { name: /Syndrome q\[4\]/ })).toHaveAttribute("aria-pressed", "true")
  await expect(sphere(page, 4)).toHaveAccessibleName(/2Q degree.*⟨X, Y, Z⟩/)
  const initial = await editor(page).inputValue()
  await page.getByTestId("fault-target-x_q2").click()
  await expect(injected).toContainText("|10000⟩")
  await page.getByTestId("fault-target-z_q1").click()
  await expect(injected).toContainText("Syndrome 00")
  await expect(injected).toContainText("|00001⟩")
  await expect(injected).not.toContainText("Recovery 100%")
  await expect(control).toContainText("Recovery 100%")
  await expect(editor(page)).toHaveValue(initial)
  await page.getByTestId("fault-target-x_q0").click()
  await page.getByTestId("sync-fault-to-editor-btn").click()
  await expect(editor(page)).toHaveValue(/inject_error\(\) @ \[0\]/)
})

test("stale state clears and both Bell marginals display zero expectations and purity 0.5", async ({ page }) => {
  await editor(page).fill(bell)
  await expect(sphere(page, 4)).toHaveCount(0)
  await page.getByTestId("run-in-browser-btn").click()
  await page.getByTestId("tab-state").click()
  for (const q of [0, 1]) {
    const card = sphere(page, q)
    await expect(card).toHaveAccessibleName(/purity 0\.500.*⟨X, Y, Z⟩ 0\.000, 0\.000, 0\.000/)
    await expect(card).toContainText("Purity0.500")
  }
  const ring = sphere(page, 0).locator("svg g[transform]").first()
  const original = await ring.getAttribute("transform")
  await state(page).getByRole("button", { name: "Rotate view" }).click()
  await expect(ring).not.toHaveAttribute("transform", original!)
})

test("light and dark State & QEC cards fit desktop, foldable and phone widths", async ({ page }) => {
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    if (width === 390) await page.getByTestId("theme-toggle").click()
    await expect(state(page)).toBeVisible()
    await expect(page.getByTestId("qec-control")).toBeVisible()
    const overflow = await state(page).evaluate(el =>
      [el, ...el.querySelectorAll("section,button")].filter(node => node.scrollWidth > node.clientWidth + 1)
        .map(node => node.getAttribute("data-testid") || node.textContent?.slice(0, 24)))
    expect(overflow, "overflow at " + width).toEqual([])
  }
})

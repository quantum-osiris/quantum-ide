import { expect, test, type Page } from "@playwright/test"

// The result line, session runs and dry-run layout, at every width named in the Dec 23 editor audit.
// Offline: no provider calls, no QPU.

const WIDTHS = [320, 457, 640, 1024, 1280, 1440, 1920]

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin || route.request().method() !== "GET") return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } })
    return route.continue()
  })
})

async function open(page: Page, width: number, height = 900) {
  await page.setViewportSize({ width, height })
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeAttached()
  await page.evaluate(() => document.fonts.ready)
}
const tier = async (page: Page, name: "browser" | "preflight" | "hardware") => {
  const select = page.getByRole("combobox", { name: "Execution tier" })
  if (await select.isVisible()) {
    await select.selectOption({ browser: "tier1_browser", preflight: "tier2_preflight", hardware: "tier3_hardware" }[name])
  } else await page.getByTestId("exec-tier-" + name).click()
}
/** Facts the reader can see any part of, and whether each one is whole. */
const shownFacts = (page: Page) => page.getByTestId("run-status").evaluate(line => {
  const row = line.querySelector(".wb-run-facts")!
  const inline = getComputedStyle(row).display === "contents"
  const clip = (inline ? line : row).getBoundingClientRect()
  return [...row.querySelectorAll<HTMLElement>(":scope>div:not(.wb-run-text)")].flatMap(el => {
    const box = el.getBoundingClientRect()
    if (!box.width || box.top >= clip.bottom || box.left >= clip.right) return []
    return [{ state: el.dataset.state, text: el.innerText, whole: box.right <= clip.right + 1 && box.bottom <= clip.bottom + 1 }]
  })
})
const sourceLines = (page: Page) => page.getByTestId("dna-code-editor").locator("textarea").evaluate(input => {
  const style = getComputedStyle(input)
  return Math.floor((input.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight))
})

for (const width of WIDTHS) {
  test(`result line fits, follows the target and covers no code at ${width}px`, async ({ page }) => {
    await open(page, width)
    const line = page.getByTestId("run-status")
    await expect(line).toBeVisible()
    await expect(line).toContainText("SIMULATOR")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    const box = (await line.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    const editor = (await page.getByTestId("dna-code-editor").boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(editor.y)

    await expect(page.getByTestId("open-session-runs")).toContainText("(1)", { timeout: 15_000 })
    expect((await shownFacts(page)).filter(fact => !fact.whole)).toEqual([])
    await tier(page, "preflight")
    await expect(line).toContainText("DRY RUN")
    const dryRun = await shownFacts(page)
    expect(dryRun.filter(fact => !fact.whole)).toEqual([])
    expect(dryRun.filter(fact => fact.state === "missing").map(fact => fact.text).join()).toContain("No live snapshot")
    if (width < 1024) await expect(line).toContainText("Nothing executed")
    await expect(line).not.toContainText("SIMULATOR")
    await tier(page, "hardware")
    await expect(line).toContainText("STAGING ONLY")
    await expect(line.locator("[data-kind=hardware]")).toHaveCount(0)
  })
}

test("a dry run at 1440x900 leaves at least 10 source lines in view", async ({ page }) => {
  await open(page, 1440)
  await tier(page, "preflight")
  await expect(page.getByTestId("preflight-estimates")).toBeVisible()
  expect(await sourceLines(page)).toBeGreaterThanOrEqual(10)
  await page.getByTestId("preflight-estimates").locator("summary").click()
  await expect(page.getByTestId("preflight-swap-inflation-alert")).toBeVisible()
})

test("a dry run at 1024x768 keeps the editor and its view buttons in reach", async ({ page }) => {
  await open(page, 1024, 768)
  await tier(page, "preflight")
  expect(await sourceLines(page)).toBeGreaterThanOrEqual(4)
  const controls = page.locator(".wb-controls")
  expect(await controls.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
})

test("the filename stays on one line and activity labels fit at 1920px", async ({ page }) => {
  await open(page, 1920, 1080)
  await tier(page, "preflight")
  const name = page.getByTestId("workbench-primary-toolbar").locator(".wb-document strong")
  expect((await name.boundingBox())!.height).toBeLessThan(22)
  for (const button of await page.getByTestId("activity-bar").getByRole("button").all())
    expect(await button.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
})

test("an identical rerun is reported as reproduced and two runs can be compared", async ({ page }) => {
  await open(page, 1920, 1080)
  await page.getByTestId("run-in-browser-btn").click()
  await expect(page.getByTestId("open-session-runs")).toContainText("(2)")
  await page.getByTestId("open-session-runs").click()
  const runs = page.getByTestId("session-runs")
  await expect(runs).toContainText("Reproduces run 1")
  await runs.getByRole("checkbox", { name: /Compare run 1,/ }).check()
  await runs.getByRole("checkbox", { name: /Compare run 2,/ }).check()
  await expect(page.getByTestId("run-comparison")).toContainText("Same file, source and settings.")
  await expect(page.getByTestId("run-comparison")).toContainText("0.0%")
})

test("hovering a target does not make it look selected, and Ctrl+Enter never stages hardware", async ({ page }) => {
  await open(page, 1920, 1080)
  const active = page.getByTestId("exec-tier-browser")
  const other = page.getByTestId("exec-tier-hardware")
  const background = (el: typeof other) => el.evaluate(n => getComputedStyle(n).backgroundColor)
  await other.hover()
  expect(await background(other)).not.toBe(await background(active))
  await other.click()
  await page.getByTestId("dna-code-editor").locator("textarea").press("Control+Enter")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("the activity bar stays when the side bar is collapsed", async ({ page }) => {
  await open(page, 1280, 800)
  const bar = page.getByTestId("activity-bar")
  await expect(bar).toBeHidden()
  await page.keyboard.press("Control+b")
  await expect(bar).toBeVisible()
  await bar.getByRole("button", { name: "Circuits" }).click()
  await expect(bar).toBeHidden()
})

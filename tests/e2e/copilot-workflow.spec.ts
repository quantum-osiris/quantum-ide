import { expect, test, type Page } from "@playwright/test"

async function guestWorkbench(page: Page) {
  const modelRequests: string[] = []
  await page.route("**/api/osiris/copilot", async (route) => {
    modelRequests.push(route.request().method())
    await route.abort()
  })
  await page.goto("/")
  await expect(page.getByTestId("workbench-root-shell")).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  return modelRequests
}

test("Copilot keeps the thread, draft and local ledger context across the research tools", async ({ page }) => {
  const model = await guestWorkbench(page)
  const prompt = page.getByLabel("Quantum Agent Lab Copilot prompt")
  await prompt.fill("Keep this draft")
  const prior = page.getByTestId("research-radar-prior-art")
  await expect(prior).toContainText("Search the local ledger")
  await prior.click()
  const turn = page.getByTestId("copilot-local-turn")
  await expect(turn).toHaveCount(1)
  for (const tab of ["radar", "integrations"]) {
    await page.getByTestId(`right-tab-${tab}`).click()
    await expect(prompt).toBeHidden()
    await page.getByTestId("right-tab-copilot").click()
    await expect(turn).toBeVisible()
    await expect(prompt).toHaveValue("Keep this draft")
  }
  await page.getByRole("button", { name: "Workbench shortcuts" }).click()
  await page.getByRole("button", { name: /Find Zenodo records/ }).click()
  await expect(page.getByTestId("research-integrations-panel").getByRole("button", { name: "Zenodo", exact: true })).toHaveAttribute("aria-pressed", "true")
  await page.getByTestId("right-tab-copilot").click()
  await expect(prompt).toHaveValue("Keep this draft")
  expect(model).toEqual([])
})

test("Alt+Enter attaches selected operations, allows removal and never edits the circuit", async ({ page }) => {
  const model = await guestWorkbench(page)
  const editor = page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
  const before = await editor.inputValue()
  const select = async () => {
    await editor.focus()
    await editor.evaluate((el: HTMLTextAreaElement) => {
      const index = el.value.indexOf("bond d0, d1")
      if (index < 0) throw Error("Expected the adaptive QEC example")
      el.setSelectionRange(index, el.value.indexOf("\n", index))
    })
    await editor.press("Alt+Enter")
  }
  const context = page.getByTestId("copilot-attached-context")
  await select()
  await expect(context).toContainText(/Explain line \d+ of adaptive_qec.dna/)
  await expect(page.getByTestId("copilot-local-turn")).toHaveCount(0)
  await page.getByLabel("Remove attached context").click()
  await expect(context).toHaveCount(0)
  await select()
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page.getByTestId("copilot-local-turn")).toContainText(/mapped operation/)
  await expect(page.getByTestId("copilot-governed-patch")).toHaveCount(0)
  await expect(editor).toHaveValue(before)
  expect(model).toEqual([])
})

test("stale action runs the chosen shot count and seed, leaving no fake chat receipt", async ({ page }) => {
  const model = await guestWorkbench(page)
  await page.getByRole("combobox", { name: "Shots:", exact: true }).selectOption("256")
  await page.getByRole("spinbutton", { name: "Seed:", exact: true }).fill("11")
  const refresh = page.getByTestId("refresh-stale-simulation")
  await expect(refresh).toContainText("256 shots · seed 11")
  await refresh.click()
  await expect(refresh).toHaveCount(0)
  await expect(page.getByTestId("stress-test-heron-qccd")).toContainText("/256")
  await expect(page.getByTestId("copilot-local-turn")).toHaveCount(0)
  expect(model).toEqual([])
})

test("small-screen commands open tools without sending text to a model", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const model = await guestWorkbench(page)
  await page.getByTestId("mobile-bottom-tabbar").getByRole("button", { name: "Copilot" }).click()
  const prompt = page.getByLabel("Quantum Agent Lab Copilot prompt")
  await expect(prompt).toBeInViewport()
  await prompt.fill("/radar")
  await prompt.press("Enter")
  await expect(page.getByLabel("Research radar keywords")).toBeVisible()
  await page.getByTestId("right-tab-copilot").click()
  await expect(prompt).toHaveValue("")
  await prompt.fill("/github")
  await prompt.press("Enter")
  await expect(page.getByRole("button", { name: /Browse .dna/ })).toBeVisible()
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  expect(model).toEqual([])
})

test("research programs ask before replacing edits and retain the unsent draft on cancel", async ({ page }) => {
  const model = await guestWorkbench(page)
  const editor = page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
  const edited = (await editor.inputValue()) + "\n// Unsaved work"
  await editor.fill(edited)
  const prompt = page.getByLabel("Quantum Agent Lab Copilot prompt")
  await prompt.fill("Draft about this circuit")
  await page.getByTestId("research-programs-open").click()
  const confirmed = page.waitForEvent("dialog")
  page.once("dialog", dialog => dialog.dismiss())
  await page.getByTestId("research-load").click()
  expect((await confirmed).message()).toContain("Replace your unsaved editor changes")
  await page.getByLabel("Close research programs").click()
  await expect(editor).toHaveValue(edited)
  await expect(prompt).toHaveValue("Draft about this circuit")
  expect(model).toEqual([])
})

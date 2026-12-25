import { createHash } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"

const prompt = (page: Page) => page.getByLabel("Quantum Agent Lab Copilot prompt")
const editor = (page: Page) => page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
const source = "OPENQASM 3.0;\ninclude \"stdgates.inc\";\nqubit[1] q;\nx q[0];\n"
const sha = createHash("sha256").update(source).digest("hex")
const scope = "f".repeat(64)

async function start(page: Page) {
  const forbidden: string[] = []
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname
    if (path === "/api/osiris/copilot" || path.includes("submit") || path.startsWith("/api/bluequbit")) {
      forbidden.push(path)
      return route.abort()
    }
    return route.continue()
  })
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  return forbidden
}

test("one HORUS pane preserves a draft through collapse, breakpoint and local commands", async ({ page }) => {
  const forbidden = await start(page)
  const initial = await editor(page).inputValue()
  await prompt(page).fill("Compare the two results")
  await page.getByRole("button", { name: "Collapse Copilot pane" }).click()
  await expect(prompt(page)).toBeHidden()
  await page.getByRole("button", { name: "Expand Copilot pane" }).click()
  await expect(prompt(page)).toHaveValue("Compare the two results")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByTestId("mobile-bottom-tabbar").getByRole("button", { name: "Copilot" }).click()
  await expect(prompt(page)).toHaveValue("Compare the two results")
  await prompt(page).fill("/compile")
  await prompt(page).press("Enter")
  await expect(page.getByTestId("tab-terminal")).toBeVisible()
  await expect(editor(page)).toHaveValue(initial)
  await page.setViewportSize({ width: 1340, height: 860 })
  await page.getByTestId("research-radar-prior-art").click()
  await expect(page.getByTestId("copilot-local-turn")).toContainText("[FIXTURE]")
  await prompt(page).fill("/unknown")
  await prompt(page).press("Enter")
  await expect(page.getByText(/Unknown shortcut/)).toBeVisible()
  expect(forbidden).toEqual([])
})

test("Vercel status and backend setup are review-only, and preserve editor state", async ({ page }) => {
  const forbidden = await start(page)
  const traffic: string[] = []
  await page.route("**/api/horus/integrations", route => {
    traffic.push(route.request().postDataJSON().tool)
    return route.fulfill({ json: { entries: [{ id: "dpl_a", title: "Preview", detail: "READY", created: "2026-01-01", sha }] } })
  })
  const initial = (await editor(page).inputValue()) + "\n// work in progress"
  await editor(page).fill(initial)
  await page.getByRole("button", { name: "Vercel", exact: true }).click()
  expect(traffic).toEqual([])
  await page.getByRole("button", { name: "Check status" }).click()
  await expect(page.getByRole("dialog")).toContainText("READY")
  await page.keyboard.press("Escape")
  await prompt(page).fill("/backends")
  await prompt(page).press("Enter")
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Open Quantum")
  await expect(dialog).toContainText("BlueQubit")
  await expect(dialog).toContainText("IBM")
  await page.keyboard.press("Escape")
  await expect(editor(page)).toHaveValue(initial)
  expect(traffic).toEqual(["vercel-list"])
  expect(forbidden).toEqual([])
})

test("Drive snapshots require review, verify the source and respect unsaved work", async ({ page }) => {
  const forbidden = await start(page)
  const traffic: string[] = []
  await page.route("**/api/horus/integrations", route => {
    const { tool } = route.request().postDataJSON()
    traffic.push(tool)
    return route.fulfill({ json: tool === "drive-list" ?
      { entries: [{ id: "file1", title: "sample.qasm", detail: "Drive", sha, created: "2026-01-01" }], scope, upload: true } :
      { artifact: { source, filename: "sample.qasm", evidence: "[ASSERTED]", sha } } })
  })
  const initial = (await editor(page).inputValue()) + "\n// unsaved"
  await editor(page).fill(initial)
  await page.getByRole("button", { name: "Drive", exact: true }).click()
  await page.getByRole("button", { name: "List snapshots" }).click()
  await page.getByRole("button", { name: "Review", exact: true }).click()
  const open = page.getByRole("button", { name: "Open as local project" })
  page.once("dialog", dialog => dialog.dismiss())
  await open.click()
  await expect(editor(page)).toHaveValue(initial)
  page.once("dialog", dialog => dialog.accept())
  await open.click()
  await expect(editor(page)).toHaveValue(source)
  await expect(page.getByTestId("studio-file-bar")).toContainText("sample.qasm")
  expect(traffic).toEqual(["drive-list", "drive-read"])
  expect(forbidden).toEqual([])
})

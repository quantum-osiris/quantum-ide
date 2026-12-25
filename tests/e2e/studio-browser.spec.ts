import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { expect, test, type Page } from "@playwright/test"

const sha = (source: string) => createHash("sha256").update(source).digest("hex")
const rail = (page: Page) => page.getByRole("region", { name: "Studio project explorer" })
const editor = (page: Page) => page.getByTestId("dna-code-editor").locator("textarea")
const captureDialog = (page: Page) => page.getByRole("dialog", { name: "Capture a source" })

test.use({ viewport: { width: 1440, height: 940 } })

async function capture(page: Page, source: string) {
  const dialog = captureDialog(page)
  await dialog.getByLabel("Source passage").fill(source)
  await dialog.getByRole("button", { name: /^circuit$/i }).click()
  await dialog.getByRole("button", { name: "Open in editor" }).click()
}

test("legacy Studio uses the Workbench simulator and preserves its exact source digest", async ({ page }) => {
  const writes: string[] = []
  await page.route("**/api/horus/**", route => {
    const request = route.request()
    if (request.method() !== "GET") writes.push(request.url())
    return route.fulfill({ status: 401, json: { error: "unauthenticated" } })
  })
  await page.goto("/horus-capture.html?from=demo")
  expect(new URL(page.url()).pathname).toBe("/")
  expect(new URL(page.url()).searchParams.get("from")).toBe("demo")
  await capture(page, "Prepare a 4-qubit GHZ state using a binary tree and measure in Z.")
  await expect(editor(page)).toHaveValue(/organism GHZ4/)
  await expect(page.getByTestId("studio-text-editor")).toHaveCount(0)
  const source = await editor(page).inputValue()
  await page.getByTestId("run-in-browser-btn").click()
  await expect(page.getByTestId("measurement-histogram")).toBeVisible()
  await page.getByTestId("tab-evidence-receipt").click()
  await expect(page.getByTestId("receipt-integrity-badge")).toContainText("INTEGRITY_VERIFIED")
  await expect(page.getByTestId("digest-source-sha256")).toHaveText(sha(source))
  expect(writes).toEqual([])
})

test("Studio starts light on a dark device, remembers an explicit choice and fits a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 })
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/studio")
  const dialog = captureDialog(page)
  await expect(dialog).toBeVisible()
  await expect(page.locator("html")).toHaveClass(/\blight\b/)
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  await dialog.getByRole("button", { name: "Close project dialog" }).click()
  await page.getByRole("button", { name: "Switch to dark mode" }).click()
  await page.goto("/studio")
  await expect(dialog).toBeVisible()
  await expect(page.locator("html")).toHaveClass(/\bdark\b/)
  await capture(page, "Prepare a Bell pair and measure ZZ.")
  await expect(editor(page)).toHaveValue(/organism BellPair/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await page.getByRole("button", { name: "Switch to light mode" }).click()
  await expect(page.locator("html")).toHaveClass(/\blight\b/)
})

test("a versioned organism survives capture, local edits, file changes and a declined replacement", async ({ page }) => {
  const source = [
    "lang dna 0.5;",
    "organism Bell {",
    "  gene pair() on a, b { helix a; bond a, b; cleave a -> ca; cleave b -> cb; }",
    "  genome { pair() @ [0, 1]; }",
    "}",
    "",
  ].join("\n")
  await page.goto("/studio")
  await capture(page, source)
  await expect(editor(page)).toHaveValue(source)
  const edited = source + "// edited copy"
  await editor(page).fill(edited)
  const files = rail(page).getByRole("group", { name: "Project files" })
  await files.getByRole("button", { name: "source.txt" }).click()
  await expect(page.getByTestId("studio-text-editor")).toHaveValue(source)
  await expect(page.getByTestId("studio-text-editor")).not.toBeEditable()
  await files.getByRole("button", { name: "imported.dna" }).click()
  await expect(editor(page)).toHaveValue(edited)
  await rail(page).getByRole("button", { name: "Capture" }).click()
  const dismiss = page.waitForEvent("dialog")
  page.once("dialog", dialog => dialog.dismiss())
  await capture(page, "Prepare a Bell pair")
  expect((await dismiss).message()).toContain("Replace this unsaved project")
  await page.keyboard.press("Escape")
  await expect(editor(page)).toHaveValue(edited)
})

test("import, convert a selection, edit notes, create and rename a file, then round-trip the project", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  async function upload(name: string, buffer: Buffer) {
    await rail(page).getByRole("button", { name: "Import" }).click()
    await page.getByLabel("Project or source file").setInputFiles({ name, mimeType: "text/plain", buffer })
  }
  const excerpt = "Prepare a 4-qubit GHZ state and measure in Z."
  const source = "Bell pair baseline\n" + excerpt
  await upload("notes.md", Buffer.from(source))
  const text = page.getByTestId("studio-text-editor")
  await expect(text).toHaveValue(source)
  await text.selectText()
  await text.evaluate((node: HTMLTextAreaElement, start) => node.setSelectionRange(start, node.value.length), source.indexOf(excerpt))
  const bar = page.getByTestId("studio-file-bar")
  await bar.getByRole("button", { name: "Convert" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Selection")
  await dialog.getByRole("button", { name: /^circuit$/i }).click()
  await dialog.getByRole("button", { name: "Add file to project" }).click()
  await expect(editor(page)).toHaveValue(/organism GHZ4/)
  await bar.getByRole("button", { name: "Notes" }).click()
  await dialog.getByLabel("Add a note").fill("Compare with the linear chain.")
  await dialog.getByRole("button", { name: "Add note" }).click()
  await rail(page).getByRole("button", { name: "New file" }).click()
  await dialog.getByLabel("Filename").fill("experiment.md")
  await dialog.getByRole("button", { name: "Create file" }).click()
  await text.fill("# Experiment 1")
  await bar.getByRole("button", { name: "Rename file experiment.md" }).click()
  await dialog.getByLabel("Filename").fill("control.md")
  await dialog.getByRole("button", { name: "Rename" }).click()
  await rail(page).getByRole("button", { name: "Export" }).click()
  const download = page.waitForEvent("download")
  await dialog.getByRole("button", { name: "Export .horus.json" }).click()
  const bytes = await readFile(await (await download).path())
  const project = JSON.parse(bytes.toString())
  expect(project).toMatchObject({
    schema: "horus.studio/1", source, active: "control.md",
    files: { "notes.md": source, "excerpt.txt": excerpt, "control.md": "# Experiment 1" },
  })
  expect(project.messages.at(-1)).toEqual({ role: "user", text: "Compare with the linear chain." })
  expect(project.files["ghz4.dna"]).toContain("organism GHZ4")
  page.once("dialog", dialog => dialog.accept())
  await upload("roundtrip.horus.json", bytes)
  await expect(dialog).toBeHidden()
  await expect(text).toHaveValue("# Experiment 1")
  await expect(rail(page).getByRole("button", { name: "ghz4.dna" })).toBeVisible()
})

test("capture owns keyboard shortcuts and a declined client navigation retains the project", async ({ page }) => {
  await page.goto("/studio")
  const passage = captureDialog(page).getByLabel("Source passage")
  const text = "Prepare a Bell pair and measure ZZ."
  await passage.fill(text)
  await passage.press("Control+s")
  await passage.press("Control+k")
  await expect(passage).toHaveValue(text)
  await capture(page, text)
  const buffer = await editor(page).inputValue()
  const prompt = page.waitForEvent("dialog").then(async dialog => {
    await dialog.dismiss()
    return dialog.message()
  })
  await page.locator('footer a[href="/about"]:visible').first().click()
  expect(await prompt).toContain("discard unsaved changes")
  await expect(editor(page)).toHaveValue(buffer)
})

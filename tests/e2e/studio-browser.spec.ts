import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { expect, test } from "@playwright/test"
import { simulateSource } from "../../lib/quantum/engine"

const studio = "/horus-capture.html"
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")

test.beforeEach(async ({ page }) => {
  // Exercise the real document, worker and editor. A guest should never submit a job or save a project.
  await page.route("**/api/**", async route => {
    if (route.request().method() === "GET") return route.continue()
    await route.abort()
    throw new Error("Unexpected API write from a local Studio session")
  })
})

test("the GHZ demo produces a replayable local receipt for the displayed source and OpenQASM", async ({ page }) => {
  await page.goto(studio)
  const editor = page.getByLabel("File editor")
  const source = await editor.inputValue()
  const result = page.locator("#result")
  await expect(result.getByRole("img", { name: "Compiled gates in scheduled columns" })).toBeVisible()
  await page.getByRole("button", { name: "Simulate", exact: true }).click()
  await expect(result).toContainText("SIMULATED")
  await page.getByRole("button", { name: "OpenQASM" }).click()
  const qasm = await result.locator("pre").textContent()
  await page.getByRole("button", { name: "Evidence" }).click()
  const evidence = JSON.parse(await result.locator("pre").last().innerText())
  expect(evidence).toMatchObject({
    compiler_sha256: sha256(readFileSync("lib/quantum/engine.ts")),
    worker_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    source_sha256: sha256(source),
    qasm_sha256: sha256(qasm!),
    receipt: { evidence_class: "SIMULATED", hardware: false, shots: 1024, seed: 42 },
  })
  const replay = simulateSource(source, { shots: 1024, seed: 42, timestamp: evidence.receipt.timestamp })
  expect(Object.keys(evidence.counts).sort()).toEqual(["0000", "1111"])
  expect(evidence.counts).toEqual(replay.counts)
  expect(evidence.receipt).toEqual(replay.receipt)
  await editor.fill(source + "\n// changed")
  await page.getByRole("button", { name: "Evidence" }).click()
  await expect(result).not.toContainText(evidence.receipt.receipt_sha256)
})

test("Studio defaults to light and shares an explicit dark choice with the real mobile Workbench handoff", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(studio)
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light")
  await page.getByRole("button", { name: "Switch to dark mode" }).press("Enter")
  await page.reload()
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark")
  await expect(page.getByRole("button", { name: "Switch to light mode" })).toBeInViewport()
  const source = await page.getByLabel("File editor").inputValue()
  await page.getByRole("button", { name: "Files", exact: true }).click()
  await page.getByRole("button", { name: "Open in Workbench" }).click()
  await expect(page.getByTestId("studio-transfer-status")).toContainText("Local copy")
  await expect(page).toHaveURL(/\/workbench$/)
  await expect(page.getByTestId("dna-code-editor").locator("textarea")).toHaveValue(source)
  await expect(page.getByTestId("measurement-histogram")).toBeVisible()
  await page.getByRole("button", { name: "Switch to light mode" }).click()
  await expect(page.locator("html")).toHaveClass(/\blight\b/)
  await page.goto(studio)
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light")
})

test("a versioned Bell organism survives capture and cannot silently run as a template", async ({ page }) => {
  const source = [
    "lang dna 0.5;",
    "organism Bell {",
    "  gene pair() on a, b { helix a; bond a, b; cleave a -> ca; cleave b -> cb; }",
    "  genome { pair() @ [0, 1]; }",
    "}",
    "",
  ].join("\n")
  await page.goto(studio)
  await page.getByRole("button", { name: "Capture", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Capture a source" })
  await dialog.getByLabel("Source passage").fill(source)
  await dialog.getByRole("button", { name: "Circuit" }).click()
  const editor = page.getByLabel("File editor")
  await expect(editor).toHaveValue(source)
  await page.getByRole("button", { name: "Simulate", exact: true }).click()
  await expect(page.locator("#result")).toContainText("dnalang-core")
  await expect(page.locator("#result .bar")).toHaveCount(0)
  await editor.fill("// edited copy")
  await page.locator("#tabs").getByRole("button", { name: "source.txt" }).click()
  await expect(editor).toHaveValue(source)
  await expect(editor).not.toBeEditable()
})

test("unusual readout order is visible and a confirmed edit transfers once", async ({ page }) => {
  const source = [
    "organism Reverse {",
    "  gene pair() on a, b { flip a; cleave b -> cb; cleave a -> ca; }",
    "  genome { pair() @ [0, 1]; }",
    "}",
  ].join("\n")
  await page.goto(studio)
  const editor = page.getByLabel("File editor")
  await editor.fill(source)
  await editor.press("Shift+Tab")
  await expect(editor).not.toBeFocused()
  await page.getByRole("button", { name: "Simulate", exact: true }).click()
  await expect(page.locator("#result")).toContainText("Check measurement order")
  await page.getByRole("button", { name: "Open in Workbench" }).click()
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(editor).toHaveValue(source)
  const dialogs: string[] = []
  page.on("dialog", async d => { dialogs.push(d.type()); await d.accept() })
  await page.getByRole("button", { name: "Open in Workbench" }).click()
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByTestId("dna-code-editor").locator("textarea")).toHaveValue(source)
  expect(dialogs).toEqual([])
})

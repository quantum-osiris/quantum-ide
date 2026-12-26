import { expect, test, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { verifyReplicationCapsule } from "../../lib/quantum/replication-capsule"
import { jcsSha256Hex } from "../../lib/osiris/jcs"
import { revisionLinks } from "../../lib/horus/revision-links"
import { unpackCapsule } from "../../lib/quantum/capsule-zip"

test.beforeEach(async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin) return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { configured: false } })
    return route.continue()
  })
})

async function openResearch(page: Page) {
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await page.getByTestId("publication-tools").click()
}

test("export standalone figures and verify a locally signed capsule without changing the source", async ({ page }) => {
  await openResearch(page)
  const editor = page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
  const source = await editor.inputValue()
  const dialog = page.getByRole("dialog", { name: "Research tools" })
  async function download(name: string, ext: string) {
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByRole("button", { name }).click(),
    ])
    expect(file.suggestedFilename()).toMatch(new RegExp(ext + "$"))
    return readFile(await file.path())
  }
  expect((await download("Circuit SVG", "svg")).toString()).toContain("<svg")
  expect((await download("LaTeX · quantikz", "tex")).toString()).toContain("\\begin{quantikz}")
  await dialog.getByLabel("Author or organization").fill("Example Lab")
  const archive = await download("Download signed .qal.zip", "qal\\.zip")
  const digest = await dialog.getByRole("status").locator("code").innerText()
  expect((await verifyReplicationCapsule(archive, digest)).evidence).toBe("[SIM]")
  const files = unpackCapsule(archive)
  expect(files["source.dna"]).toBe(source)
  expect(files["CITATION.cff"]).toContain("Example Lab")
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(editor).toHaveValue(source)
})

test("compare local noise presets, restrict parity to observed wires and clear stale results", async ({ page }) => {
  await openResearch(page)
  const dialog = page.getByRole("dialog", { name: "Research tools" })
  await dialog.getByRole("button", { name: "Compare", exact: true }).click()
  const button = dialog.getByRole("button", { name: "Compare runs" })
  const result = dialog.getByTestId("benchmark-comparison")
  await dialog.getByLabel("Noise B").selectOption("ideal")
  await dialog.getByLabel("Syndrome wires").fill("3,4")
  await button.click()
  await expect(result).toContainText("1.00000")
  await expect(result).toContainText("0.00000")
  await expect(result).toContainText("q3 ⊕ q4")
  await dialog.getByLabel("Noise B").selectOption("qccd")
  await expect(result).toHaveCount(0)
  await button.click()
  await expect(result).toContainText("Ideal unitary")
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(result).toBeVisible()
  expect(await dialog.evaluate(d => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1)
})

test("compare two verified workspace revisions through read-only history", async ({ page }) => {
  const scope = {
    owner: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    orgId: "cccccccc-cccc-4ccc-accc-cccccccccccc",
    workspaceId: "dddddddd-dddd-4ddd-addd-dddddddddddd",
  }
  function snapshot(revision: number, previousEntrySha256: string, gate: string) {
    const project = {
      id: "00000000-0000-4000-8000-000000000001", title: "Example", schema: "horus.studio/1",
      origin: "fixture", source: "sample", active: "demo.qasm", messages: [],
      files: { "demo.qasm": 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[1] q;\nbit[1] c;\n' + gate + " q[0];\nc = measure q;" },
    }
    const data = {
      id: project.id, title: project.title, revision, previousEntrySha256, updatedAt: "2026-12-25T00:00:00.000Z",
      projectSha256: jcsSha256Hex(project), traceSequence: null, previousTraceEntrySha256: null, traceSha256: null,
    }
    return { project, row: { ...data, ...revisionLinks(scope, data) } }
  }
  const first = snapshot(1, "0".repeat(64), "z")
  const second = snapshot(2, first.row.entrySha256, "x")
  await page.route("**/api/horus/identity*", route => route.fulfill({ json: { ...scope, role: "member" } }))
  await page.route("**/api/horus/workspaces*", route => {
    expect(route.request().method()).toBe("GET")
    const params = new URL(route.request().url()).searchParams
    const { project, row } = params.get("revision") === "1" ? first : second
    const json = params.has("history") ? { revisions: [second.row, first.row] } :
      params.has("id") ? { ...row, project, trace: null } : { projects: [second.row] }
    return route.fulfill({ json: { ...scope, ...json, nextOffset: null } })
  })
  await openResearch(page)
  const dialog = page.getByRole("dialog", { name: "Research tools" })
  const editor = page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
  const original = await editor.inputValue()
  await dialog.getByRole("button", { name: "Compare", exact: true }).click()
  for (const side of ["A", "B"]) {
    await dialog.getByRole("button", { name: "Revision " + side }).click()
    await dialog.getByRole("button", { name: "Load Neon history" }).click()
    await dialog.getByRole("button", { name: /Example · r2/ }).click()
    await expect(dialog.getByText("Select revision")).toBeVisible()
    await dialog.getByRole("button", { name: side === "A" ? /Example · r1/ : /Example · r2/ }).click()
    await expect(dialog.getByText("Select revision")).toHaveCount(0)
  }
  await dialog.getByLabel("Noise B").selectOption("ideal")
  await dialog.getByRole("button", { name: "Compare runs" }).click()
  const result = dialog.getByTestId("benchmark-comparison")
  await expect(result).toContainText("Different ideal action")
  await expect(result).toContainText("A 0.00% · B 100.00%")
  await expect(editor).toHaveValue(original)
})

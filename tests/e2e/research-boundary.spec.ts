import { test, expect } from "@playwright/test"
import { readFile } from "node:fs/promises"

const retired = /quantinuum|helios|nexus|\bh[12][-_.]\d/i

for (const [path, width] of [["/", 1440], ["/workbench", 390]] as const) {
  test(`hardware staging is local, with no retired targets on ${path} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const unexpected: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (request.method() === "GET" && url.href === "http://127.0.0.1:8788/healthz") return
      if (retired.test(url.hostname) || /\/providers\/quantinuum|:8788\/|\/api\/(bluequbit|osiris\/(cli|approvals|integrations))/.test(url.href)) {
        unexpected.push(url.pathname)
      }
    })
    await page.goto(path)
    const tier = page.getByLabel("Execution tier", {exact:true})
    await expect(page.getByTestId("workbench-root-shell")).toBeVisible()
    await expect(page.getByTestId("workbench-target-backend-select")).toBeEnabled()
    if (await tier.isVisible()) await tier.selectOption("tier3_hardware")
    else await page.getByTestId("exec-tier-hardware").click()
    await expect(page.getByTestId("preflight-readiness-strip")).toBeVisible()
    const targets = page.getByTestId("workbench-target-backend-select")
    await expect(targets).not.toContainText(retired)
    await targets.selectOption("ibm_kingston")
    const open = page.getByTestId("open-pcid-staging-btn")
    await open.click()
    const drawer = page.getByRole("dialog", { name: /Hardware staging/ })
    await expect(drawer).toBeVisible()
    await expect(drawer).not.toContainText(retired)
    await expect(drawer.getByRole("button", { name: /ibm_kingston/ })).toHaveAttribute("aria-pressed", "true")
    await expect(drawer.getByRole("button", { name: /Stage via local worker/ })).toBeDisabled()
    if (process.env.OSIRIS_ARTIFACT_DIR) await page.screenshot({ path: process.env.OSIRIS_ARTIFACT_DIR + "/staging-" + width + ".png" })
    const download = page.waitForEvent("download")
    await drawer.getByRole("button", { name: /Export preregistered bundle/ }).click()
    const bundle = JSON.parse(await readFile(await (await download).path(), "utf8"))
    expect(bundle.manifest.backend).toBe("ibm_kingston")
    expect(bundle.manifest.dispatch_state).toBe("NOT_DISPATCHED")
    expect(bundle.cli_command).toContain("--backend ibm_kingston ")
    expect(JSON.stringify(bundle)).not.toMatch(retired)
    await drawer.getByRole("checkbox", { name: /I authorize/ }).check()
    await drawer.getByRole("button", { name: /ibm_fez/ }).click()
    await expect(drawer.getByRole("checkbox", { name: /I authorize/ })).not.toBeChecked()
    await drawer.getByRole("button", { name: /Close hardware/ }).click()
    await open.click()
    await expect(drawer.getByRole("button", { name: /ibm_kingston/ })).toHaveAttribute("aria-pressed", "true")
    await drawer.getByRole("button", { name: /Close hardware/ }).click()
    // Exercise the second handoff as well, with the optional local daemon offline.
    await page.route("http://127.0.0.1:8788/healthz", route => route.abort())
    await page.getByTestId("stage-hardware-dispatch-btn").click()
    const cli = page.getByTestId("cli-target-backend-select")
    await expect(cli).toHaveValue("ibm_kingston")
    await expect(cli).not.toContainText(retired)
    const command = page.getByTestId("hash-locked-npx-cli-command")
    await expect(command).toContainText("--backend ibm_kingston ")
    await cli.selectOption("ibm_fez")
    await expect(command).toContainText("--backend ibm_fez ")
    await page.getByRole("button", { name: /Close osiris-cli/ }).click()
    await expect(targets).toHaveValue("ibm_fez")
    expect(unexpected).toEqual([])
  })
}

test("archived research is visible and provider routes remain retired", async ({ page, request }) => {
  await page.goto("/verify")
  const study = page.getByRole("row").filter({ hasText: "XTOP-005" }).filter({ hasText: "72-circuit" })
  await expect(study).toContainText("All 216,000 shots were on IBM Marrakesh")
  await expect(study).toContainText("independent proposal only")
  await expect(study).toContainText("1,336 HQC budget is an estimate")
  await expect(study).toContainText("a validated design for Quantinuum H2")
  await page.goto("/benchmarks")
  await expect(page.getByText(/HQC and dollar estimates/)).toBeVisible()
  for (const path of ["submit", "test", "dashboard"]) {
    const response = await request.get("/api/osiris/providers/quantinuum/" + path, { maxRedirects: 0 })
    expect(response.status()).toBe(404)
  }
  const oldPage = await request.get("/ide-platform/quantinuum", { maxRedirects: 0 })
  expect([307, 308, 404]).toContain(oldPage.status())
  if (oldPage.status() !== 404) {
    expect(new URL(oldPage.headers().location, oldPage.url()).pathname).toMatch(/^\/(auth)?$/)
  }
})

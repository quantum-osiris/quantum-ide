import { expect, test, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { jcsSha256Hex } from "../../lib/osiris/jcs"

const repository = "quantum-osiris/osiris-cli"
const circuit = "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nx q[0];\nmeasure q -> c;\n"
const panel = (page: Page) => page.getByTestId("research-integrations-panel")
const code = (page: Page) => page.getByTestId("dna-code-editor").locator("textarea")
const browse = (page: Page) => panel(page).getByRole("button", { name: /Browse .dna/ })
const prepare = (page: Page) => panel(page).getByRole("button", { name: "Prepare commit & PR" })

async function open(page: Page) {
  const traffic: string[] = []
  await page.route("**/api/osiris/public-github?*", route => {
    const request = route.request()
    const params = new URL(request.url()).searchParams
    const path = params.get("path")
    traffic.push(request.method() + " " + params.get("repo") + " " + (path ?? "list"))
    const body = path ? { path, content: circuit + "// TOKEN=import-fixture" } :
      { files: [{ path: "examples/test.qasm" }], branch: "develop" }
    return route.fulfill({ json: { source: "LIVE_PUBLIC_API", repo: repository, ...body } })
  })
  await page.route("https://api.github.com/**", route => {
    traffic.push("external request")
    return route.abort()
  })
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await page.getByTestId("right-tab-integrations").click()
  await expect(panel(page)).toBeVisible()
  return traffic
}

test("local GitHub draft exports only the redacted active circuit, metadata and bound hashes", async ({ page }) => {
  const traffic = await open(page)
  const before = await code(page).inputValue()
  await code(page).fill(before + "\n// GITHUB_TOKEN=source-fixture\n")
  await browse(page).click()
  await expect(panel(page).getByText(/LIVE_PUBLIC_API/)).toBeVisible()
  await prepare(page).click()
  const draft = panel(page).getByRole("group", { name: "Local GitHub change draft" })
  await expect(draft.getByLabel("Base branch")).toHaveValue("develop")
  const download = panel(page).getByRole("button", { name: "Download bundle with commit & PR draft" })
  await draft.getByLabel("Change branch").fill("develop")
  await expect(download).toBeDisabled()
  await draft.getByLabel("Change branch").fill("topic/readout")
  await draft.getByLabel("Commit message").fill("Check basis")
  await draft.getByLabel("PR title").fill("Compare readout order")
  await draft.getByLabel("PR description").fill("Check local counts. Bearer fixture-credential")
  const views = panel(page).getByRole("group", { name: "Research integration view" })
  await views.getByRole("button", { name: "Zenodo" }).click()
  await expect(draft).toHaveCount(0)
  await views.getByRole("button", { name: "GitHub" }).click()
  await expect(draft.getByLabel("PR title")).toHaveValue("Compare readout order")
  await draft.locator("summary").click()
  await expect(draft.locator("details")).toContainText("[REDACTED_CREDENTIAL]")
  const event = page.waitForEvent("download")
  await download.click()
  const raw = await readFile(await (await event).path(), "utf8")
  expect(raw).not.toMatch(/fixture-credential|source-fixture/)
  const payload = JSON.parse(raw)
  expect(payload.change_request).toMatchObject({
    repository, delivery: "local_export", base_branch: "develop", head_branch: "topic/readout",
    commit_message: "Check basis", pull_request: { title: "Compare readout order", draft: true },
    credential_redactions: 1, files_sha256: jcsSha256Hex(payload.files), provenance_sha256: jcsSha256Hex(payload.provenance),
  })
  expect(payload.change_request_sha256).toBe(jcsSha256Hex(payload.change_request))
  expect(payload.provenance).toMatchObject({ credential_redactions: 1, receipt_sha256: null, hardware: false })
  expect(payload.files[".github/workflows/osiris-verify.yml"]).toContain('branches: ["develop"]')
  await code(page).fill(before)
  await expect(draft).toHaveCount(0)
  expect(traffic).toEqual(["GET " + repository + " list"])
})

test("changing repositories clears a draft and the public import remains read-only", async ({ page }) => {
  const traffic = await open(page)
  await prepare(page).click()
  await panel(page).getByLabel("Allowlisted public repository").selectOption("quantum-osiris/dnalang-core")
  await expect(prepare(page)).toHaveAttribute("aria-expanded", "false")
  await panel(page).getByLabel("Allowlisted public repository").selectOption(repository)
  await browse(page).click()
  await panel(page).getByRole("button", { name: /examples\/test.qasm/ }).click()
  await expect(code(page)).toHaveValue(circuit + "// [REDACTED_CREDENTIAL]")
  expect(traffic).toEqual(["GET " + repository + " list", "GET " + repository + " examples/test.qasm"])
})

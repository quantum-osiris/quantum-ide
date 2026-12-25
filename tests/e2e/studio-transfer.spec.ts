import { expect, test, type Page } from "@playwright/test"

const id = "4815fb73-6905-415a-9e76-667b9d3b77b8"
const key = "horus.capture." + id
const route = "/workbench?capture=" + id
const bell = "OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0],q[1];\nmeasure q -> c;"

async function stage(page: Page, code: string) {
  // Use the same storage boundary as Studio, without requiring a signed-in account.
  await page.goto("/")
  await page.evaluate(({ key, code }) => {
    sessionStorage.setItem(key, JSON.stringify({ code, filename: "transfer.qasm", at: Date.now() }))
  }, { key, code })
}

test("Studio sends one local circuit and never puts the draft in the URL", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await stage(page, bell)
  const writes: string[] = []
  page.on("request", request => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/")) writes.push(request.url())
  })
  await page.goto(route)
  await expect(page).toHaveURL(/\/workbench$/)
  await expect(page.getByTestId("studio-transfer-status")).toBeVisible()
  const editor = page.getByTestId("dna-code-editor").locator("textarea")
  await expect(editor).toHaveValue(bell)
  await expect(page.getByTestId("measurement-histogram")).toBeVisible()
  expect(await page.evaluate(key => sessionStorage.getItem(key), key)).toBeNull()
  expect(writes).toEqual([])
  const edited = bell + "\n// Keep this change"
  await editor.fill(edited)
  const tabs = page.getByTestId("mobile-bottom-tabbar")
  await tabs.getByRole("button", { name: "Circuits" }).press("Enter")
  const rail = page.getByRole("complementary", { name: "Starter templates and workspace files" })
  await expect(rail.getByRole("region", {name:"Studio project explorer"}).getByRole("button", { name: "Capture", exact: true })).toBeVisible()
  const confirm = page.waitForEvent("dialog")
  page.once("dialog", dialog => dialog.dismiss())
  await rail.getByRole("button", { name: /GHZ 4Q/ }).click()
  expect((await confirm).message()).toContain("Replace your unsaved editor changes")
  await tabs.getByRole("button", { name: "Editor" }).click()
  await expect(editor).toHaveValue(edited)
  await page.goto(route)
  await expect(page.getByRole("alert").filter({ hasText: "transfer unavailable" })).toBeVisible()
  await expect(page.getByTestId("studio-transfer-status")).toHaveCount(0)
})

test("Studio opens a circuit above the local simulation limit in the editor only", async ({ page }) => {
  const source = "OPENQASM 3.0;\nqubit[13] q;\nx q[12];"
  await stage(page, source)
  await page.goto(route)
  await expect(page.getByTestId("studio-transfer-status")).toContainText("13 qubits exceed")
  await expect(page.getByTestId("dna-code-editor").locator("textarea")).toHaveValue(source)
  await expect(page.getByTestId("measurement-histogram")).toHaveCount(0)
  await expect(page.getByTestId("sim-stale-badge")).toHaveCount(0)
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("Conflicting selections and inaccessible session storage do not import data", async ({ page }) => {
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  await stage(page, bell)
  await page.goto(route + "&project=other")
  await expect(page.getByRole("alert").filter({ hasText: "Conflicting" })).toBeVisible()
  await expect(page.getByTestId("dna-code-editor").locator("textarea")).not.toHaveValue(bell)
  expect(await page.evaluate(key => sessionStorage.getItem(key), key)).toBeNull()
  await page.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() { throw new DOMException("Storage denied", "SecurityError") },
    })
  })
  await page.goto(route)
  await expect(page).toHaveURL(/\/workbench$/)
  await expect(page.getByRole("alert").filter({ hasText: "transfer unavailable" })).toBeVisible()
  await page.getByRole("button", { name: "Dismiss Studio transfer error" }).click()
  await expect(page.getByTestId("studio-transfer-status")).toHaveCount(0)
  expect(errors).toEqual([])
})

test("the Studio aliases keep duplicate and conflicting selectors visible to the Workbench guard", async ({ request }) => {
  for (const alias of ["/studio", "/horus-capture.html"]) {
    const params = new URLSearchParams({ studio: "0", capture: id, project: "other", from: "/report?x=4" })
    params.append("capture", id)
    const response = await request.get(alias + "?" + params, { maxRedirects: 0 })
    expect(response.status()).toBe(307)
    const target = new URL(response.headers().location, response.url())
    expect(target.origin).toBe(new URL(response.url()).origin)
    expect(target.pathname).toBe("/")
    expect(target.searchParams.getAll("studio")).toEqual(["1"])
    expect(target.searchParams.getAll("capture")).toEqual([id, id])
    expect(target.searchParams.get("project")).toBe("other")
    expect(target.searchParams.get("from")).toBe("/report?x=4")
  }
})

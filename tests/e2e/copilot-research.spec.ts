import { expect, test } from "@playwright/test"

const zenodo = {
  id: "zenodo:1", source: "zenodo", title: "Fixture paper", summary: "Replace Toffoli with feed-forward.",
  url: "https://zenodo.org/records/1", doi: "10.5281/zenodo.1", matchedPass: "canonical", provenance: "VERIFIED_ZENODO_API",
}
const github = {
  id: "github:2", source: "github", title: "fixture/repo", summary: "A fixture repository.",
  url: "https://github.com/fixture/repo", matchedPass: "canonical", provenance: "VERIFIED_GITHUB_API",
}

test("related work for the open circuit becomes a quoted prompt and sends only the topic", async ({ page }) => {
  const queries: string[] = []
  await page.route("**/api/osiris/public-research?*", (route) => {
    queries.push(new URL(route.request().url()).search)
    return route.fulfill({ json: { zenodo: [zenodo], github: [github], status: { zenodo: { state: "ok" }, github: { state: "ok" } } } })
  })
  await page.goto("/")
  const section = page.getByTestId("copilot-research")
  await expect(section.getByTestId("copilot-research-item")).toHaveCount(2)
  await expect(section.getByRole("link", { name: /Fixture paper/ })).toHaveAttribute("href", zenodo.url)
  expect(queries).toEqual(["?q=Toffoli%20syndrome%20correction&limit=4"])

  const editor = page.getByTestId("dna-code-editor").locator("textarea")
  const before = await editor.inputValue()
  await section.getByRole("button", { name: "Compare with this circuit: Fixture paper" }).click()
  await expect(page.getByText(/<<<QUOTED SOURCE/)).toBeVisible()
  await expect(page.getByText(/metadata alone cannot establish equivalence/)).toBeVisible()
  expect(await editor.inputValue()).toBe(before)
})

test("a rate limit or outage is named, and searching again recovers", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  let calls = 0
  await page.route("**/api/osiris/public-research?*", (route) => {
    calls += 1
    if (calls === 1) return route.fulfill({ status: 502, json: { error: "down" } })
    if (calls === 2) return route.fulfill({ json: { zenodo: [], github: [], status: { zenodo: { state: "no_results" }, github: { state: "rate_limited", retryAfterSeconds: 40 } } } })
    return route.fulfill({ json: { zenodo: [zenodo], github: [], status: { zenodo: { state: "ok" }, github: { state: "no_results" } } } })
  })
  await page.goto("/")
  await expect(page.getByTestId("mobile-bottom-tabbar")).toBeVisible()
  expect(calls).toBe(0)
  await page.getByTestId("mobile-bottom-tabbar").getByRole("button").last().click()
  const section = page.getByTestId("copilot-research")
  await expect(section.getByText(/search did not finish/)).toBeVisible()
  await section.getByRole("button", { name: "Search again" }).click()
  await expect(section.getByText(/GitHub is limiting requests right now.*40 seconds/)).toBeVisible()
  await expect(section.getByText(/Zenodo has no match/)).toBeVisible()
  await section.getByRole("button", { name: "Search again" }).click()
  await expect(section.getByTestId("copilot-research-item")).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

import { execFileSync } from "node:child_process"
import { test, expect, type Page } from "@playwright/test"

// Drives the real local stack, with no mocks: the HORUS service started by `horus up`, this IDE
// and a local Ollama model. Opt-in, because it needs all three:
//   HORUS_LIVE=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 \
//   HORUS_LIVE_REPO=/path/to/served/repo [HORUS_LIVE_INTERRUPTED=hsess_...] \
//   npx playwright test tests/e2e/horus-live-sessions.spec.ts
const live = process.env.HORUS_LIVE === "1"
test.skip(!live, "needs a running HORUS service and local model; set HORUS_LIVE=1")

const panel = (page: Page) => page.getByTestId("horus-live-sessions")
const lastRequest = (page: Page) => page.getByTestId("horus-last-request")
const events = (page: Page) => page.getByRole("list", { name: "Session events" })

async function openSession(page: Page, sid: string) {
  await page.goto("/horus")
  await expect(panel(page).getByRole("list", { name: "HORUS sessions" })).toBeVisible()
  await panel(page).getByRole("button", { name: new RegExp(sid) }).click()
  await expect(panel(page).getByLabel("Message for HORUS")).toBeVisible()
}

async function settled(page: Page, timeout: number): Promise<string> {
  // The request is over when the panel shows how it ended and nothing is running.
  await expect
    .poll(async () => (await lastRequest(page).getAttribute("data-state").catch(() => null)) ?? "", { timeout, intervals: [2000] })
    .toMatch(/^(finished|failed|cancelled)$/)
  return (await lastRequest(page).getAttribute("data-state")) ?? ""
}

async function journal(page: Page): Promise<string[]> {
  return (await events(page).getByRole("listitem").allInnerTexts()).map((t) => t.trim())
}

test("interrupted work resumes in the browser and survives a service restart", async ({ page }, testInfo) => {
  const sid = process.env.HORUS_LIVE_INTERRUPTED
  test.skip(!sid, "set HORUS_LIVE_INTERRUPTED to a session whose last request was interrupted")
  test.setTimeout(20 * 60_000)
  await openSession(page, sid!)
  await expect(lastRequest(page)).toHaveAttribute("data-state", "interrupted")
  await page.screenshot({ path: testInfo.outputPath("1-interrupted.png"), fullPage: true })

  await lastRequest(page).getByRole("button", { name: "Resume" }).click()
  const proceed = page.getByRole("button", { name: "Continue from the files as they are" })
  if (await proceed.waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false)) {
    // The interrupted run had already written files: the operator chooses to continue from them.
    await proceed.click()
  }
  await expect(panel(page).getByText(/Working…/)).toBeVisible({ timeout: 30_000 })
  const state = await settled(page, 18 * 60_000)
  const ended = await lastRequest(page).innerText()
  await page.screenshot({ path: testInfo.outputPath("2-resumed-and-ended.png"), fullPage: true })
  const before = await journal(page)
  testInfo.annotations.push({ type: "outcome", description: `${state}: ${ended}` })

  // Restart the service under the open page. Nothing is lost and nothing runs twice.
  execFileSync("horus", ["service", "restart"], { stdio: "inherit" })
  await page.getByRole("button", { name: "Reload" }).click()
  await openSession(page, sid!)
  await expect(lastRequest(page)).toHaveAttribute("data-state", state)
  await expect.poll(async () => (await journal(page)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(before.length)
  const after = await journal(page)
  expect(after.slice(0, before.length)).toEqual(before)
  const seqs = after.map((line) => Number(line.split(".")[0]))
  expect(new Set(seqs).size).toBe(seqs.length)
  expect(after.filter((line) => line.includes("message.submitted")).length).toBe(
    before.filter((line) => line.includes("message.submitted")).length,
  )
  await page.screenshot({ path: testInfo.outputPath("3-after-restart.png"), fullPage: true })
})

test("a session created in the browser can be interrupted and resumed", async ({ page }, testInfo) => {
  const repo = process.env.HORUS_LIVE_REPO
  test.skip(!repo, "set HORUS_LIVE_REPO to a repository the service serves")
  test.setTimeout(10 * 60_000)
  await page.goto("/horus")
  // Wait until the panel has the service's repositories: isVisible() alone does not wait, and
  // creating the session too early silently picks the first repository.
  const newSession = panel(page).getByRole("button", { name: "New session" })
  await expect(newSession).toBeVisible({ timeout: 30_000 })
  const picker = panel(page).getByLabel("Repository for a new session")
  if (await picker.count()) await picker.selectOption(repo!)
  else await expect(panel(page).getByText(`Repository: ${repo}`)).toBeVisible()
  const listed = async () =>
    ((await (await page.request.get("/api/horus/sessions")).json()).sessions ?? []) as { session_id: string; workspace_path?: string }[]
  const before = new Set((await listed()).map((s) => s.session_id))
  await newSession.click()
  const box = panel(page).getByLabel("Message for HORUS")
  await expect(box).toBeVisible()
  const created = (await listed()).filter((s) => !before.has(s.session_id))
  expect(created.map((s) => s.workspace_path)).toEqual([repo])

  await box.fill("Reply with one short sentence about what this repository contains. Do not change any files.")
  await panel(page).getByRole("button", { name: "Send" }).click()
  // exact: session rows labelled "CANCELLED" also match a plain "Cancel".
  await panel(page).getByRole("button", { name: "Cancel", exact: true }).click({ timeout: 30_000 })
  await expect(events(page)).toContainText("execution.cancelled", { timeout: 60_000 })
  await expect(lastRequest(page)).toHaveAttribute("data-state", "cancelled", { timeout: 30_000 })
  await page.screenshot({ path: testInfo.outputPath("4-cancelled.png"), fullPage: true })

  const submitted = async () => (await events(page).innerText()).split("\n").filter((l) => l.includes("message.submitted")).length
  const submittedBefore = await submitted()
  await lastRequest(page).getByRole("button", { name: "Resume" }).click()
  // Until the resumed request appears, the panel still shows the cancelled one.
  await expect.poll(submitted, { timeout: 60_000 }).toBeGreaterThan(submittedBefore)
  // The panel stops showing the cancelled request: "Working…" while the resumed one runs (the
  // last-request block is hidden then), or that block again with how the resumed one ended.
  await expect
    .poll(
      async () =>
        (await panel(page).getByText(/Working…/).isVisible()) ||
        ((await lastRequest(page).getAttribute("data-state").catch(() => null)) ?? "cancelled") !== "cancelled",
      { timeout: 60_000 },
    )
    .toBe(true)
  const state = await settled(page, 8 * 60_000)
  expect(state).toBe("finished")
  await expect(events(page)).toContainText("stream.completed")
  await page.screenshot({ path: testInfo.outputPath("5-resumed-finished.png"), fullPage: true })
})

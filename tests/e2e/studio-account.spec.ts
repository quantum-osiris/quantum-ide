import { expect, test, type Page, type Route } from "@playwright/test"

const owner = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
const otherOwner = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"
const alpha = "00000000-0000-4000-8000-000000000001"
const beta = "00000000-0000-4000-8000-000000000002"
const drafts = [alpha, beta].map((id, index) => ({
  id, title: index ? "Beta" : "Alpha", schema: "horus.studio/1",
  origin: "test fixture", source: "original passage", active: "draft.md",
  files: { "draft.md": index ? "second" : "first" },
  messages: [{ role: "user", text: "Preserve this question" }],
}))

function history(revision = 1) {
  return {
    owner, nextOffset: null,
    projects: drafts.map(({ id, title }) => ({ id, title, revision, updatedAt: "2026-12-25T00:00:00Z" })),
  }
}

// Keep credentials and all writes inside the test. Only the static Studio page is served by Next.
async function start(page: Page, intercept: (route: Route, id: string | null) => Promise<void> | undefined) {
  await page.route("**/api/horus/captures*", route => {
    const request = route.request()
    const id = new URL(request.url()).searchParams.get("id")
    const custom = intercept(route, id)
    if (custom) return custom
    expect(request.method()).toBe("GET")
    return route.fulfill({ json: id ? { owner, project: drafts.find(p => p.id === id), revision: 1 } : history() })
  })
  await page.goto("/horus-capture.html")
  await expect(page.locator("#recent button")).toHaveCount(2)
}

test("slow project opens cannot replace a newer selection or an edited draft", async ({ page }) => {
  let gate = Promise.withResolvers<Route>()
  await start(page, (route, id) => {
    if (id === alpha) {
      gate.resolve(route)
      return Promise.resolve()
    }
  })
  const recent = page.locator("#recent button")
  const editor = page.getByLabel("File editor")
  await recent.first().click()
  const slow = await gate.promise
  await recent.last().click()
  await expect(editor).toHaveValue("second")
  const received = page.waitForResponse(r => r.url().endsWith("?id=" + alpha))
  await slow.fulfill({ json: { owner, project: drafts[0], revision: 1 } })
  await (await received).finished()
  await expect(page.locator("#title")).toHaveText("Beta")
  gate = Promise.withResolvers<Route>()
  await recent.first().click()
  const next = await gate.promise
  await editor.fill("edited during request")
  await next.fulfill({ json: { owner, project: drafts[0], revision: 1 } })
  await expect(page.locator("#toast")).toContainText("Your edits were kept")
  await expect(editor).toHaveValue("edited during request")
  await expect(page.locator("#title")).toHaveText("Beta")
})

test("a signed-in account switch invalidates history even before the first save", async ({ page }) => {
  let changed = false
  const writes: string[] = []
  await start(page, (route, id) => {
    if (route.request().method() !== "GET") writes.push(route.request().method())
    if (changed) return route.fulfill({ json: id
      ? { owner: otherOwner, project: drafts[0], revision: 1 }
      : { ...history(), owner: otherOwner } })
  })
  changed = true
  const initial = await page.getByLabel("File editor").inputValue()
  await page.locator("#recent button").first().click()
  await expect(page.locator("#toast")).toContainText("Account changed")
  await expect(page.locator("#recent button")).toHaveCount(0)
  await expect(page.getByLabel("File editor")).toHaveValue(initial)
  const request = page.waitForResponse(r => r.url().endsWith("/api/horus/captures"))
  await page.locator("#save").click()
  await (await request).finished()
  await expect(page.locator("#modal")).not.toBeVisible()
  await expect(page.locator("#recent button")).toHaveCount(0)
  expect(writes).toEqual([])
})

test("a stale revision requires an explicit copy and never adopts the latest revision", async ({ page }) => {
  const writes: { owner: string; revision: number; project: typeof drafts[number] }[] = []
  await start(page, (route, id) => {
    if (route.request().method() === "POST") {
      writes.push(route.request().postDataJSON())
      return writes.length === 1
        ? route.fulfill({ status: 409, json: { error: "Project changed or removed." } })
        : route.fulfill({ json: { owner, revision: 1 } })
    }
    if (!id && writes.length) return route.fulfill({ json: history(2) })
  })
  await page.locator("#recent button").first().click()
  const editor = page.getByLabel("File editor")
  await expect(editor).toHaveValue("first")
  await editor.fill("local changes")
  await page.locator("#save").click()
  await expect(page.locator("#store")).toHaveText("Save a copy")
  await editor.fill("keep this revision")
  await page.locator("#save").click()
  await expect(page.locator("#heading")).toHaveText("Save a separate copy?")
  expect(writes).toHaveLength(1)
  await page.locator("#ok").click()
  await expect(page.locator("#store")).toHaveText("Saved")
  await expect(page.locator("#scope")).toContainText("revision 1")
  expect(writes.map(w => w.revision)).toEqual([1, 0])
  expect(writes[0].project.id).toBe(alpha)
  expect(writes[1].owner).toBe(owner)
  expect(writes[1].project.id).not.toBe(alpha)
  expect(writes[1].project.files["draft.md"]).toBe("keep this revision")
  expect(writes[1].project.messages).toEqual(drafts[0].messages)
})

test("edits during saves are serialized with the exact acknowledged revision", async ({ page }) => {
  const pending = Promise.withResolvers<Route>()
  const writes: { revision: number; project: typeof drafts[number] }[] = []
  await start(page, route => {
    if (route.request().method() === "POST") {
      writes.push(route.request().postDataJSON())
      if (writes.length === 1) {
        pending.resolve(route)
        return Promise.resolve()
      }
      return route.fulfill({ json: { owner, revision: 3 } })
    }
  })
  await page.locator("#recent button").first().click()
  const editor = page.getByLabel("File editor")
  await expect(editor).toHaveValue("first")
  await editor.fill("v2")
  await page.locator("#save").click()
  const first = await pending.promise
  await editor.fill("v3")
  await first.fulfill({ json: { owner, revision: 2 } })
  await expect(page.locator("#scope")).toContainText("revision 3")
  expect(writes.map(w => [w.project.id, w.revision, w.project.files["draft.md"]])).toEqual([
    [alpha, 1, "v2"], [alpha, 2, "v3"],
  ])
})

test("edits made while deleting remain in a new unsynced draft", async ({ page }) => {
  const pending = Promise.withResolvers<Route>()
  await start(page, route => {
    if (route.request().method() === "DELETE") {
      pending.resolve(route)
      return Promise.resolve()
    }
  })
  await page.locator("#recent button").first().click()
  const editor = page.getByLabel("File editor")
  await expect(editor).toHaveValue("first")
  await page.locator("#projects").click()
  await page.locator("#remove").click()
  await page.locator("#ok").click()
  const deletion = await pending.promise
  expect(deletion.request().postDataJSON()).toEqual({ owner, id: alpha, revision: 1 })
  await editor.fill("new draft")
  await deletion.fulfill({ json: { owner, id: alpha } })
  await expect(page.locator("#toast")).toContainText("unsaved draft")
  await expect(page.locator("#storage")).toHaveText("Session draft")
  await expect(editor).toHaveValue("new draft")
  await expect(page.locator("#recent button")).toHaveCount(1)
})

test("unsaved drafts need explicit consent and retry the same ID after a transient failure", async ({ page }) => {
  const writes: { owner: string; revision: number; project: typeof drafts[number] }[] = []
  await start(page, route => {
    if (route.request().method() === "POST") {
      writes.push(route.request().postDataJSON())
      return writes.length === 1
        ? route.fulfill({ status: 503, json: { error: "Temporary outage" } })
        : route.fulfill({ json: { owner, revision: 1 } })
    }
  })
  await page.getByLabel("File editor").fill("local draft")
  await page.locator("#save").click()
  await expect(page.locator("#heading")).toHaveText("Save to your Lab account?")
  await page.locator("#cancel").click()
  expect(writes).toHaveLength(0)
  await page.locator("#save").click()
  await page.locator("#ok").click()
  await expect(page.locator("#store")).toHaveText("Retry")
  await page.locator("#save").click()
  await page.locator("#ok").click()
  await expect(page.locator("#store")).toHaveText("Saved")
  expect(writes).toHaveLength(2)
  expect(writes[0].owner).toBe(owner)
  expect(writes[0].revision).toBe(0)
  expect(writes[1]).toEqual(writes[0])
})

test("a history page from a different owner clears the list without exposing its titles", async ({ page }) => {
  let loading = false
  await start(page, route => {
    if (!loading) return
    const offset = new URL(route.request().url()).searchParams.get("offset")
    return route.fulfill({ json: offset
      ? { owner: otherOwner, nextOffset: null, projects: [{ ...history().projects[1], title: "Other account" }] }
      : { ...history(), nextOffset: 2 } })
  })
  loading = true
  await page.locator("#projects").click()
  await expect(page.locator("#toast")).toContainText("Account changed")
  await expect(page.locator("#recent button")).toHaveCount(0)
  await expect(page.locator("#modal")).not.toBeVisible()
  await expect(page.getByText("Other account", { exact: true })).toHaveCount(0)
})

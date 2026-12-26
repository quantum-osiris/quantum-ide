import { expect, test, type Page, type Route } from "@playwright/test"
import { revisionLinks } from "../../lib/horus/revision-links"
import { jcsSha256Hex } from "../../lib/osiris/jcs"

test.use({ viewport: { width: 1440, height: 940 } })

const scope = {
  owner: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  orgId: "cccccccc-cccc-4ccc-accc-cccccccccccc",
  workspaceId: "dddddddd-dddd-4ddd-addd-dddddddddddd",
}
const identity = { ...scope, role: "member" }
const otherOwner = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"
const project = {
  id: "00000000-0000-4000-8000-000000000001", title: "Alpha", schema: "horus.studio/1",
  origin: "test fixture", source: "original passage", active: "draft.md",
  files: { "draft.md": "first" },
  messages: [{ role: "user", text: "Preserve this question" }],
}
const updatedAt = "2026-12-25T00:00:00.000Z"
const genesis = "0".repeat(64)
function row(p = project, revision = 1, previousEntrySha256 = genesis) {
  const data = {
    id: p.id, title: p.title, revision, previousEntrySha256, updatedAt, projectSha256: jcsSha256Hex(p),
    traceSequence: null, previousTraceEntrySha256: null, traceSha256: null,
  }
  return { ...data, ...revisionLinks(scope, data) }
}
const rail = (page: Page) => page.getByRole("region", { name: "Studio project explorer" })
const editor = (page: Page) => page.getByTestId("studio-text-editor")
const dialog = (page: Page) => page.getByRole("dialog", { name: "Project history" })
const openHistory = (page: Page) => rail(page).getByRole("button", { name: "Project history" }).click()
const openAlpha = (page: Page) => dialog(page).getByRole("button", { name: /^Alpha/ }).click()
const openSave = (page: Page) => rail(page).getByRole("button", { name: "Save", exact: true }).click()
const save = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "Save revision" }).click()
const state = (page: Page) => rail(page).getByTestId("studio-project-state")

// All identity and project traffic stays in the test. No accounts, credentials or remote writes.
async function start(page: Page, intercept: (route: Route, query: URLSearchParams) => Promise<void> | undefined) {
  await page.route("**/api/horus/identity*", route => route.fulfill({ json: identity }))
  await page.route("**/api/horus/workspaces*", route => {
    const query = new URL(route.request().url()).searchParams
    const custom = intercept(route, query)
    if (custom) return custom
    expect(route.request().method()).toBe("GET")
    const body = query.has("history") ? { revisions: [row()] } :
      query.has("id") ? { ...row(), project, trace: null } : { projects: [row()] }
    return route.fulfill({ json: { ...identity, ...body, nextOffset: null } })
  })
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await openHistory(page)
}

test("a closed history dialog ignores a late response even after the editor changes", async ({ page }) => {
  const gate = Promise.withResolvers<Route>()
  await start(page, (route, query) => {
    if (query.has("id")) {
      gate.resolve(route)
      return Promise.resolve()
    }
  })
  await openAlpha(page)
  const request = await gate.promise
  await dialog(page).getByRole("button", { name: "Close project dialog" }).click()
  const code = page.getByTestId("dna-code-editor").locator("textarea")
  await code.fill("// still editing")
  const received = page.waitForResponse(r => r.url() === request.request().url())
  await request.fulfill({ json: { ...identity, ...row(), project, trace: null } })
  await (await received).finished()
  await expect(code).toHaveValue("// still editing")
  await expect(editor(page)).toHaveCount(0)
})

test("a changed owner on the next page cannot expose other project titles", async ({ page }) => {
  await start(page, (route, query) => {
    const next = query.has("offset")
    return route.fulfill({ json: {
      ...identity, owner: next ? otherOwner : identity.owner,
      projects: next ? [row({ ...project, title: "Private Beta" })] : [row()],
      nextOffset: next ? null : 1,
    } })
  })
  await dialog(page).getByRole("button", { name: "Load more" }).click()
  await expect(dialog(page).getByRole("alert")).toContainText("workspace changed")
  await expect(dialog(page)).not.toContainText("Private Beta")
  await expect(dialog(page)).not.toContainText("Alpha")
})

test("the editor refuses a modified document even if the API repeats the original digest", async ({ page }) => {
  await start(page, (route, query) => {
    if (query.has("id")) return route.fulfill({ json: {
      ...identity, ...row(), project: { ...project, files: { "draft.md": "tampered" } }, trace: null,
    } })
  })
  await openAlpha(page)
  await expect(dialog(page).getByRole("alert")).toContainText("digest mismatch")
  await expect(editor(page)).toHaveCount(0)
})

test("save requires confirmation, retries a transient error with the same key, and advances only acknowledged revisions", async ({ page }) => {
  const keys: string[] = []
  let previous = row()
  await start(page, route => {
    const request = route.request()
    if (request.method() !== "POST") return
    keys.push(request.headers()["idempotency-key"])
    const body = request.postDataJSON()
    expect(body).toMatchObject({ ...scope, expectedRevision: previous.revision, project: { id: project.id } })
    expect(body.trace).toBeUndefined()
    if (keys.length === 1) return route.fulfill({ status: 503, json: { error: "OFFLINE" } })
    previous = row(body.project, previous.revision + 1, previous.entrySha256)
    return route.fulfill({ json: { ...identity, ...previous } })
  })
  await openAlpha(page)
  await expect(editor(page)).toHaveValue("first")
  await expect(state(page)).toContainText("Saved · r1")
  await editor(page).fill("second")
  await openSave(page)
  expect(keys).toHaveLength(0)
  await save(page)
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("storage unavailable")
  await save(page)
  await expect(state(page)).toContainText("Saved · r2")
  expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/)
  expect(keys[1]).toBe(keys[0])
  await editor(page).fill("third")
  await openSave(page)
  await save(page)
  await expect(state(page)).toContainText("Saved · r3")
  expect(keys[2]).not.toBe(keys[1])
  await expect(editor(page)).toHaveValue("third")
})

test("a stale revision requires an explicit copy, never overwriting a newer revision", async ({ page }) => {
  const ids: string[] = []
  await start(page, route => {
    const request = route.request()
    if (request.method() !== "POST") return
    const body = request.postDataJSON()
    ids.push(body.project.id)
    expect(body.project.files["draft.md"]).toBe("keep these edits")
    if (ids.length === 1) {
      expect(body.expectedRevision).toBe(1)
      return route.fulfill({ status: 409, json: { error: "CONFLICT" } })
    }
    expect(body.expectedRevision).toBe(0)
    return route.fulfill({ json: { ...identity, ...row(body.project) } })
  })
  await openAlpha(page)
  await editor(page).fill("keep these edits")
  await openSave(page)
  await save(page)
  const modal = page.getByRole("dialog")
  await expect(modal.getByRole("alert")).toContainText("newer revision")
  await expect(modal.getByRole("button", { name: "Save revision" })).toBeDisabled()
  await modal.getByRole("button", { name: "Save a copy" }).click()
  await expect(state(page)).toContainText("Saved · r1")
  expect(ids).toHaveLength(2)
  expect(ids[0]).toBe(project.id)
  expect(ids[1]).not.toBe(ids[0])
  await expect(editor(page)).toHaveValue("keep these edits")
})

for (const source of ["Versions", "Previous account", "This browser"]) {
  test(source + " opens a detached copy with no implicit save", async ({ page }) => {
    const legacy = { project, stamp: otherOwner, updatedAt }
    const key = "horus.studio.v1." + project.id
    if (source === "This browser") {
      await page.addInitScript(({ key, legacy }) => localStorage.setItem(key, JSON.stringify(legacy)), { key, legacy })
    }
    let captureOwner = otherOwner
    await page.route("**/api/horus/captures*", route => {
      expect(route.request().method()).toEqual("GET")
      const single = new URL(route.request().url()).searchParams.has("id")
      const body = single ? { project, revision: 1 } : { projects: [row()], nextOffset: null }
      return route.fulfill({ json: { owner: captureOwner, ...body } })
    })
    const ids: string[] = []
    await start(page, (route, query) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON()
        ids.push(body.project.id)
        expect(body.expectedRevision).toBe(0)
        return route.fulfill({ json: { ...identity, ...row(body.project) } })
      }
      if (source === "Versions" && query.has("id") && !query.has("history")) expect(query.get("revision")).toEqual("1")
    })
    const native = await dialog(page).getByRole("button", { name: "Captures", exact: true }).isVisible()
    if (native) captureOwner = scope.owner
    const name = source === "Versions" ? "Revisions of Alpha" : source === "Previous account" && native ? "Captures" : source
    await dialog(page).getByRole("button", { name }).click()
    await openAlpha(page)
    await expect(editor(page)).toHaveValue("first")
    await expect(state(page)).toHaveText("Unsaved")
    expect(ids).toHaveLength(0)
    await openSave(page)
    await save(page)
    await expect(state(page)).toContainText("Saved · r1")
    expect(ids).toHaveLength(1)
    expect(ids[0]).not.toBe(project.id)
    if (source === "This browser") expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(JSON.stringify(legacy))
  })
}

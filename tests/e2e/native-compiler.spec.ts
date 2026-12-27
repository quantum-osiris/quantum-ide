import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, test, type Locator, type Page } from "@playwright/test"
import type { NativeRequest } from "../../lib/horus/native-contract.ts"
import { compileNative } from "../../lib/horus/native-server.ts"
import { StorageError } from "../../lib/neon/database.ts"
import { jcsCanonicalize } from "../../lib/osiris/jcs.ts"

const bell = readFileSync("tools/horus-compiler/bell.dna", "utf8")
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const editor = (page: Page) => page.getByTestId("dna-code-editor").locator("textarea")

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 920 } })

// Replace only the session boundary. Successful responses come from the same
// compiler process as the route. No provider, model or guest VM can be reached.
async function workbench(page: Page, baseURL: string | undefined, scenario: "run" | "deny" | "tamper" = "run") {
  const base = new URL(baseURL!)
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(base.hostname)
  const calls: NativeRequest[] = []
  const forbidden: string[] = []
  await page.routeWebSocket("**/*", socket => socket.close())
  await page.route("**/*", async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== base.origin) return route.abort()
    if (url.pathname === "/api/horus/compiler") {
      expect(req.method()).toBe("POST")
      expect(url.search).toBe("")
      const body = req.postDataJSON()
      expect(Object.keys(body).sort()).toEqual(["mode", "seed", "shots", "source"])
      calls.push(body)
      if (scenario === "deny") return route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } })
      try {
        const result = await compileNative(body, AbortSignal.timeout(15_000))
        if (scenario === "tamper") result.files["circuit.ll"] += "\n; changed in transit"
        return route.fulfill({ json: result })
      } catch (error) {
        if (!(error instanceof StorageError)) throw error
        return route.fulfill({ status: error.status, json: { error: error.message } })
      }
    }
    if (url.pathname.startsWith("/api/")) {
      if (req.method() !== "GET" && url.pathname !== "/api/horus/terminal") forbidden.push(url.pathname)
      return route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } })
    }
    return req.method() === "GET" ? route.continue() : route.abort()
  })
  await page.goto("/")
  await expect(page.getByRole("status").filter({ hasText: "Last simulation" }).first()).toBeVisible()
  await page.getByRole("combobox", { name: "Shots:", exact: true }).selectOption("256")
  await page.getByTestId("sim-seed-input").fill("17")
  return { calls, forbidden, review: page.getByTestId("native-review"), result: page.getByTestId("native-result") }
}

async function submit(input: Locator, text: string) {
  await input.fill(text)
  await input.press("Enter")
}

async function artifact(page: Page, name: string) {
  const pending = page.waitForEvent("download")
  await page.getByTestId("native-artifact-" + name).click()
  const file = await pending
  expect(file.suggestedFilename()).toBe(name)
  return readFile(await file.path())
}

test("cancel, credential filtering and sign-in denial never send the circuit to a fallback", async ({ page, baseURL }) => {
  const { calls, forbidden, review, result } = await workbench(page, baseURL, "deny")
  const input = page.locator("#osiris-copilot-prompt")
  await editor(page).fill(bell + "// api_key=synthetic")
  await submit(input, "/assist verify")
  await expect(page.getByTestId("native-error")).toContainText(/credential/i)
  await expect(page.getByTestId("native-confirm")).toBeDisabled()
  await review.getByRole("button", { name: "Cancel" }).click()
  await editor(page).fill(bell)
  await submit(input, "/assist verify")
  await expect(review).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(review).toBeHidden()
  expect(calls).toEqual([])
  await submit(input, "/assist verify")
  await page.getByTestId("native-confirm").click()
  await expect(page.getByTestId("native-error")).toContainText(/sign in/i)
  await expect(result).toHaveCount(0)
  await page.getByTestId("native-close").click()
  await expect(editor(page)).toHaveValue(bell)
  expect(calls).toEqual([{ source: bell, mode: "verify", shots: 256, seed: 17 }])
  expect(forbidden).toEqual([])
})

test.describe("Rust, LLVM and Stim integration", () => {
  test.skip(!existsSync(join(process.cwd(), "build/horus-native")), "Install build/horus-native to run the real compiler checks")

  test("unsaved DNA-Lang yields Bell counts and downloadable bitcode bound to a canonical receipt", async ({ page, baseURL }) => {
    const { calls, forbidden, review, result } = await workbench(page, baseURL)
    const source = bell + "// unsaved change\n"
    await editor(page).fill(source)
    await page.getByTestId("native-open").click()
    await expect(review.getByRole("button", { name: "Verify", exact: true })).toHaveAttribute("aria-pressed", "true")
    expect(calls).toEqual([])
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("[SIM]")
    await expect(result).toContainText(sha(source))
    expect(calls).toEqual([{ source, mode: "verify", shots: 256, seed: 17 }])
    const counts = page.getByTestId("native-counts")
    expect((await counts.locator("code").allTextContents()).sort()).toEqual(["00", "11"])
    expect((await counts.locator("b").allTextContents()).map(Number).reduce((a, b) => a + b, 0)).toBe(256)
    const bc = await artifact(page, "circuit.bc")
    expect(bc.subarray(0, 4).toString("hex")).toBe("4243c0de")
    const receipt = JSON.parse((await artifact(page, "receipt.json")).toString())
    expect(sha(jcsCanonicalize(receipt.record))).toBe(receipt.sha256)
    expect(receipt.record).toMatchObject({
      schema: "qal.native.v1", mode: "verify", sourceSha256: sha(source), hardware: false,
      tier: "[SIM]", shots: 256, seed: 17, slots: [1, 0], artifacts: { "circuit.bc": sha(bc) },
      support: { randomBits: 1, checkedOutcomes: 2 },
    })
    await expect(result).toContainText(receipt.sha256)
    await page.getByTestId("native-close").click()
    await expect(editor(page)).toHaveValue(source)
    expect(forbidden).toEqual([])
  })

  test("Workbench /assist compiles OpenQASM without sampling and refuses reset in static QIR", async ({ page, baseURL }) => {
    const { calls, forbidden, review, result } = await workbench(page, baseURL)
    const input = page.locator("#osiris-copilot-prompt")
    const source = "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nt q[0];\nmeasure q -> c;"
    await editor(page).fill(source)
    await submit(input, "/assist compile")
    await expect(review.getByRole("button", { name: "Compile", exact: true })).toHaveAttribute("aria-pressed", "true")
    expect(calls).toEqual([])
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("[DRY-RUN]")
    await expect(page.getByTestId("native-counts")).toHaveCount(0)
    await expect(page.getByTestId("native-artifact-circuit.stim")).toHaveCount(0)
    expect((await artifact(page, "circuit.ll")).toString()).toContain("__quantum__qis__t__body")
    await page.getByTestId("native-close").click()
    await expect(page.getByTestId("copilot-local-turn").last()).toContainText(/Receipt [a-f0-9]{12}/)
    const reset = source.replace("t q[0]", "reset q[0]")
    await editor(page).fill(reset)
    await submit(input, "/assist compile, simulate and verify")
    await expect(review.getByRole("button", { name: "Verify", exact: true })).toHaveAttribute("aria-pressed", "true")
    await page.getByTestId("native-confirm").click()
    await expect(page.getByTestId("native-error")).toContainText(/reset|adaptive|static QIR/i)
    await expect(result).toHaveCount(0)
    expect(calls.map(c => [c.mode, c.source])).toEqual([["compile", source], ["verify", reset]])
    expect(forbidden).toEqual([])
  })

  test("Terminal /assist uses the exact wide Workbench circuit even when the PTY is unavailable", async ({ page, baseURL }) => {
    const { calls, forbidden, review, result } = await workbench(page, baseURL)
    // Keep the measurements beyond the 6,000-character model excerpt limit.
    const source = `OPENQASM 3.0;
qubit[64] q;
bit[64] c;
h q[0];
for int i in [1:63] { cx q[i-1], q[i]; }
// ${"buffer ".repeat(900)}
measure q -> c;`
    await editor(page).fill(source)
    await page.getByTestId("open-terminal-lab").click()
    const lab = page.getByTestId("terminal-lab")
    await expect(lab.getByRole("button", { name: "New session" })).toBeVisible()
    await lab.getByRole("tab", { name: "HORUS Copilot" }).click()
    await submit(lab.getByLabel("Ask HORUS Copilot"), "/assist simulate")
    await expect(review.getByRole("button", { name: "Simulate", exact: true })).toHaveAttribute("aria-pressed", "true")
    expect(calls).toEqual([])
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("[SIM]")
    expect((await page.getByTestId("native-counts").locator("code").allTextContents()).sort())
      .toEqual(["0".repeat(64), "1".repeat(64)])
    await page.getByTestId("native-close").click()
    await expect(lab.getByTestId("terminal-task-history")).toContainText(/Receipt [a-f0-9]{12}/)
    expect(calls).toEqual([{ source, mode: "simulate", shots: 256, seed: 17 }])
    expect(forbidden).toEqual([])
  })

  test("modified LLVM text suppresses both download and success state", async ({ page, baseURL }) => {
    const { calls, forbidden, result } = await workbench(page, baseURL, "tamper")
    await editor(page).fill(bell)
    await page.getByTestId("native-open").click()
    await page.getByTestId("native-confirm").click()
    await expect(page.getByTestId("native-error")).toContainText("failed verification")
    await expect(result).toHaveCount(0)
    await expect(page.getByTestId("native-artifact-receipt.json")).toHaveCount(0)
    expect(calls).toHaveLength(1)
    expect(forbidden).toEqual([])
  })
})

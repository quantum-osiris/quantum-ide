import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, test, type Locator, type Page } from "@playwright/test"
import type { NativeRequest } from "../../lib/horus/native-contract.ts"
import { compileNative } from "../../lib/horus/native-server.ts"
import { StorageError } from "../../lib/neon/database.ts"
import { jcsCanonicalize } from "../../lib/osiris/jcs.ts"
import { ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE as rounds } from "../../lib/quantum/laflamme-513.ts"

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
      const expected = ["mode", "seed", "shots", "source"]
      if (body.noiseKey) expected.push("noiseKey")
      if (body.mode === "sweep") expected.push("logical")
      expect(Object.keys(body).sort()).toEqual(expected.sort())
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

  test("Workbench /assist compiles static QIR and switches to statevector on dynamic recovery", async ({ page, baseURL }) => {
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
    const reset = `OPENQASM 3.0;
qubit[2] q;
bit[3] c;
h q[0];
cx q[0], q[1];
c[2] = measure q[0];
reset q[0];
if (c[2] == 1) x q[1];
c[1] = measure q[0];
c[0] = measure q[1];`
    await editor(page).fill(reset)
    await submit(input, "/assist compile, simulate and verify")
    await expect(review.getByRole("button", { name: "Verify", exact: true })).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByTestId("native-route")).toContainText("Statevector")
    expect(calls).toHaveLength(1)
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("Statevector measurements")
    await expect(page.getByTestId("native-dynamic-steps")).toContainText("Reset q[0]")
    await expect(page.getByTestId("native-dynamic-steps")).toContainText("Feed-forward")
    await expect(page.getByTestId("native-replay")).toContainText("Replay with seed 17 matched")
    await expect(page.getByTestId("native-artifact-circuit.bc")).toHaveCount(0)
    await expect(page.getByTestId("native-artifact-circuit.stim")).toHaveCount(0)
    expect((await page.getByTestId("native-counts").locator("code").allTextContents()).sort()).toEqual(["000", "100"])
    const receipt = JSON.parse((await artifact(page,"receipt.json")).toString())
    const stats = await artifact(page, "statevector.json")
    expect(receipt.record).toMatchObject({ schema:"qal.native.v2", tier:"[SIM]", engine:"statevector", dynamic:true,
      hardware:false, llvm:null, stim:null, artifacts:{"statevector.json":sha(stats)} })
    expect(sha(jcsCanonicalize(receipt.record))).toBe(receipt.sha256)
    await page.getByTestId("native-close").click()
    await expect(editor(page)).toHaveValue(reset)
    await expect(page.getByTestId("copilot-local-turn").last()).toContainText("Statevector")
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

  test("Terminal /assist samples phase interference through statevector and keeps QIR", async ({page, baseURL}) => {
    const { calls, forbidden, result } = await workbench(page, baseURL)
    const source = "OPENQASM 3.0;\nqubit[1] q;\nbit[1] c;\nh q[0];\nt q[0];\nh q[0];\nmeasure q -> c;"
    await editor(page).fill(source)
    await page.getByTestId("open-terminal-lab").click()
    const lab = page.getByTestId("terminal-lab")
    await lab.getByRole("tab", { name: "HORUS Copilot" }).click()
    await submit(lab.getByLabel("Ask HORUS Copilot"), "/assist simulate")
    await expect(page.getByTestId("native-route")).toContainText("Statevector")
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("Statevector measurements")
    await expect(page.getByTestId("native-artifact-circuit.bc")).toBeVisible()
    await expect(page.getByTestId("native-replay")).toHaveCount(0)
    await expect(page.getByTestId("native-artifact-circuit.stim")).toHaveCount(0)
    const counts = JSON.parse((await artifact(page,"counts.json")).toString())
    expect(counts["0"] + counts["1"]).toBe(256)
    expect(counts["0"]).toBeGreaterThan(counts["1"])
    await page.getByTestId("native-close").click()
    await expect(lab.getByTestId("terminal-task-history")).toContainText("Statevector")
    expect(calls).toEqual([{ source, mode: "simulate", shots: 256, seed: 17 }])
    expect(forbidden).toEqual([])
  })

  test("oversize statevectors cannot start, but the circuit can still compile", async ({page, baseURL}) => {
    const { calls, result } = await workbench(page, baseURL)
    await editor(page).fill("OPENQASM 3.0;\nqubit[13] q;\nbit[1] c;\nt q[0];\nc[0] = measure q[0];")
    await page.getByTestId("native-open").click()
    await expect(page.getByTestId("native-confirm")).toBeDisabled()
    await expect(page.getByTestId("native-error")).toContainText("12")
    expect(calls).toEqual([])
    await page.getByTestId("native-review").getByRole("button",{name:"Compile",exact:true}).click()
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("[DRY-RUN]")
    expect(calls).toHaveLength(1)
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

  test("noisy dynamic verification snapshots the Workbench preset and permits a one-run override", async ({ page, baseURL }) => {
    const { calls, forbidden, result } = await workbench(page, baseURL)
    await editor(page).fill(rounds)
    const noise = page.getByRole("combobox", { name: "Noise:", exact: true })
    await noise.selectOption("heron")
    const input = page.locator("#osiris-copilot-prompt")
    await submit(input, "/assist verify")
    await expect(page.getByTestId("native-noise")).toHaveValue("heron")
    await expect(page.getByTestId("native-route")).toContainText("Statevector · Heron r2")
    await page.getByTestId("native-noise").selectOption("qccd")
    await expect(page.getByTestId("native-route")).toContainText("QCCD preset")
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("QCCD preset")
    await expect(result).toContainText("Replay with seed 17 matched")
    await expect(result).toContainText("Dynamic operations · 13")
    const receipt = JSON.parse((await artifact(page, "receipt.json")).toString())
    expect(receipt.record).toMatchObject({ hardware: false, tier: "[SIM]", engine: "statevector", noise: { preset: "qccd" } })
    await page.getByTestId("native-close").click()
    await expect(noise).toHaveValue("heron")
    await expect(editor(page)).toHaveValue(rounds)
    expect(calls).toEqual([{ mode: "verify", seed: 17, shots: 256, source: rounds, noiseKey: "qccd" }])
    expect(forbidden).toEqual([])
  })

  test("a sweep requires an explicit noisy model, decoded readout and expected value before submission", async ({ page, baseURL }) => {
    const { calls, forbidden, result } = await workbench(page, baseURL)
    await editor(page).fill(rounds)
    await submit(page.locator("#osiris-copilot-prompt"), "/assist sweep")
    const run = page.getByTestId("native-confirm")
    await expect(run).toBeDisabled()
    await page.getByTestId("native-sweep-noise").selectOption("heron")
    await page.getByTestId("native-logical-slot").selectOption({ label: "out[0] · slot 5" })
    await expect(run).toBeDisabled()
    await page.getByTestId("native-expected-bit").selectOption("0")
    await expect(page.getByTestId("native-route")).toContainText("7 × 256 shots")
    expect(calls).toHaveLength(0)
    await run.click()
    await expect(result).toContainText("[SIM]")
    const report = page.getByTestId("native-sweep-results")
    await expect(report).toContainText("Logical error rate · Heron r2")
    await expect(report.locator("tbody tr")).toHaveCount(7)
    await expect(page.getByTestId("native-sweep-chart")).toBeVisible()
    const lastPoint = report.locator("tbody tr").last().locator("td").first()
    const { points } = JSON.parse((await artifact(page, "sweep.json")).toString())
    await expect(lastPoint).toHaveText(String(points[6].failures))
    await report.getByRole("button", { name: "Before final readout" }).click()
    await expect(lastPoint).toHaveText(String(points[6].preReadoutFailures))
    await expect(report).toContainText("Earlier readout errors still affect feed-forward")
    await expect(result).not.toContainText("Compiled without sampling")
    const csv = await artifact(page, "sweep.csv")
    expect(csv.toString().trim().split("\n")).toHaveLength(8)
    const receipt = JSON.parse((await artifact(page, "receipt.json")).toString())
    expect(receipt.record).toMatchObject({ hardware: false, tier: "[SIM]", shots: 1792, artifacts: { "sweep.csv": sha(csv) } })
    expect(calls).toEqual([{ mode: "sweep", seed: 17, shots: 256, source: rounds, noiseKey: "heron", logical: { slot: 5, expected: 0 } }])
    await page.setViewportSize({ width: 360, height: 720 })
    await expect(report).toBeVisible()
    expect(await result.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.getByTestId("native-close").click()
    expect(forbidden).toEqual([])
  })

  test("Terminal /assist adaptive qir exports branch-preserving LLVM bitcode without sampling", async ({ page, baseURL }) => {
    const { calls, forbidden, result } = await workbench(page, baseURL)
    await editor(page).fill(rounds)
    await page.getByRole("combobox", { name: "Noise:", exact: true }).selectOption("heron")
    await page.getByTestId("open-terminal-lab").click()
    const lab = page.getByTestId("terminal-lab")
    await lab.getByRole("tab", { name: "HORUS Copilot" }).click()
    await submit(lab.getByLabel("Ask HORUS Copilot"), "/assist adaptive qir")
    await expect(page.getByTestId("native-route")).toContainText("QIR 2.0 Adaptive")
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("[DRY-RUN]")
    await expect(page.getByTestId("native-counts")).toHaveCount(0)
    const ll = (await artifact(page, "circuit.ll")).toString()
    expect(ll).toContain("__quantum__rt__read_result")
    expect(ll).toContain("br i1")
    const bc = await artifact(page, "circuit.bc")
    expect(bc.subarray(0, 4).toString("hex")).toBe("4243c0de")
    const receipt = JSON.parse((await artifact(page, "receipt.json")).toString())
    expect(receipt.record).toMatchObject({ hardware: false, tier: "[DRY-RUN]", shots: 0, profile: "QIR 2.0 adaptive_profile",
      artifacts: { "circuit.bc": sha(bc) } })
    await page.getByTestId("native-close").click()
    await expect(lab.getByTestId("terminal-task-history")).toContainText("QIR 2.0 Adaptive")
    expect(calls).toEqual([{ mode: "adaptive", seed: 17, shots: 256, source: rounds }])
    expect(forbidden).toEqual([])
  })

  test("noisy Stim verifies a static Clifford circuit without claiming ideal support", async ({ page, baseURL }) => {
    const { calls, forbidden, result } = await workbench(page, baseURL)
    await editor(page).fill(bell)
    await page.getByRole("combobox", { name: "Noise:", exact: true }).selectOption("qccd")
    await submit(page.locator("#osiris-copilot-prompt"), "/assist verify")
    await expect(page.getByTestId("native-route")).toContainText("Stim · QCCD")
    await expect(page.getByTestId("native-route")).toContainText("compares counts")
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("Stim measurements")
    await expect(page.getByTestId("native-replay")).toContainText("matched the noisy Stim counts")
    await expect(result).not.toContainText("Tableau")
    const stim = await artifact(page, "circuit.stim")
    expect(stim.toString()).toContain("DEPOLARIZE1(0.00075)")
    expect(stim.toString()).toContain("M(0.003)")
    const receipt = JSON.parse((await artifact(page, "receipt.json")).toString())
    expect(receipt.record).toMatchObject({ hardware: false, engine: "stim", tier: "[SIM]", noise: { preset: "qccd" },
      artifacts: { "circuit.stim": sha(stim) } })
    expect(calls).toEqual([{ mode: "verify", source: bell, noiseKey: "qccd", seed: 17, shots: 256 }])
    expect(forbidden).toEqual([])
  })

  test("Terminal noisy Stim refuses dynamic recovery and runs a wide static circuit after review", async ({ page, baseURL }) => {
    const { calls, forbidden, result, review } = await workbench(page, baseURL)
    await editor(page).fill(rounds)
    await submit(page.locator("#osiris-copilot-prompt"), "/assist noisy stim")
    await expect(page.getByTestId("native-error")).toContainText("static Clifford")
    await expect(page.getByTestId("native-confirm")).toBeDisabled()
    await review.getByRole("button", { name: "Cancel" }).click()
    const source = "OPENQASM 3.0;\nqubit[32] q;\nbit[32] c;\nh q[0];\nfor int i in [1:31] { cx q[i-1], q[i]; }\nmeasure q -> c;"
    await editor(page).fill(source)
    await page.getByTestId("open-terminal-lab").click()
    const lab = page.getByTestId("terminal-lab")
    await lab.getByRole("tab", { name: "HORUS Copilot" }).click()
    await submit(lab.getByLabel("Ask HORUS Copilot"), "/assist noisy stim")
    await expect(page.getByTestId("native-route")).toContainText("Stim · Heron r2")
    await expect(page.getByTestId("native-noise").locator("option[value=ideal]")).toHaveCount(0)
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    await expect(result).toContainText("Stim measurements")
    await expect(result).toContainText("32 qubits")
    await expect(result.getByTestId("native-replay")).toHaveCount(0)
    await page.getByTestId("native-close").click()
    await expect(lab.getByTestId("terminal-task-history")).toContainText("Stim · Heron r2")
    expect(calls).toEqual([{ mode: "noisy", source, noiseKey: "heron", seed: 17, shots: 256 }])
    expect(forbidden).toEqual([])
  })

  test("distance sweep keeps editor text private and compares four codes with downloadable uncertainty", async ({ page, baseURL }) => {
    const { calls, forbidden, result, review } = await workbench(page, baseURL)
    await page.getByRole("combobox", { name: "Shots:", exact: true }).selectOption("1024")
    const source = bell + "// api_key=synthetic"
    await editor(page).fill(source)
    await submit(page.locator("#osiris-copilot-prompt"), "/assist threshold d=3,5,7,9")
    await expect(review).toContainText("Generated repetition codes")
    await expect(review).not.toContainText("api_key")
    await expect(page.getByTestId("native-route")).toContainText("36 × 1,024 shots")
    await page.getByTestId("native-distance-noise").selectOption("qccd")
    await expect(page.getByTestId("native-route")).toContainText("Stim · QCCD")
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    const report = result.getByTestId("native-distance-results")
    await expect(report).toBeVisible()
    await expect(report.getByTestId("native-distance-chart").locator("polyline")).toHaveCount(4)
    await expect(report.getByTestId("native-distance-rates").locator("tbody tr")).toHaveCount(9)
    await expect(report.getByTestId("native-distance-crossings")).toContainText("Finite-distance crossings")
    await expect(result).not.toContainText("LLVM")
    await expect(result).not.toContainText("Source SHA")
    const csv = await artifact(page, "distance.csv")
    expect(csv.toString().trim().split("\n")).toHaveLength(37)
    const data = JSON.parse((await artifact(page, "distance.json")).toString())
    expect(data.points).toHaveLength(36)
    await expect(report.getByTestId("native-distance-crossings").locator("li")).toHaveCount(data.crossings.length)
    const receipt = JSON.parse((await artifact(page, "receipt.json")).toString())
    expect(sha(jcsCanonicalize(receipt.record))).toBe(receipt.sha256)
    expect(receipt.record).toMatchObject({ hardware: false, tier: "[SIM]", engine: "stim", shots: 36864, artifacts: { "distance.csv": sha(csv) } })
    expect(calls).toEqual([{ mode: "distance", source: "", noiseKey: "qccd", seed: 17, shots: 1024 }])
    await page.setViewportSize({ width: 320, height: 720 })
    await report.getByRole("button", { name: "d=9", exact: true }).click()
    await expect(report.locator("figcaption")).toContainText("Wilson intervals for d=9")
    await report.getByRole("button", { name: "Change by distance" }).click()
    await expect(report.getByTestId("native-distance-rates").locator("thead th")).toHaveCount(4)
    const change = data.points.at(-1).delta
    await expect(report.getByTestId("native-distance-rates").locator("td").last()).toHaveText(
      (change > 0 ? "+" : "") + (change * 100).toFixed(2))
    await report.locator("summary").click()
    expect(await result.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.getByTestId("native-close").click()
    await page.setViewportSize({ width: 1440, height: 920 })
    await expect(editor(page)).toHaveValue(source)
    await expect(page.getByTestId("copilot-local-turn").last()).toContainText("Finite-distance crossings")
    expect(forbidden).toEqual([])
  })

  test("adaptive threshold separates examples from reviewed high-shot runs and protects unsaved source", async ({ page, baseURL }) => {
    const { calls, forbidden, result, review } = await workbench(page, baseURL)
    const source = bell + "// api_key=synthetic"
    await editor(page).fill(source)
    await submit(page.locator("#osiris-copilot-prompt"), "/assist adaptive threshold")
    const route = review.getByTestId("native-route")
    await expect(route).toContainText("720 total shots")
    await expect(review).not.toContainText("api_key")
    await review.getByTestId("native-refine-noise").selectOption("qccd")
    await expect(route).toContainText("Stim · QCCD")
    const shots = review.getByTestId("native-refine-shots")
    await shots.selectOption("16384")
    await expect(route).toContainText("663,552 total shots")
    await expect(route).toContainText("36 × 2,048 shots")
    await review.getByTestId("native-refine-example").click()
    await expect(result.getByTestId("native-refine-example-label")).toContainText("no new run")
    await expect(result).toContainText("Stim · QCCD")
    await expect(result).toContainText("16,384 shots per point")
    await review.getByRole("button", { name: "Back to review" }).click()
    await expect(shots).toHaveValue("16384")
    await expect(page.getByTestId("copilot-local-turn")).toHaveCount(0)
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    const report = result.getByTestId("native-refine-results")
    await expect(report).toBeVisible({ timeout: 25_000 })
    await expect(result.getByTestId("native-refine-example-label")).toHaveCount(0)
    await expect(result).not.toContainText("Source SHA")
    await expect(report.getByTestId("native-refine-chart").locator("polyline")).toHaveCount(2)
    await expect(report.getByTestId("native-refine-confidence")).toContainText("95% familywise")
    const csv = await artifact(page, "refinement.csv")
    expect(csv.toString().trim().split("\n")).toHaveLength(19)
    const study = JSON.parse((await artifact(page, "refinement.json")).toString())
    expect(study.pilot.points).toHaveLength(36)
    expect(study.pairs).toHaveLength(3)
    const receipt = JSON.parse((await artifact(page, "receipt.json")).toString())
    expect(sha(jcsCanonicalize(receipt.record))).toBe(receipt.sha256)
    expect(receipt.record).toMatchObject({ hardware: false, tier: "[SIM]", engine: "stim", shots: 663552, artifacts: { "refinement.csv": sha(csv) } })
    expect(calls).toEqual([{ mode: "refine", source: "", noiseKey: "qccd", seed: 17, shots: 16384 }])
    await page.setViewportSize({ width: 320, height: 720 })
    for (const pair of study.pairs) {
      await report.getByRole("button", { name: `d=${pair.lower} vs ${pair.higher}` }).click()
      await expect(report.locator("figcaption")).toContainText("d=" + pair.higher)
      await expect(report.getByTestId("native-refine-confidence")).toContainText(pair.supported ? "Supported within" : "Inconclusive")
      await expect(report.getByTestId("native-refine-rates").locator("tbody tr")).toHaveCount(6)
    }
    await report.locator("summary").click()
    expect(await result.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await page.getByTestId("native-close").click()
    await page.setViewportSize({ width: 1440, height: 920 })
    await expect(editor(page)).toHaveValue(source)
    await expect(page.getByTestId("copilot-local-turn").last()).toContainText("95% familywise confidence")
    expect(forbidden).toEqual([])
  })

  test("Terminal adaptive threshold displays a preview budget and returns the confidence summary", async ({ page, baseURL }) => {
    const { calls, forbidden, result, review } = await workbench(page, baseURL)
    await page.getByTestId("open-terminal-lab").click()
    const lab = page.getByTestId("terminal-lab")
    await lab.getByRole("tab", { name: "HORUS Copilot" }).click()
    await submit(lab.getByLabel("Ask HORUS Copilot"), "/assist refine")
    await expect(review.getByTestId("native-route")).toContainText("720 total shots")
    await expect(review).toContainText("The editor stays private")
    expect(calls).toHaveLength(0)
    await page.getByTestId("native-confirm").click()
    await expect(result.getByTestId("native-refine-results")).toContainText("Inconclusive")
    await review.getByRole("button", { name: "Done" }).click()
    await expect(lab.getByTestId("terminal-task-history")).toContainText("Adaptive threshold")
    expect(calls).toEqual([{ mode: "refine", source: "", noiseKey: "heron", seed: 17, shots: 16 }])
    expect(forbidden).toEqual([])
  })

  test("adaptive quota review blocks oversized runs while preserving the example and smaller settings", async ({ page, baseURL }) => {
    const { calls, forbidden, review, result } = await workbench(page, baseURL)
    const orgId = "00000000-0000-4000-8000-000000000001"
    let usageReads = 0
    await page.route("**/api/horus/identity", route => route.fulfill({ json: { orgId } }))
    await page.route("**/api/osiris/usage?*", route => {
      expect(route.request().method()).toBe("GET")
      expect(new URL(route.request().url()).searchParams.get("orgId")).toBe(orgId)
      usageReads++
      return route.fulfill({ json: { orgId, quotas: { monthlyShotQuota: 50000 }, usage: { shotsUsed: 49280 } } })
    })
    await submit(page.locator("#osiris-copilot-prompt"), "/assist adaptive threshold")
    const balance = review.getByTestId("native-refine-balance")
    const confirm = review.getByTestId("native-confirm")
    await expect(balance).toContainText("720 shots remaining this month")
    await expect(confirm).toBeEnabled()
    await review.getByTestId("native-refine-shots").selectOption("32")
    await expect(balance).toContainText("Short by 720 shots")
    await expect(confirm).toBeDisabled()
    await review.getByTestId("native-refine-example").click()
    await expect(result.getByTestId("native-refine-example-label")).toBeVisible()
    await review.getByRole("button", { name: "Back to review" }).click()
    await expect(confirm).toBeDisabled()
    await review.getByTestId("native-refine-shots").selectOption("16")
    await expect(confirm).toBeEnabled()
    expect(usageReads).toBe(1)
    expect(calls).toEqual([])
    expect(forbidden).toEqual([])
  })
})

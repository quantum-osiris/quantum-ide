import { test, expect } from "@playwright/test"

test("wide Clifford circuits run on the worker and engine changes preserve unsaved code", async ({ page, baseURL }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url())
    if (!baseURL || url.origin !== new URL(baseURL).origin || route.request().method() !== "GET") return route.abort()
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 401, json: { error: "UNAUTHORIZED" } })
    return route.continue()
  })
  await page.goto("/")
  const engine = page.getByTestId("simulation-engine")
  const editor = page.getByLabel("DNA-Lang and OpenQASM 3.0 Editor")
  const run = page.getByTestId("run-in-browser-btn")
  const histogram = page.getByTestId("measurement-histogram")
  await expect(histogram).toContainText("Web Worker")
  await expect(engine).toHaveValue("auto")
  const source = `OPENQASM 3.0;
qubit[200] q;
bit[200] c;
h q[0];
for int i in [1:199] { cx q[i-1], q[i]; }
measure q -> c;`
  await editor.fill(source)
  await run.click()
  await expect(histogram).toContainText("[SIM] STABILIZER_TABLEAU · SIMULATED · hardware=false · Web Worker")
  await expect(histogram).toContainText("1".repeat(200))
  await page.getByTestId("tab-evidence-receipt").click()
  await expect(page.getByTestId("receipt-integrity-badge")).toContainText("INTEGRITY_VERIFIED")
  await expect(page.getByTestId("receipt-canonical-jcs-json")).toContainText('"engine":"STABILIZER_TABLEAU"')
  await page.getByTestId("tab-visualizer").click()
  await engine.selectOption("statevector")
  await expect(page.getByTestId("exceeds-browser-limit-badge")).toBeVisible()
  await expect(editor).toHaveValue(source)
  await engine.selectOption("tableau")
  const nonClifford = "OPENQASM 3.0; qubit[3] q; ccx q[0],q[1],q[2];"
  await editor.fill(nonClifford)
  await expect(page.getByText("Non-Clifford gates require statevector simulation.")).toBeVisible()
  await run.click()
  await expect(histogram).toContainText("[SIM] Statevector · SIMULATED · hardware=false · Web Worker")
  await expect(editor).toHaveValue(nonClifford)
})

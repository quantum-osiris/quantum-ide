import path from "node:path"
import fs from "node:fs"
import { test, expect } from "@playwright/test"

const SCREENSHOT_DIR =
  process.env.OSIRIS_ARTIFACT_DIR ||
  path.join(process.cwd(), "test-results", "screenshots")

test.describe("Quantum Agent Lab — Production Workbench & Verify E2E", () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  })

  test("1. Workbench Laflamme [[5,1,3]] Dynamic CPTP simulation, topology search & RFC 8785 receipt", async ({
    page,
  }) => {
    const consoleErrors: string[] = []
    const serverErrors: string[] = []

    page.on("pageerror", (err) => {
      consoleErrors.push(`pageerror: ${err.message}`)
    })
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text()
        // Ignore expected unauthenticated 401 fetch messages in guest browser session
        if (!text.includes("401") && !text.includes("Failed to load resource: the server responded with a status of 401")) {
          consoleErrors.push(text)
        }
      }
    })
    page.on("response", (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`)
      }
    })

    await page.goto("/")
    await expect(page.getByTestId("workbench-root-shell")).toBeVisible()
    await expect(page.getByTestId("dna-code-editor")).toBeVisible()

    // Select Laflamme [[5,1,3]] Dynamic QEC starter (6Q)
    const laflammeBtn = page.locator("aside button", { hasText: "Laflamme" }).first()
    await expect(laflammeBtn).toBeVisible()
    await laflammeBtn.click()

    // Confirm DYNAMIC CPTP plane badge & simulation execution
    await expect(page.getByTestId("dynamic-cptp-plane-badge")).toBeVisible()
    await page.getByTestId("run-in-browser-btn").click()
    await expect(page.getByTestId("measurement-histogram")).toBeVisible()

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "workbench_laflamme_simulation.png"),
      fullPage: false,
    })

    // Toggle pass-ordering search hardware topologies (its own inspection tab since the overhaul)
    await page.getByTestId("tab-pass-search").click()
    const topoSelector = page.getByTestId("pass-search-topology-selector")
    await expect(topoSelector).toBeVisible()

    const heavyHexBtn = topoSelector.locator("button", { hasText: /Heavy-Hex|Heron/i }).first()
    await heavyHexBtn.click()
    await expect(page.getByTestId("pass-search-panel")).toContainText(/heavy_hex|SWAPs|Native 2Q/i)

    const qccdBtn = topoSelector.locator("button", { hasText: /QCCD/i }).first()
    await qccdBtn.click()
    await expect(page.getByTestId("pass-search-panel")).toContainText(/qccd|Shuttles|Native 2Q/i)

    const logicalBtn = topoSelector.locator("button", { hasText: /Logical/i }).first()
    await logicalBtn.click()

    // Open Evidence Receipt (RFC 8785) tab and verify canonical JCS JSON & integrity badge
    await page.getByTestId("tab-evidence-receipt").click()
    await expect(page.getByTestId("evidence-receipt-tab-panel")).toBeVisible()
    await expect(page.getByTestId("receipt-integrity-badge")).toContainText("INTEGRITY_VERIFIED")

    // Copy canonical RFC 8785 receipt text from Evidence Receipt tab
    const jcsJsonText = await page.getByTestId("receipt-canonical-jcs-json").innerText()
    expect(jcsJsonText).toContain('"canonicalization":"RFC-8785-JCS"')
    const v3 = process.env.NEXT_PUBLIC_FF_EVIDENCE_V3 === "1"
    const canonical = JSON.parse(jcsJsonText)
    expect(canonical.schema_version).toEqual(v3 ? "osiris.evidence-receipt.v3" : "osiris.evidence-receipt.v2")
    expect(Object.keys(canonical.execution_parameters.noise).sort()).toEqual(
      v3 ? ["depolarizing1Q", "depolarizing2Q", "readoutError"] : ["dephasing", "depolarizing", "readout"],
    )
    expect(jcsJsonText).toContain('"counts":{"000000":1024}')

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "workbench_topology_and_receipt.png"),
      fullPage: false,
    })

    // Trigger Reactive Copilot multi-round R=1..5 QEC break-even sweep on Laflamme [[5,1,3]]
    await expect(page.getByTestId("copilot-workbench-context-bar")).toContainText(/PARSE OK.*6Q/i)
    const breakEvenChip = page.locator("button", { hasText: /Sweep R=1..5 syndrome rounds/i }).first()
    await expect(breakEvenChip).toBeVisible()
    await breakEvenChip.click()
    await expect(page.getByTestId("copilot-local-turn").first()).toBeVisible()
    await expect(page.getByTestId("copilot-local-turn").first()).toContainText(/R=1|Break-Even|Laflamme/i)

    expect(serverErrors).toEqual([])
    expect(consoleErrors).toEqual([])
  })

  test("2. Reactive OSIRIS Copilot governed patch preview, Apply Patch & Undo on AdaptiveQEC + mobile responsive layout", async ({
    page,
  }) => {
    const serverErrors: string[] = []
    page.on("response", (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`)
      }
    })

    await page.goto("/")
    await expect(page.getByTestId("workbench-root-shell")).toBeVisible()

    // Select Adaptive QEC (5Q coherent Toffoli starter)
    const adaptiveBtn = page.locator("aside button", { hasText: /Adaptive QEC/i }).first()
    await expect(adaptiveBtn).toBeVisible()
    await adaptiveBtn.click()
    await expect(page.getByTestId("copilot-workbench-context-bar")).toContainText(/PARSE OK.*5Q.*3Q=3/i)

    // Click DYNAMIC LOWERING AST-anchored chip to replace 3x Toffoli with mid-circuit feed-forward & prove Choi CPTP
    const dynamicLoweringChip = page.locator("button", { hasText: /Replace 3× Toffoli/i }).first()
    await expect(dynamicLoweringChip).toBeVisible()
    await dynamicLoweringChip.click()

    const patchCard = page.getByTestId("copilot-governed-patch").first()
    await expect(patchCard).toBeVisible()
    await expect(patchCard).toContainText(/CPTP_EQUIVALENT|Choi/i)

    // Check non-unitary confirmation checkbox if required for CPTP channel lowering
    const confirmCheckbox = patchCard.locator('input[type="checkbox"]')
    if ((await confirmCheckbox.count()) > 0) {
      await confirmCheckbox.check()
    }

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "workbench_reactive_copilot_patch.png"),
      fullPage: false,
    })

    // Apply patch and confirm editor updates cleanly
    const applyBtn = patchCard.getByTestId("copilot-apply-diff-btn")
    await expect(applyBtn).toBeEnabled()
    await applyBtn.click()
    await expect(patchCard).toContainText("APPLIED TO EDITOR")

    // Undo patch and confirm original AdaptiveQEC DNA-Lang buffer restores cleanly
    const undoBtn = patchCard.getByTestId("copilot-undo-patch-btn")
    await expect(undoBtn).toBeVisible()
    await undoBtn.click()
    await expect(page.getByTestId("dna-code-editor")).toContainText("organism AdaptiveQEC")

    // Verify responsive mobile layout (390x844) renders mobile bottom tabbar without crash
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByTestId("mobile-bottom-tabbar")).toBeVisible()

    expect(serverErrors).toEqual([])
  })

  test("3. Verify & Ledger page — Zenodo DOI capsule resolver validation & Published Evidence Ledger", async ({
    page,
  }) => {
    const serverErrors: string[] = []
    page.on("response", (res) => {
      if (res.status() >= 500) {
        serverErrors.push(`${res.status()} ${res.url()}`)
      }
    })

    await page.goto("/verify")
    await expect(page.locator("h1", { hasText: "Verify a receipt" })).toBeVisible()

    const doiCard = page.getByTestId("zenodo-doi-resolver-card")
    await expect(doiCard).toBeVisible()
    await expect(page.locator("h2", { hasText: /Published evidence ledger/i })).toBeVisible()

    // Test invalid non-Zenodo DOI rejection (fail-closed host/prefix check)
    await page.getByTestId("zenodo-doi-input").fill("10.1000/invalid-non-zenodo")
    await page.getByTestId("zenodo-doi-resolve-btn").click()
    await expect(doiCard).toContainText(/Invalid Zenodo DOI|10\.5281\/zenodo/i)

    // Click simulated sample proof button if present or verify client-side RFC 8785 bundle paste
    const sampleBtn = page.locator("button", { hasText: /sample proof/i }).first()
    if ((await sampleBtn.count()) > 0) {
      await sampleBtn.click()
    }

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "verify_zenodo_doi_and_ledger.png"),
      fullPage: false,
    })

    expect(serverErrors).toEqual([])
  })
})

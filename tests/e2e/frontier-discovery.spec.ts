import path from "node:path"
import fs from "node:fs"
import { test, expect } from "@playwright/test"

const SCREENSHOT_DIR =
  process.env.OSIRIS_ARTIFACT_DIR ||
  path.join(process.cwd(), "test-results", "screenshots")

test.describe("Quantum Agent Lab — F09 Frontier Discovery Workbench E2E", () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  })

  test("Frontier Discovery NSGA-II Pareto SVG, Hardware LER Curves, Preregistered Campaigns, Apply Candidate & RFC 8785 Receipt Minting", async ({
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
        if (
          !text.includes("401") &&
          !text.includes("Failed to load resource: the server responded with a status of 401")
        ) {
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

    // 1. Open Frontier Discovery Center Tab
    const frontierTabBtn = page.getByTestId("tab-frontier-discovery")
    await expect(frontierTabBtn).toBeVisible()
    await frontierTabBtn.click()

    const panel = page.getByTestId("frontier-discovery-panel")
    await expect(panel).toBeVisible()
    await expect(panel).toContainText("CLASSICAL_SIMULATOR")
    await expect(panel).toContainText("hardware=false")

    // 2. Run Evolutionary Search & Inspect SVG Pareto Scatter Plot + Matched-Budget Baselines
    await page.getByTestId("frontier-tab-pareto").click()
    await page.getByTestId("frontier-run-search").click()

    const paretoSvg = page.getByTestId("frontier-pareto-svg")
    await expect(paretoSvg).toBeVisible()
    expect(await paretoSvg.locator("circle").count()).toBeGreaterThan(0)

    const compTable = page.getByTestId("frontier-compiler-comparison-table")
    await expect(compTable).toBeVisible()
    await expect(compTable).toContainText("Unoptimized")
    await expect(compTable).toContainText("Random Search")
    await expect(compTable).toContainText("Hill-Climber")
    await expect(compTable).toContainText("NSGA-II Pareto")

    await expect(page.getByTestId("frontier-rejected-log")).toBeVisible()

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "frontier_discovery_pareto.png"),
      fullPage: false,
    })

    // 3. Switch Hardware Environments & Inspect Multi-Code Logical-Error-Rate SVG Curves
    await page.getByTestId("frontier-tab-hardware-qec").click()
    const lerSvg = page.getByTestId("frontier-ler-svg")
    await expect(lerSvg).toBeVisible()

    await page.getByTestId("frontier-env-ibm_marrakesh_hotspot_drift").click()
    await expect(panel).toContainText("ibm_marrakesh_hotspot_drift")
    await expect(panel).toContainText("NULL RESULT PRESERVED")

    await page.getByTestId("frontier-env-quantinuum_qccd_all_to_all").click()
    await expect(page.getByTestId("frontier-env-quantinuum_qccd_all_to_all")).toHaveAttribute("aria-pressed", "true")
    await expect(panel).toContainText("Independent trapped-ion simulation")
    await expect(panel).toContainText("hardware=false")
    await expect(panel).toContainText("ACHIEVED (MODELED)")
    expect(await lerSvg.locator("polyline").count()).toBeGreaterThanOrEqual(6)

    await page.getByTestId("frontier-env-ibm_kingston_heron_r2").click()

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "frontier_discovery_ler_curves.png"),
      fullPage: false,
    })

    // 4. Run Preregistered Research Campaign & Inspect Verification Certificate + Claim Badge
    await page.getByTestId("frontier-tab-campaigns").click()
    await page.getByTestId("frontier-campaign-select").selectOption("DNA-FRONTIER-005")
    await page.getByTestId("frontier-run-campaign").click()

    await expect(page.getByTestId("frontier-claim-badge")).toContainText("QUANTUM_SENSING_ADVANTAGE")
    await expect(page.getByTestId("frontier-certificate-inspector")).toContainText("VERIFIED")

    // 5. Genome Editor: Apply Pareto Candidate to Workbench Editor & Mint RFC 8785 Evidence Receipt
    await page.getByTestId("frontier-tab-genome").click()
    await expect(page.getByTestId("frontier-genome-dna-preview")).toBeVisible()
    await expect(page.getByTestId("frontier-population-table")).toBeVisible()

    await page.getByTestId("frontier-apply-candidate").click()
    await expect(page.getByTestId("dna-code-editor")).toContainText("evolved_kernel")

    await page.getByTestId("frontier-mint-receipt").click()
    const mintedBanner = page.getByTestId("frontier-minted-receipt-banner")
    await expect(mintedBanner).toBeVisible()
    await expect(mintedBanner).toContainText("LOCAL_LEDGER_INCLUDED")

    // Verify minted receipt in the Evidence Receipt (RFC 8785) tab
    await page.getByTestId("tab-evidence-receipt").click()
    await expect(page.getByTestId("evidence-receipt-tab-panel")).toBeVisible()
    await expect(page.getByTestId("receipt-integrity-badge")).toContainText("INTEGRITY_VERIFIED")

    expect(serverErrors).toEqual([])
    expect(consoleErrors).toEqual([])
  })
})

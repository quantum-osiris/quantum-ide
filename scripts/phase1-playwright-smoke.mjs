#!/usr/bin/env node
/**
 * Phase 1 Playwright smoke test, accessibility check (drawer & mobile focus trap),
 * offline 5-qubit simulation + diff view + Decision Matrix CSV export, above-the-fold
 * layout measurement, and 12-qubit Web Worker timing benchmark.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { chromium } from "@playwright/test"

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:3105"

async function main() {
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    })
    const page = await context.newPage()

    const tNav0 = performance.now()
    await page.goto(BASE_URL, { waitUntil: "networkidle" })
    const navLoadMs = Math.round(performance.now() - tNav0)

    // Wait for initial Web Worker simulation to complete
    await page.waitForSelector('[data-testid="measurement-histogram"]', { timeout: 15000 })
    await page.waitForFunction(
      () => document.querySelector('[data-testid="sim-executor"]')?.textContent?.includes("Web Worker"),
      { timeout: 10000 },
    )

    // 1. Primary 4-anchor navigation check
    const primaryNavLinks = await page.locator('nav[aria-label="Primary navigation"] a').allTextContents()
    assert.deepEqual(primaryNavLinks, ["Workbench", "Benchmarks", "Verify & Ledger", "Consulting & Pilots"])

    // 2. Measure above-the-fold layout while drawer is open
    const layoutDrawerOpen = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }
      }
      return {
        viewportHeight: window.innerHeight,
        editor: rect('textarea[aria-label="DNA-Lang or OpenQASM 3.0 source editor"]'),
        circuitSvg: rect('svg[aria-label^="Quantum circuit diagram"]'),
        histogram: rect('[data-testid="measurement-histogram"]'),
      }
    })

    // 3. How It Works drawer: initially open -> auto-collapses on first editor interaction -> reopen -> Escape closes & refocuses
    const panelVisibleInitially = await page.locator('[data-testid="how-it-works-panel"]').isVisible()
    assert.equal(panelVisibleInitially, true, "How It Works drawer should start open for a new guest")

    // Block all network requests to prove 100% offline execution from this point on
    await context.setOffline(true)

    // Toggle Diff View (first editor interaction -> auto-collapses How It Works drawer!)
    await page.click('[data-testid="toggle-diff-view"]')
    await page.waitForSelector('[data-testid="dna-qasm-diff-view"]', { timeout: 5000 })
    const panelVisibleAfterInteraction = await page.locator('[data-testid="how-it-works-panel"]').isVisible()
    assert.equal(panelVisibleAfterInteraction, false, "How It Works drawer must auto-collapse on first interaction")

    const storageAfterCollapse = await page.evaluate(() => ({
      v2: window.localStorage.getItem("qal.howitworks.v2"),
      v1: window.localStorage.getItem("qal.onboarding.dismissed.v1"),
    }))
    assert.equal(storageAfterCollapse.v2, "collapsed")
    assert.equal(storageAfterCollapse.v1, "1")

    // Reopen drawer and test Escape key closes and returns focus to toggle button
    await page.click('[data-testid="how-it-works-toggle"]')
    assert.equal(await page.locator('[data-testid="how-it-works-panel"]').isVisible(), true)
    await page.locator('[data-testid="how-it-works-panel"] button[aria-label="Collapse How it works"]').focus()
    await page.keyboard.press("Escape")
    assert.equal(await page.locator('[data-testid="how-it-works-panel"]').isVisible(), false)
    const toggleFocused = await page.evaluate(
      () => document.activeElement?.getAttribute("data-testid") === "how-it-works-toggle",
    )
    assert.equal(toggleFocused, true, "Escape on How It Works drawer must return focus to its toggle button")

    // 4. Verify side-by-side DNA-Lang <-> OpenQASM 3.0 diff view & line mapping while offline
    const qasmPaneText = await page.locator('[data-testid="diff-qasm-pane"]').textContent()
    assert.ok(qasmPaneText?.includes("OPENQASM 3.0;"), "Diff view must show lowered OpenQASM 3.0")
    assert.ok(qasmPaneText?.includes("ccx q[3], q[4], q[1];"), "Diff view must contain lowered Toffoli correction gate")

    // Click a mapped source line in diff-source-pane and verify QASM line highlights
    const firstMappedBtn = page.locator('[data-testid="diff-source-pane"] button[data-line]').first()
    await firstMappedBtn.click()
    const highlightedQasmCount = await page.locator('[data-testid="diff-qasm-pane"] button.bg-cyan-500\\/20').count()
    assert.ok(highlightedQasmCount >= 1, "Selecting a mapped DNA-Lang line must highlight its lowered OpenQASM line(s)")

    // Close diff view to measure above-the-fold layout with drawer collapsed
    await page.click('[data-testid="toggle-diff-view"]')
    const layoutDrawerCollapsed = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel)
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) }
      }
      return {
        viewportHeight: window.innerHeight,
        editor: rect('textarea[aria-label="DNA-Lang or OpenQASM 3.0 source editor"]'),
        circuitSvg: rect('svg[aria-label^="Quantum circuit diagram"]'),
        histogram: rect('[data-testid="measurement-histogram"]'),
      }
    })

    // 5. Offline 5-qubit simulation + PassSearchPanel & AdaptiveQecPanel check
    await page.click('button:has-text("Run in browser")')
    const histText = await page.locator('[data-testid="measurement-histogram"]').textContent()
    assert.ok(histText?.includes("1,024 shots"), "Offline 5Q run must report 1,024 shots")
    assert.ok(histText?.includes("Web Worker (TypeScript)"), "Offline 5Q run must execute in Web Worker (TypeScript)")
    assert.ok(histText?.includes("|11000⟩"), "Adaptive QEC must produce |11000⟩ (syndrome 11, data 000)")

    const passSummary = await page.locator('[data-testid="pass-search-summary"]').textContent()
    assert.ok(passSummary?.includes("Depth 23 → 15"), `Expected Depth 23 -> 15, got: ${passSummary}`)
    const eqText = await page.locator('[data-testid="pass-search-equivalence"]').textContent()
    assert.ok(eqText?.includes("EQUIVALENT"), `Expected EQUIVALENT, got: ${eqText}`)

    // 6. Offline Decision Matrix & client-side CSV download
    await page.click('[data-testid="tab-decision-matrix"]')
    await page.waitForSelector('[data-testid="decision-matrix"] table', { timeout: 10000 })
    const matrixText = await page.locator('[data-testid="decision-matrix"]').textContent()
    assert.ok(matrixText?.includes("Statevector (ideal)"))
    assert.ok(matrixText?.includes("IBM Heron r2 (heavy-hex)"))
    assert.ok(matrixText?.includes("QCCD trapped-ion (all-to-all)"))

    // Expand assumptions row for projected logical error rate
    await page.click('button[aria-controls="assumptions-logical_error_per_cycle"]')
    const assumptionsText = await page.locator("#assumptions-logical_error_per_cycle").textContent()
    assert.ok(assumptionsText?.includes("Fowler, Mariantoni, Martinis, Cleland"))

    // Trigger client-side CSV download while offline
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 5000 }),
      page.click('[data-testid="decision-matrix-csv"]'),
    ])
    const csvPath = await download.path()
    const csvContent = readFileSync(csvPath, "utf8")
    assert.ok(csvContent.startsWith("# Quantum Agent Lab decision matrix (client-side)"))
    assert.ok(csvContent.includes("native_2q,Two-qubit gates after transpilation"))

    // 7. 12-qubit Web Worker simulation benchmark (offline in Chromium)
    await page.click('button:has-text("Circuit & Measurement Histogram")')
    const ghz12 = [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[12] q;",
      "bit[12] c;",
      "h q[0];",
      ...Array.from({ length: 11 }, (_, i) => `cx q[${i}], q[${i + 1}];`),
      "measure q -> c;",
    ].join("\n")

    const editor = page.locator('textarea[aria-label="DNA-Lang or OpenQASM 3.0 source editor"]')
    await editor.fill(ghz12)

    // Ideal 12Q run (1,024 shots)
    const t12Ideal0 = performance.now()
    await page.click('button:has-text("Run in browser")')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="measurement-histogram"]')?.textContent?.includes("|000000000000⟩"),
      { timeout: 15000 },
    )
    const wall12IdealMs = Math.round(performance.now() - t12Ideal0)
    const hist12Ideal = await page.locator('[data-testid="measurement-histogram"]').textContent()

    // Noisy 12Q run (Heron r2 noise, 256 shots & 1,024 shots)
    await page.selectOption('label:has-text("Noise:") select', "heron")
    await page.selectOption('label:has-text("Shots:") select', "256")
    const t12Noisy256_0 = performance.now()
    await page.click('button:has-text("Run in browser")')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="measurement-histogram"]')?.textContent?.includes("256 shots"),
      { timeout: 15000 },
    )
    const wall12Noisy256Ms = Math.round(performance.now() - t12Noisy256_0)
    const hist12Noisy256 = await page.locator('[data-testid="measurement-histogram"]').textContent()

    await page.selectOption('label:has-text("Shots:") select', "1024")
    const t12Noisy1024_0 = performance.now()
    await page.click('button:has-text("Run in browser")')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="measurement-histogram"]')?.textContent?.includes("1,024 shots"),
      { timeout: 25000 },
    )
    const wall12Noisy1024Ms = Math.round(performance.now() - t12Noisy1024_0)
    const hist12Noisy1024 = await page.locator('[data-testid="measurement-histogram"]').textContent()

    // 8. Mobile menu keyboard focus trap & Escape check
    await page.setViewportSize({ width: 390, height: 844 })
    const menuTrigger = page.locator('button[aria-controls="site-menu"]')
    await menuTrigger.click()
    await page.waitForSelector('#site-menu[role="dialog"][aria-modal="true"]', { timeout: 5000 })

    // Verify focus moved inside #site-menu
    const focusInsideOnOpen = await page.evaluate(() => {
      const dlg = document.getElementById("site-menu")
      return Boolean(dlg && dlg.contains(document.activeElement))
    })
    assert.equal(focusInsideOnOpen, true, "Opening mobile menu must move focus inside #site-menu")

    // Tab through 15 times and verify focus never leaves #site-menu
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("Tab")
      const stillInside = await page.evaluate(() => {
        const dlg = document.getElementById("site-menu")
        return Boolean(dlg && dlg.contains(document.activeElement))
      })
      assert.equal(stillInside, true, `Tab step ${i + 1} escaped #site-menu focus trap`)
    }

    // Shift+Tab wrap check
    await page.keyboard.press("Shift+Tab")
    const insideAfterShiftTab = await page.evaluate(() => {
      const dlg = document.getElementById("site-menu")
      return Boolean(dlg && dlg.contains(document.activeElement))
    })
    assert.equal(insideAfterShiftTab, true, "Shift+Tab escaped #site-menu focus trap")

    // Escape closes menu and returns focus to trigger
    await page.keyboard.press("Escape")
    assert.equal(await page.locator("#site-menu").count(), 0, "Escape must close #site-menu")
    const triggerRefocused = await page.evaluate(
      () => document.activeElement?.getAttribute("aria-controls") === "site-menu",
    )
    assert.equal(triggerRefocused, true, "Closing #site-menu with Escape must return focus to trigger button")

    console.log(
      JSON.stringify(
        {
          ok: true,
          navLoadMs,
          primaryNavLinks,
          layoutDrawerOpen,
          layoutDrawerCollapsed,
          csvFilename: download.suggestedFilename(),
          csvLines: csvContent.trim().split("\n").length,
          worker12Q: {
            ideal1024: { wallMs: wall12IdealMs, header: hist12Ideal?.slice(0, 120) },
            heron256: { wallMs: wall12Noisy256Ms, header: hist12Noisy256?.slice(0, 120) },
            heron1024: { wallMs: wall12Noisy1024Ms, header: hist12Noisy1024?.slice(0, 120) },
          },
          focusTrapVerified: true,
        },
        null,
        2,
      ),
    )
  } finally {
    await browser.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

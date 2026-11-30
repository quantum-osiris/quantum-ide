#!/usr/bin/env node
/**
 * Phase 2 End-to-End Playwright Offline Bell Acceptance & Governed Workbench Verification Suite.
 *
 * Exercises:
 * 1. Anonymous load of `/` -> warm Web Worker (`Web Worker (TypeScript)`) -> `context.setOffline(true)`
 * 2. Offline execution of Bell starter (`bell-2q`, 1,024 shots, seed 42, 0 noise) inside Web Worker
 * 3. Exact reproduction of counts (`00=494, 11=530`) and v1 + v2 RFC 8785 digests in the 4th tab (`Evidence Receipt (RFC 8785)`)
 * 4. Session Evidence Ledger inclusion (`NOT_IN_LEDGER` -> `INCLUDED_VERIFIED`)
 * 5. Download of receipt bundle JSON and independent offline verification in both TypeScript and Python (`worker/osiris_receipt_verifier.py`)
 * 6. 1-shot count tamper (`00=495, 11=529`) rejection in TypeScript, Python CLI, and the in-browser receipt verifier UI
 * 7. Offline Governed Copilot tool loop ("Explain this circuit and optimize its gate depth") + Apply Diff + Undo Patch
 * 8. 13-qubit circuit automatic handoff to "Run in osiris-cli" capsule modal (`QUBIT_COUNT_EXCEEDS_BROWSER_LIMIT`, `UNSIGNED`)
 * 9. Mobile viewport (375x812) accessible navigation dialog & Escape-to-close
 */

import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { chromium } from "@playwright/test"
import { verifyEvidenceReceiptBundle } from "../lib/quantum/evidence-receipt.ts"

const ROOT = path.resolve(import.meta.dirname, "..")
const PORT = 3199
const BASE_URL = `http://127.0.0.1:${PORT}`

async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      /* wait */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`Timed out waiting for server at ${url}`)
}

async function main() {
  const server = spawn("pnpm", ["exec", "next", "start", "-p", String(PORT)], {
    cwd: ROOT,
    env: { ...process.env, PATH: `/home/osiris/.local/bin:${process.env.PATH}` },
    stdio: "pipe",
  })

  try {
    await waitForServer(BASE_URL)

    const browser = await chromium.launch({ headless: true })
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    })
    const page = await context.newPage()

    // 1. Load workbench anonymously and wait for Web Worker simulation to finish initial run
    await page.goto(BASE_URL, { waitUntil: "networkidle" })
    await page.waitForSelector('[data-testid="sim-executor"]')
    await page.waitForFunction(
      () => document.querySelector('[data-testid="sim-executor"]')?.textContent?.includes("Web Worker (TypeScript)"),
      null,
      { timeout: 15000 },
    )

    // 2. Disconnect browser network to prove 100% offline local-first execution
    await context.setOffline(true)

    // 3. Select Bell State 2Q starter circuit and run offline in browser (1,024 shots, seed 42, 0 noise)
    await page.getByText("Bell State 2Q").click()
    await page.getByTestId("run-in-browser-btn").click()

    await page.waitForFunction(
      () => {
        const hist = document.querySelector('[data-testid="measurement-histogram"]')?.textContent ?? ""
        return hist.includes("494") && hist.includes("530")
      },
      null,
      { timeout: 10000 },
    )

    const executorText = await page.getByTestId("sim-executor").textContent()
    assert.equal(executorText?.trim(), "Web Worker (TypeScript)")

    // 4. Open 4th output tab: Evidence Receipt (RFC 8785)
    await page.getByTestId("tab-evidence-receipt").click()
    await page.waitForSelector('[data-testid="evidence-receipt-tab-panel"]')

    const sourceSha = (await page.getByTestId("digest-source-sha256").textContent())?.trim()
    const qasmSha = (await page.getByTestId("digest-qasm-sha256").textContent())?.trim()
    const outShaV2 = (await page.getByTestId("digest-output-sha256").textContent())?.trim()
    const outShaV1 = (await page.getByTestId("digest-legacy-v1-output-sha256").textContent())?.trim()
    const rcptShaV2 = (await page.getByTestId("digest-receipt-sha256").textContent())?.trim()

    assert.equal(sourceSha, "9f9c2d93bdcdab0e8532a1021992d0d98d13ea950f2b909a4951e3670c646151")
    assert.equal(qasmSha, "d968a17773b836bfcab2ce5eebf273c94697438547217c362f734c9c94bb0ffa")
    assert.equal(outShaV1, "bb6158efeec83f680a220036ff9fb59b889e6172094854f5951c65ea4474f5e1")
    assert.equal(outShaV2, "75aaceb741ced419dcf46139e6147fac764a2967c36a8b8e31a6b19562af4293")
    assert.match(rcptShaV2 ?? "", /^[0-9a-f]{64}$/)

    const dimIntegrity = await page.getByTestId("dim-payload-integrity").textContent()
    const dimSig = await page.getByTestId("dim-signature-validity").textContent()
    const dimLedgerBefore = await page.getByTestId("dim-ledger-inclusion").textContent()
    assert.match(dimIntegrity ?? "", /INTEGRITY_VERIFIED/)
    assert.match(dimSig ?? "", /UNSIGNED/)
    assert.match(dimLedgerBefore ?? "", /NOT_IN_LEDGER/)

    // 5. Append receipt to session Evidence Ledger and verify dimension transitions to INCLUDED_VERIFIED
    await page.getByTestId("include-in-ledger-btn").click()
    const dimLedgerAfter = await page.getByTestId("dim-ledger-inclusion").textContent()
    assert.match(dimLedgerAfter ?? "", /INCLUDED_VERIFIED/)

    // 6. Download receipt bundle JSON and verify offline in TypeScript and independent Python verifier
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("download-receipt-bundle-btn").click(),
    ])
    const tmpDir = mkdtempSync(path.join(tmpdir(), "osiris-phase2-bell-"))
    const bundlePath = path.join(tmpDir, "bell-receipt-bundle.json")
    await download.saveAs(bundlePath)
    const rawBundle = readFileSync(bundlePath, "utf8")

    const tsReport = verifyEvidenceReceiptBundle(rawBundle)
    assert.equal(tsReport.ok, true)
    assert.equal(tsReport.dimensions.payload_integrity, "INTEGRITY_VERIFIED")

    const pyVerifyOut = execFileSync(
      "python3",
      [path.join(ROOT, "worker/osiris_receipt_verifier.py"), bundlePath],
      { cwd: ROOT, encoding: "utf8" },
    )
    const pyReport = JSON.parse(pyVerifyOut)
    assert.equal(pyReport.ok, true)
    assert.equal(pyReport.computed_receipt_sha256, rcptShaV2)

    // 7. Mandatory negative control: mutate 1 shot count (00=495, 11=529) and verify failure across TS, Python, and Browser UI
    const tamperedObj = JSON.parse(rawBundle)
    tamperedObj.receipt.output_digest.counts = { "00": 495, "11": 529 }
    const tamperedJson = JSON.stringify(tamperedObj, null, 2)
    const tamperedPath = path.join(tmpDir, "bell-receipt-tampered.json")
    writeFileSync(tamperedPath, tamperedJson, "utf8")

    const tsTampered = verifyEvidenceReceiptBundle(tamperedJson)
    assert.equal(tsTampered.ok, false)
    assert.equal(tsTampered.dimensions.payload_integrity, "DIGEST_MISMATCH")

    let pyTamperedFailed = false
    try {
      execFileSync("python3", [path.join(ROOT, "worker/osiris_receipt_verifier.py"), tamperedPath], {
        cwd: ROOT,
        encoding: "utf8",
      })
    } catch (err) {
      pyTamperedFailed = true
      const out = JSON.parse(err.stdout)
      assert.equal(out.ok, false)
      assert.equal(out.dimensions.payload_integrity, "DIGEST_MISMATCH")
    }
    assert.equal(pyTamperedFailed, true, "Python CLI verifier must exit non-zero on 1-shot tampered bundle")

    // Verify tampered JSON fails in the browser UI verifier
    await page.getByTestId("toggle-receipt-importer-btn").click()
    await page.getByTestId("receipt-verify-textarea").fill(tamperedJson)
    await page.getByTestId("verify-imported-receipt-btn").click()
    const uiTamperReport = await page.getByTestId("imported-receipt-report").textContent()
    assert.match(uiTamperReport ?? "", /VERIFICATION FAILED/)
    assert.match(uiTamperReport ?? "", /DIGEST_MISMATCH/)

    // 8. Test Governed Copilot offline tool loop on DNA-Lang Adaptive QEC
    await page.getByText("DNA-Lang Adaptive QEC").first().click()
    await page.getByTestId("copilot-starter-explain-optimize").click()
    await page.waitForSelector('[data-testid="copilot-governed-patch"]')
    const patchText = await page.getByTestId("copilot-governed-patch").textContent()
    assert.match(patchText ?? "", /23 → 15/)
    assert.match(patchText ?? "", /UNITARY_EQUIVALENT/)

    // Apply patch to editor and then undo
    await page.getByTestId("copilot-apply-diff-btn").click()
    await page.waitForSelector('[data-testid="copilot-undo-patch-btn"]')
    await page.getByTestId("copilot-undo-patch-btn").click()

    // 9. Test 13-qubit circuit automatic handoff to Run in osiris-cli capsule modal
    const qasm13 = [
      "OPENQASM 3.0;",
      'include "stdgates.inc";',
      "qubit[13] q;",
      "bit[13] c;",
      "h q[0];",
      "cx q[0], q[12];",
      "measure q -> c;",
    ].join("\n")
    await page.getByLabel("DNA-Lang or OpenQASM 3.0 source editor").fill(qasm13)
    await page.waitForSelector('[data-testid="exceeds-browser-limit-badge"]')
    await page.getByTestId("run-in-browser-btn").click()
    await page.waitForSelector('[data-testid="run-in-cli-modal"]')

    const handoffReason = await page.getByTestId("capsule-handoff-reason").textContent()
    const sigStatus = await page.getByTestId("capsule-signature-status").textContent()
    const specCmd = await page.getByTestId("capsule-spec-command").textContent()
    assert.equal(handoffReason?.trim(), "QUBIT_COUNT_EXCEEDS_BROWSER_LIMIT")
    assert.match(sigStatus ?? "", /UNSIGNED/)
    assert.match(specCmd ?? "", /^osiris run --capsule [0-9a-f]{64}$/)
    await page.getByTestId("close-cli-modal-btn").click()

    // 10. Mobile viewport (375x812) accessible navigation dialog & Escape-to-close
    await page.setViewportSize({ width: 375, height: 812 })
    const menuBtn = page.locator('button[aria-controls="site-menu"]')
    await menuBtn.click()
    await page.waitForSelector('#site-menu[role="dialog"]')
    await page.keyboard.press("Escape")
    await page.waitForSelector('#site-menu[role="dialog"]', { state: "detached" })

    await browser.close()
    console.log(
      JSON.stringify(
        {
          ok: true,
          offlineBellCounts: { "00": 494, "11": 530 },
          sourceSha256: sourceSha,
          qasmSha256: qasmSha,
          legacyV1OutputSha256: outShaV1,
          v2OutputSha256: outShaV2,
          v2ReceiptSha256: rcptShaV2,
          tamperDetectedInTsPythonAndBrowser: true,
          copilotGovernedPatchAndUndoVerified: true,
          cli13QCapsuleHandoffVerified: true,
          mobileDialogVerified: true,
        },
        null,
        2,
      ),
    )
  } finally {
    server.kill("SIGTERM")
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

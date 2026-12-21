/**
 * Opt-in, operator-present qualification of the real workbench.
 * No unattended submission. Use only after explicit authorization.
 * Start from the repo root with Node 24 and the pinned Playwright install.
 */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline/promises"
import { stdin, stdout } from "node:process"

const base=process.env.QAL_ACCEPTANCE_ORIGIN ?? ""
const approved=process.env.QAL_ACCEPTANCE_TRIAL
if (!stdin.isTTY || !stdout.isTTY || process.argv.length !== 2 ||
    approved !== "BLUEQUBIT-CPU-4096-ONCE" || base !== "https://www.quantumagentlab.com") {
  console.error("DISABLED. Requires an approved production origin, explicit one-run trial and an operator terminal.")
  process.exit(2)
}
let browser, prompt, stage="startup"
function requireTrue(ok) {
  if (!ok) throw new Error("Acceptance condition unmet")
}
try {
  const {chromium}=await import("@playwright/test")
  const {verifyReceiptText}=await import("../lib/bluequbit/receipt.ts")
  const {prepareCircuit}=await import("../lib/bluequbit/circuit.ts")
  const workbench=readFileSync(new URL("../components/workbench/osiris-ide-workbench.tsx",import.meta.url),"utf8")
  const start=workbench.indexOf("organism BlueQubitCheck {")
  requireTrue(start>0)
  const expected=prepareCircuit(workbench.slice(start,workbench.indexOf(String.fromCharCode(96),start)))
  browser=await chromium.launch({headless:false})
  const context=await browser.newContext({acceptDownloads:true,viewport:{width:1440,height:920}})
  const page=await context.newPage()
  await page.goto(base+"/")
  prompt=createInterface({input:stdin,output:stdout})
  stage="account"
  console.log("In the browser sign in to a dedicated test workspace with no previous CPU runs. Open BlueQubit CPU. Enter a fresh key only in the protected form. Test connection, then leave the panel open. Do not enter a key here.")
  requireTrue(await prompt.question("After connection verification type READY or press Enter to stop. ")==="READY")
  requireTrue(new URL(page.url()).origin===base)
  const panel=page.getByRole("dialog",{name:"BlueQubit Cloud"})
  await panel.getByText("Connection verified",{exact:true}).waitFor()
  await panel.getByText("Your first preview will appear here.",{exact:true}).waitFor()
  stage="preview"
  await panel.getByRole("button",{name:"Load 3-qubit example"}).click()
  const section=panel.getByRole("region",{name:"Preview current circuit"})
  await section.getByText(expected.sourceSha256.slice(0,12),{exact:true}).waitFor()
  await section.getByText("3 qubits · 4,096 shots · Ideal CPU",{exact:true}).waitFor()
  requireTrue(await prompt.question("Send this compiled example for an estimate? Type ESTIMATE to authorize. ")==="ESTIMATE")
  await section.getByRole("button",{name:"Preview cost"}).click()
  const card=panel.getByRole("article")
  await card.getByText(expected.sourceSha256,{exact:true}).waitFor()
  const approve=card.getByRole("button",{name:"Approve one run"})
  await approve.waitFor({timeout:180000})
  requireTrue(await approve.isEnabled())
  await card.getByText(/Budget \$0\.00/).waitFor()
  stage="operator approval and provider response"
  console.log("Confirm this is your personal CPU account and a zero-dollar estimate. Approve one run in the IDE only if authorized. This test will never click approval, retry or submit another run.")
  await card.getByText("Cloud job completed",{exact:true}).waitFor({timeout:600000})
  const providerId=(await card.locator("code").innerText()).trim()
  requireTrue(/^[a-zA-Z0-9._:-]{1,160}$/.test(providerId))
  stage="reload"
  await page.reload()
  await page.getByTestId("bluequbit-cloud").click()
  await card.getByText("Cloud job completed",{exact:true}).waitFor()
  requireTrue((await card.locator("code").innerText()).trim()===providerId)
  requireTrue(await panel.getByRole("combobox").locator("option").count()===1)
  stage="receipt"
  await card.getByRole("button",{name:"Check receipt and agreement"}).click()
  const pending=page.waitForEvent("download")
  await card.getByRole("button",{name:"Download receipt"}).click()
  const download=await pending
  const chunks=[]
  let size=0
  for await (const chunk of await download.createReadStream()) {
    size+=chunk.length
    requireTrue(size<=1048576)
    chunks.push(chunk)
  }
  const raw=Buffer.concat(chunks).toString("utf8")
  const python=text=>spawnSync("python3",["-B","worker/verify_bluequbit_receipt.py","-"],{
    input:text,encoding:"utf8",timeout:15000,env:{PATH:process.env.PATH}
  })
  requireTrue(verifyReceiptText(raw) && python(raw).status===0)
  const data=JSON.parse(raw)
  requireTrue(data.job.providerJobId===providerId && data.frozen.source===expected.source && data.observedShots===4096)
  const tampered=structuredClone(data)
  tampered.result.shots=4095
  const altered=JSON.stringify(tampered)
  const rejection=python(altered)
  requireTrue(!verifyReceiptText(altered) && rejection.status===1 && rejection.stdout.includes("REJECTED"))
  const counts=data.result.counts
  const forbidden=Object.entries(counts).some(([k,n])=>n!==0 && k!=="001" && k!=="111")
  const agreement=!forbidden && Math.abs((counts["001"]??0)/4096-0.5)<=Math.sqrt(Math.log(2000)/8192)
  console.log(JSON.stringify({trial:approved,time:new Date().toISOString(),origin:base,
    jobId:data.job.jobId,providerJobId:providerId,receiptSha256:data.receipt_sha256,
    shots:data.observedShots,counts,costUsd:data.result.costUsd,device:data.result.device,
    integrity:true,tamperRejected:true,agreement,hardware:false,providerAttestation:false}))
  stage="account corroboration"
  console.log("Compare the exact provider ID, CPU, tag, shot total and counts in the owning BlueQubit dashboard. Preserve this private receipt from the workbench if required.")
  requireTrue(await prompt.question("Type MATCH only after confirming the reported job. ")==="MATCH")
  console.log("Operator reports a dashboard match. No independent provider signature.")
  stage="distribution"
  requireTrue(agreement && data.agreement==="PASS")
} catch {
  console.error("NOT QUALIFIED at "+stage+". Preserve the result and reconcile any in-flight job. No automatic retry.")
  process.exitCode=1
} finally {
  prompt?.close()
  await browser?.close()
}

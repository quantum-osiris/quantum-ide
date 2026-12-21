import { test, expect } from "@playwright/test"
import { prepareCircuit } from "../../lib/bluequbit/circuit"
import { makeReceipt } from "../../lib/bluequbit/receipt"

// Guest-only. No saved auth, credential entry, network intercepts or live jobs.
test.use({ trace: "off", video: "off", screenshot: "off" })

for (const width of [390, 880, 1440]) {
  test("Guest opens BlueQubit without dispatch at " + width + "px", async ({page}) => {
    await page.setViewportSize({width, height: 880})
    let calls = 0
    page.on("request", req => {
      const url = new URL(req.url())
      if (url.pathname.startsWith("/api/bluequbit") || url.hostname.endsWith(".bluequbit.io")) calls++
    })
    await page.goto("/")
    await page.getByTestId("bluequbit-cloud").click()
    const panel = page.getByRole("dialog", {name: "BlueQubit Cloud"})
    await expect(panel).toBeVisible()
    await expect(panel.getByRole("link", {name:"Sign in"})).toBeVisible()
    await expect(panel.locator("input[type=password]")).toHaveCount(0)
    await expect(panel.getByRole("button", {name:"Approve one run"})).toHaveCount(0)
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    expect(calls).toBe(0)
  })
}

test("Phone capture opens a browser-only draft and never submits a cloud job", async ({page}) => {
  await page.setViewportSize({width:390, height:844})
  let cloudCalls = 0
  page.on("request", req => {
    if (new URL(req.url()).pathname.startsWith("/api/bluequbit")) cloudCalls++
  })
  await page.goto("/")
  await page.getByTestId("mobile-bottom-tabbar").getByRole("button",{name:"Circuits"}).click()
  const rail = page.getByRole("complementary", {name:"Starter templates and workspace files"})
  await rail.locator("summary").filter({hasText:"HORUS Capture"}).click()
  await rail.getByRole("button",{name:"Use Bell example"}).click()
  await rail.getByRole("button",{name:/^circuit$/i}).click()
  await expect(rail.getByRole("region",{name:"Draft preview"})).toContainText("organism BellPair")
  await rail.getByRole("button",{name:"Open in IDE"}).click()
  await expect(page.getByTestId("dna-code-editor")).toBeVisible()
  await expect(page.getByText("capture.dna", {exact:true}).first()).toBeVisible()
  await expect(page.getByTestId("measurement-histogram")).toBeVisible()
  expect(cloudCalls).toBe(0)
})

test("Private receipt file check rejects duplicate count keys and never uploads", async ({page}) => {
  const id="de495cb3-288c-49fe-9bbc-9db256cd3a77"
  const snapshot=prepareCircuit("organism Flip { genome { flip @ [0]; readout() @ [0]; } }")
  const receipt=makeReceipt(snapshot,{
    jobId:id,credentialVersion:id,workspaceId:id,providerJobId:"simulated-test",tag:id,
    estimatedCostUsd:0,shots:8,createdAt:"2026-12-21T00:00:00Z",
    result:{providerJobId:"simulated-test",costUsd:0,device:"cpu",submittedSha256:"a".repeat(64),
      runtimeSeconds:null,shots:8,counts:{"1":8},tag:id}
  })
  const raw=JSON.stringify(receipt)
  await page.goto("/verify")
  const box=page.locator("details#bluequbit")
  await box.locator("summary").click()
  let posts=0
  page.on("request", req => { if(req.method()==="POST" && req.postData()?.includes(id)) posts++ })
  const inspect=(text:string)=>box.locator('input[type="file"]').setInputFiles({
    name:"simulated.json",mimeType:"application/json",buffer:Buffer.from(text)
  })
  await inspect(raw)
  await expect(box.getByRole("status")).toContainText("internally consistent")
  await inspect(raw.replace('"1":8','"1":8,"1":8'))
  await expect(box.getByRole("status")).toContainText("Could not validate")
  expect(posts).toBe(0)
})

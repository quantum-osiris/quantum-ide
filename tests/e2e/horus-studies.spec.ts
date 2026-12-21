import { test, expect } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { jcsSha256Hex } from "../../lib/osiris/jcs"

for (const width of [390, 1440]) {
  test("published QPU panels and price preview · "+width, async ({page}) => {
    await page.setViewportSize({width,height:950})
    const outbound:string[]=[]
    page.on("request",r=>{
      if(r.url().includes("bluequbit.io") || r.url().includes("studies/estimate"))outbound.push(r.url())
    })
    const errors:string[]=[]
    page.on("pageerror",e=>errors.push(e.message))
    await page.goto("/horus/studies")
    await expect(page.getByRole("heading",{name:"HORUS circuit studies"})).toBeVisible()
    await expect(page.getByLabel("Published circuit").locator("option")).toHaveCount(22)
    await page.getByLabel("Published circuit").selectOption("tor_fault_y")
    await expect(page.locator('#circuits a[download][href$="tor_fault_y.qasm"]')).toHaveCount(1)
    await page.getByRole("link",{name:"Review costs"}).click()
    const cost=page.locator("#cost")
    await expect(cost).toContainText("450,560 shots")
    await expect(cost).toContainText("Submission locked")
    await expect(cost.locator('[aria-live="polite"]')).toContainText("$224.40")
    await expect.poll(async()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    if(process.env.QAL_CAPTURE_DIR) {
      await page.screenshot({path:process.env.QAL_CAPTURE_DIR+"/studies-"+width+".png",fullPage:true})
    }
    await cost.getByLabel("Repeat the published settings").check()
    await expect(cost.locator('[aria-live="polite"]')).toContainText("$15.84")
    await cost.getByLabel("Circuit set").selectOption("spreading")
    await expect(cost.locator('[aria-live="polite"]')).toContainText("$7.92")
    const file=page.waitForEvent("download")
    await cost.getByRole("button",{name:"Download plan"}).click()
    const {digest,...plan}=JSON.parse(await readFile(await (await file).path(),"utf8"))
    expect(digest).toBe(jcsSha256Hex(plan))
    expect(plan.cases).toHaveLength(11)
    expect(plan.authorization).toBeNull()
    expect(plan.dispatchAllowed).toBe(false)
    await cost.getByLabel("One higher-shot pass").check()
    await expect(cost.locator('[aria-live="polite"]')).toContainText("$22.44")
    expect(outbound).toEqual([])
    expect(errors).toEqual([])
  })
}

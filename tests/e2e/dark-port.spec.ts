import {test,expect} from "@playwright/test"
import {readFile} from "node:fs/promises"

for(const width of [390,1440]){
  test("Dark Port controls, live simulation and evidence at "+width,async({page})=>{
    await page.setViewportSize({width,height:920})
    const errors:string[]=[]
    const outbound:string[]=[]
    page.on("pageerror",e=>errors.push(e.message))
    page.on("request",r=>{if(r.url().includes("bluequbit.io"))outbound.push(r.url())})
    await page.goto("/research/dark-port")
    await expect(page.getByRole("heading",{name:"Dark Port",exact:true})).toBeVisible()
    if(process.env.QAL_CAPTURE_DIR)await page.screenshot({path:process.env.QAL_CAPTURE_DIR+"/front-"+width+".png"})
    await page.locator("#chi").focus()
    await page.keyboard.press("Home")
    await expect(page.getByText("0.0% dark pairs",{exact:true})).toBeVisible()
    await page.keyboard.press("End")
    await expect(page.getByText("75.0% dark pairs")).toBeVisible()
    const res=page.waitForResponse(r=>r.url().endsWith("/api/horus/dark-port"))
    await page.getByRole("button",{name:"Run simulation",exact:true}).click()
    expect((await res).status()).toEqual(200)
    await expect(page.locator("article [role=status]")).toContainText("replay checked")
    const file=page.waitForEvent("download")
    await page.getByRole("button",{name:"Simulation data"}).click()
    const report=JSON.parse(await readFile(await (await file).path(),"utf8"))
    expect(report.hardware).toBe(false)
    expect(report.totalShots).toBe(22000)
    expect(report.runs).toHaveLength(22)
    expect(report.statistics.win).toEqual(1)
    await page.getByRole("button",{name:/YY/}).click()
    await expect(page.getByRole("combobox",{name:"Circuit",exact:true})).toHaveValue("game_22")
    await page.getByRole("button",{name:"OpenQASM 3"}).click()
    await expect(page.locator("article pre")).toContainText("OPENQASM 3.0")
    await page.locator('article input[type="file"]').setInputFiles({name:"invalid.json",mimeType:"application/json",buffer:Buffer.from("{}")})
    await expect(page.locator("article [role=alert]")).toContainText("Import rejected")
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    expect(errors).toEqual([])
    expect(outbound).toEqual([])
  })
}

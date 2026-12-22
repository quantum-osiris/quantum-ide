import {test,expect} from "@playwright/test"
import {readFile} from "node:fs/promises"

for(const width of [390,1440]){
  test("Echo Drift controls, live simulation and evidence at "+width,async({page})=>{
    await page.setViewportSize({width,height:920})
    const errors:string[]=[]
    const outbound:string[]=[]
    page.on("pageerror",e=>errors.push(e.message))
    page.on("request",r=>{if(r.url().includes("bluequbit.io"))outbound.push(r.url())})
    await page.goto("/research/echo")
    await expect(page.getByRole("heading",{name:"Echo Drift",exact:true})).toBeVisible()
    if(process.env.QAL_CAPTURE_DIR)await page.screenshot({path:process.env.QAL_CAPTURE_DIR+"/front-"+width+".png"})
    const res=page.waitForResponse(r=>r.url().endsWith("/api/horus/echo"))
    await page.getByRole("button",{name:"Run simulation",exact:true}).click()
    expect((await res).status()).toEqual(200)
    await expect(page.locator("article [role=status]")).toContainText("replay checked")
    const file=page.waitForEvent("download")
    await page.getByRole("button",{name:"Simulation data"}).click()
    const report=JSON.parse(await readFile(await (await file).path(),"utf8"))
    expect(report.hardware).toBe(false)
    expect(report.totalShots).toBe(10000)
    expect(report.runs).toHaveLength(10)
    expect(report.statistics.mapping).toEqual([0,1,2,3])
    await expect(page.getByText("Panels agree")).toBeVisible()
    await page.getByRole("button",{name:"Inspect pi echo"}).click()
    await expect(page.getByRole("combobox",{name:"Circuit",exact:true})).toHaveValue("echo_pi")
    await page.getByRole("button",{name:"OpenQASM 3"}).click()
    await expect(page.locator("article pre")).toContainText("OPENQASM 3.0")
    await page.locator('article input[type="file"]').setInputFiles({name:"invalid.json",mimeType:"application/json",buffer:Buffer.from("{}")})
    await expect(page.locator("article [role=alert]")).toContainText("Import rejected")
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    expect(errors).toEqual([])
    expect(outbound).toEqual([])
  })
}

"use client"

import Link from "next/link"
import { Download, LockKeyhole, RefreshCw } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent } from "react"
import type { Panel, Preset, Scope, estimatePanel } from "@/lib/horus-qpu/estimate"
import catalog from "@/lib/horus-qpu/catalog.json"
import { jcsSha256Hex } from "@/lib/osiris/jcs"

type Quote = Awaited<ReturnType<typeof estimatePanel>>
const usd = (cents:number) => "$"+(cents/100).toFixed(2)
const number = (n:number) => n.toLocaleString("en-US")
const presets = [
  {id:"historical",name:"Repeat the published settings",shots:1000,trials:1,cents:72},
  {id:"single",name:"One higher-shot pass",shots:4096,trials:1,cents:204},
  {id:"qualified",name:"Five independent trials",shots:4096,trials:5,cents:204},
] as const
const panels = [
  {id:"both",name:"Both studies"},
  {id:"spreading",name:"Ising chain"},
  {id:"torus",name:"Toric code"},
] as const
const field = "w-full rounded-lg border border-slate-600 bg-slate-950 px-3 py-2.5 text-base text-slate-100 focus-visible:outline-2 focus-visible:outline-cyan-400"
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-600 px-3 py-2 text-sm font-semibold text-slate-100 hover:border-cyan-400 disabled:opacity-60"
const statuses:Record<string,string> = {
  UNAUTHORIZED:"Your session expired. Sign in and try again.",
  FORBIDDEN:"Check access to your personal workspace on the production site.",
  WAIT:"A quote is pending or just finished. Try again in a few seconds.",
  QUOTE_UNAVAILABLE:"BlueQubit could not confirm a complete estimate. Check the key and account access.",
}

export function HorusEstimate() {
  const [panel, setPanel]=useState<Panel>("both")
  const [preset, setPreset]=useState<Preset>("qualified")
  const [scope,setScope]=useState<Scope|null>(null)
  const [opening,setOpening]=useState(false)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState("")
  const [quote,setQuote]=useState<Quote|null>(null)
  const input=useRef<HTMLInputElement>(null)
  const setting=presets.find(s=>s.id===preset)!
  const items=catalog.cases.filter(c=>panel==="both" || c.study===panel)
  const jobs=items.length*setting.trials
  const total=quote?.projectedCents??jobs*setting.cents
  const single=quote?.singlePassCents??items.length*setting.cents
  function reset() {
    setQuote(null)
    setNotice("")
    if(input.current)input.current.value=""
  }
  // A session is resolved only on request. A public page view never contacts BlueQubit.
  async function open() {
    setOpening(true)
    setNotice("")
    try {
      if (location.origin!=="https://www.quantumagentlab.com") {
        setNotice("Personal estimates are available on www.quantumagentlab.com.")
        return
      }
      const r=await fetch("/api/osiris/onboarding",{cache:"no-store",redirect:"error"})
      if (r.status===401) {setNotice("Sign in to request a personal estimate.");return}
      const d=await r.json()
      if(!r.ok || !d.orgId || !d.workspaceId) throw new Error()
      setScope({orgId:d.orgId,workspaceId:d.workspaceId})
    } catch {
      setNotice("Open your personal workspace and sign in before requesting a new estimate.")
    } finally {setOpening(false)}
  }
  useEffect(()=>{
    function clear(){
      if(input.current) input.current.value=""
    }
    window.addEventListener("pagehide",clear)
    return ()=>window.removeEventListener("pagehide",clear)
  },[])
  async function refresh(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(!scope || busy || !input.current)return
    const apiKey=input.current.value.trim()
    input.current.value=""
    reset()
    setBusy(true)
    try{
      const response=await fetch("/api/horus/studies/estimate",{
        method:"POST",cache:"no-store",credentials:"same-origin",redirect:"error",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...scope,apiKey,panel,preset}),
      })
      const d=await response.json()
      if(!response.ok){setNotice(statuses[d.code]??"Unable to obtain an estimate.");return}
      const {quoteSha256,...payload}=d.quote
      if(payload.panel!==panel || payload.preset!==preset || payload.planSha256!==catalog.planSha256 ||
        payload.dispatchAllowed!==false || payload.jobs!==jobs || jcsSha256Hex(payload)!==quoteSha256)throw new Error()
      setQuote(d.quote)
      setScope(null)
      setNotice("BlueQubit returned an estimate. No job was submitted.")
    }catch{setNotice("Estimate unavailable. The reference prices below are unchanged.")}
    finally{setBusy(false)}
  }
  function download(){
    const plan={
      schema:"horus.qpu.planning.v1",planSha256:catalog.planSha256,
      dispatchAllowed:false,authorization:null,device:"quantum",physicalBackendId:null,
      panel,preset,shotsPerJob:setting.shots,trials:setting.trials,jobs,totalShots:jobs*setting.shots,
      pricing:quote??{kind:"reference",asOf:"2026-12-21",currency:"USD",singlePassCents:single,projectedCents:total},
      cases:items.map(({id,study,width,order,sourceSha256,qasmSha256,irSha256,instructionSha256})=>
        ({id,study,width,order,sourceSha256,qasmSha256,irSha256,instructionSha256})),
    }
    const url=URL.createObjectURL(new Blob([JSON.stringify({...plan,digest:jcsSha256Hex(plan)},null,2)+"\n"],{type:"application/json"}))
    const a=document.createElement("a")
    a.href=url
    a.download="horus-"+panel+"-"+preset+"-preview.json"
    a.click()
    setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  return (
    <section id="cost" aria-labelledby="cost-title" className="mx-auto max-w-6xl scroll-mt-20 px-4 pb-12 pt-10 sm:px-6 lg:px-8">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="cost-title" className="text-2xl font-semibold tracking-tight">BlueQubit cost preview</h2>
        <span className="inline-flex items-center gap-1.5 text-sm text-amber-300"><LockKeyhole size={15} aria-hidden /> Submission locked</span>
      </div>
      <div className="grid gap-6 rounded-xl border border-slate-700/70 bg-[#0d1624] p-4 sm:p-6 lg:grid-cols-[1.1fr_1fr]">
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <legend className="sr-only">Study and shot selection</legend>
          <label className="block text-sm font-medium">Circuit set
            <select className={field+" mt-2"} value={panel} onChange={e=>{reset();setPanel(e.target.value as Panel)}}>
              {panels.map(p=><option key={p.id} value={p.id}>{p.name} · {p.id==="both"?22:11} circuits</option>)}
            </select>
          </label>
          {presets.map(p=><label key={p.id} className={"flex cursor-pointer items-center gap-3 rounded-lg border p-3 "+(preset===p.id?"border-cyan-400/70 bg-cyan-400/5":"border-slate-700")}>
            <input type="radio" name="sampling" checked={preset===p.id} onChange={()=>{reset();setPreset(p.id)}} className="accent-cyan-300"/>
            <span className="grow text-sm"><span className="font-medium">{p.name}</span><span className="mt-0.5 block text-xs text-slate-400">{number(p.shots)} shots × {p.trials} {p.trials===1?"trial":"trials"}</span></span>
            <span className="font-mono text-sm">{usd(p.cents*p.trials*items.length)}</span>
          </label>)}
          <p className="text-xs leading-5 text-slate-400">Reference prices for one pass on 21 December 2026 were $0.72 per circuit at 1,000 shots and $2.04 at 4,096 shots. Five trials are a projection at the single-pass rate.</p>
        </fieldset>
        <div className="min-w-0 lg:border-l lg:border-slate-700 lg:pl-6">
          <div aria-live="polite">
            <div className="text-sm text-slate-300">{quote?"Personal estimate":"Reference estimate"}{setting.trials===5?" · projected total":""}</div>
            <div className="my-2 font-mono text-4xl tracking-tight text-cyan-300">{usd(total)} <span className="text-base">USD</span></div>
            <div className="text-sm text-slate-300">{jobs} jobs · {number(jobs*setting.shots)} shots · {usd(single)} per pass</div>
            {quote && <p className="mt-2 break-words text-xs text-slate-400">Checked {new Date(quote.checkedAt).toUTCString()}. {quote.providerWarnings?"BlueQubit returned an advisory. ":""}Final charges may vary.</p>}
          </div>
          <p className="mt-5 text-sm leading-6 text-slate-300">Hardware admission requires a named processor, routing telemetry, at least 4,096 shots and five independent trials. The BlueQubit estimate identifies only the device class <code>quantum</code>. A new budget and signed approval are required before execution.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            {!scope && <button type="button" disabled={opening} onClick={open} className={button+" bg-cyan-400/10"}><RefreshCw aria-hidden size={15}/>{opening?"Checking access…":"Get personal estimate"}</button>}
            <button type="button" disabled={busy} onClick={download} className={button}><Download aria-hidden size={15}/>Download plan</button>
          </div>
          {scope && <form onSubmit={refresh} autoComplete="off" className="mt-4 space-y-3">
            <label className="block text-sm font-medium">One-time BlueQubit API key
              <input type="password" ref={input} minLength={8} maxLength={4096} required autoComplete="off" disabled={busy} className={field+" mt-2"} />
            </label>
            <p className="text-xs leading-5 text-slate-300">This request sends your key and the selected published circuits through Quantum Agent Lab to BlueQubit for pricing only. The key is cleared on request and never saved to the vault. Your organization key is excluded.</p>
            <div className="flex flex-wrap gap-2">
              <button disabled={busy} className={button+" bg-cyan-400/10"}>{busy?"Estimating…":"Request price only"}</button>
              <button disabled={busy} type="button" className={button} onClick={()=>{reset();setScope(null)}}>Cancel</button>
            </div>
          </form>}
          <div role="status" className="mt-3 text-sm text-cyan-200">{notice}</div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm text-cyan-300">
            {!scope && <Link className="hover:underline" href="/auth?next=%2Fhorus%2Fstudies">Sign in</Link>}
            <Link className="hover:underline" href="/ide-platform/integrations">Personal CPU account settings</Link>
          </div>
        </div>
      </div>
    </section>
  )
}

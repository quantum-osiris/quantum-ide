"use client"

import Link from "next/link"
import { useState } from "react"
import { ArrowLeft, ArrowUpRight, ChevronDown, Download, Play, RotateCcw, Upload } from "lucide-react"
import { parseJsonStrict } from "@/lib/osiris/jcs"
import { verifySimulation, type Report } from "@/lib/dark-port/run"
import { readPilot } from "@/lib/dark-port/pilot"
import { programs } from "@/lib/dark-port/programs"
import noise from "@/public/dark-port/noise.json"
import { Interferometer } from "./interferometer"
import s from "./dark.module.css"

const pct=(p:number,d=1)=>(100*p).toFixed(d)+"%"
const phases=["0","π/5","2π/5","3π/5","4π/5","π"]
const ideal=phases.map((_,i)=>.75*Math.sin(i*Math.PI/10)**2)
const ops=["ZI","IZ","ZZ","IX","XI","XX","ZX","XZ","YY"]
const q="dna::}{::lang"
const n=(v:number)=>v.toLocaleString("en-US")
function download(name:string,content:string){
  const url=URL.createObjectURL(new Blob([content],{type:"application/octet-stream"}))
  const a=document.createElement("a")
  a.href=url
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1500)
}

export function DarkPort() {
  const [step,setStep]=useState(5)
  const [run,setRun]=useState<Report|null>(null)
  const [pilot,setPilot]=useState<ReturnType<typeof readPilot>|null>(null)
  const [mode,setMode]=useState<"simulation"|"pilot">("simulation")
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [selected,setSelected]=useState("scan_5")
  const [kind,setKind]=useState<"dna"|"qasm">("dna")
  const [cell,setCell]=useState(8)
  const [point,setPoint]=useState(4)
  const data=mode==="pilot"?pilot:run
  const result=data?.statistics
  const series=result?.scan[step]
  const subject=programs.cases.find(p=>p.id===selected)!
  const histogram=mode==="pilot"?pilot?.counts[selected]:run?.runs.find(v=>v.id===selected)?.counts
  const label=mode==="pilot"?"Imported pilot · unverified":run?"Simulation · replay checked":"Ideal prediction"
  const modeled=noise.points[point]
  const failed=result && !Object.values(result.checks).every(Boolean)

  async function execute(){
    setBusy(true)
    setError("")
    try {
      const res=await fetch("/api/horus/dark-port",{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
        headers:{"X-Horus-Experiment":"dark-port-v1"},signal:AbortSignal.timeout(25000)})
      if(!res.ok)throw Error()
      const report=verifySimulation(parseJsonStrict(await res.text()) as Report)
      setRun(report)
      setMode("simulation")
    }catch{setError("Could not verify a new simulation. Reload to check for a newer circuit set.")}
    finally{setBusy(false)}
  }
  async function load(file?:File){
    if(!file)return
    setBusy(true)
    setError("")
    try{
      if(file.size>65536)throw Error()
      const parsed=readPilot(await file.text())
      setPilot(parsed)
      setMode("pilot")
    }catch{setError("Import rejected. Use a matching Dark Port personal counts file with 1,000 shots per setting.")}
    finally{setBusy(false)}
  }

  return <article className={s.lab}>
    <div className={s.wrap}>
      <div className={s.nav}>
        <Link href="/research"><ArrowLeft size={15}/> Research lab</Link>
        <span>HORUS &nbsp; / &nbsp; EXPERIMENT 01</span>
        <Link href="/research/calibration">02 · Wire Check <ArrowUpRight size={14}/></Link>
      </div>
      <div className={s.hero}>
        <div>
          <div className={s.key}>Two-particle interference</div>
          <h1>Dark Port</h1>
          <p className={s.lead}>Can two particles light an exit that neither can reach alone?</p>
          <p>Four paths cancel at three outputs. Give the particles a phase shift only when they meet, and the dark ports light up in pairs.</p>
          <button className={s.primary} disabled={busy} onClick={execute}>
            {run?<RotateCcw size={17}/>:<Play fill="currentColor" size={16}/>}
            {busy?"Checking circuits…":run?"Run simulation again":"Run simulation"}
          </button>
          <p className={s.note}>22 circuits · 1,000 shots each · Free site simulator</p>
        </div>
        <figure className={s.instrument}>
          <div className={s.line}><span className={s.key}>Ideal model</span><span>Matched exits &nbsp; A · B</span></div>
          <Interferometer pair={ideal[step]}/>
          <div className={s.line}>
            <label htmlFor="chi">Contact phase &nbsp; χ = {phases[step]}</label>
            <strong>{pct(ideal[step])} dark pairs</strong>
          </div>
          <input type="range" min="0" max="5" step="1" id="chi" value={step} aria-valuetext={phases[step]} onChange={e=>setStep(Number(e.target.value))}/>
          <div className={s.phases}>{phases.map((v,i)=><button key={v} aria-pressed={i===step} onClick={()=>setStep(i)}>{v}</button>)}</div>
        </figure>
      </div>
      <section className={s.tray} aria-label="Experiment data">
        <div role="status" aria-live="polite">
          <b>{label}</b>
          <div className={s.note}>{data? "22,000 shots · SHA-256 "+data.sha256.slice(0,14)+"…":"Adjust χ or execute all 22 circuits on this site."}</div>
        </div>
        <div className={s.tools}>
          {run && pilot && <button onClick={()=>setMode(mode==="pilot"?"simulation":"pilot")}>Show {mode==="pilot"?"simulation":"pilot"}</button>}
          {run && <button onClick={()=>download("dark-port-simulation.json",JSON.stringify(run,null,2))}><Download size={15}/> Simulation data</button>}
          <label><Upload size={15}/> Import pilot
            <input className="sr-only" type="file" accept=".json" disabled={busy} onChange={e=>{load(e.target.files?.[0]);e.target.value=""}}/>
          </label>
        </div>
        {error && <div role="alert" className={s.alert}>{error}</div>}
        {failed && <div role="alert" className={s.alert}>A reference check failed. Keep every count and inspect the controls before interpreting the scores.</div>}
      </section>
      {mode==="pilot" && <p className={s.note}>Personal BlueQubit counts loaded in this browser. No upload. The digest checks file integrity only. Processor identity, routing and origin remain unverified.</p>}
      <div className={s.section}>
        <div className={s.key}>01 &nbsp; / &nbsp; Transport</div>
        <h2>Watch the dark ports open</h2>
        <p>Each particle uses two qubits to encode four paths. At zero contact phase both leave at port 3. At π, the ideal pair has a 75% chance of leaving together through port 0, 1 or 2. Count every shot, including split pairs.</p>
        <div className={s.grid}>
          <div className={s.card}>
            <div className={s.line}><h3>Dark-pair probability</h3><span>χ = {phases[step]}</span></div>
            <div className={s.legend}><span>Ideal</span>{result && <b>{label}</b>}</div>
            <div className={s.bars}>{phases.map((v,i)=>{
              const p=result?.scan[i].pair??ideal[i]
              return <button key={v} aria-label={"Phase "+v+", "+pct(p)} aria-pressed={step===i} onClick={()=>setStep(i)}>
                <span>{pct(p)}</span>
                <span className={s.track}>
                  <span style={{height:pct(p,4),background:result?"#62efcf":"#8caaff"}}/>
                  <i style={{bottom:pct(ideal[i],4)}}/>
                </span>
                <span>{v}</span>
              </button>
            })}</div>
            <div className={s.line}><span>Split pairs at {phases[step]}</span><b>{series?n(Math.round(series.split*1000))+" / 1,000":"0% ideal"}</b></div>
          </div>
          <div className={s.card}>
            <h3>Are they still coherent?</h3>
            <p>Identical exit labels can also come from a classical mixture. Measure again in the complementary X basis, then deliberately scramble the phase.</p>
            <Meter name="Matched ports at π" value={result?.scan[5].equal??1}/>
            <Meter name="X match after correction" value={result?.xEqual??1}/>
            <Meter name="X match after scrambling" value={result?.mixedEqual??.25} alt/>
            <div className={s.line}><span>Two-basis score</span><b>{pct(result?.fidelityLower??1)}</b></div>
          </div>
        </div>
      </div>
      <section className={s.section}>
        <div className={s.key}>02 &nbsp; / &nbsp; Quantum strategy</div>
        <h2>The impossible square</h2>
        <p>Alice gets a row. Bob gets a column. They must agree at the intersection without communicating. Alice’s rows have even parity. Bob’s first two columns have even parity and the last has odd parity. No fixed table satisfies both rules.</p>
        <div className={s.grid}>
          <div className={s.card}>
            <div className={s.line}><h3>Nine intersections</h3><span>{result?"Win rate":"Ideal win rate"}</span></div>
            <div className={s.square}>{ops.map((op,i)=><button key={op} aria-pressed={cell===i} onClick={()=>{setCell(i);setSelected("game_"+Math.floor(i/3)+(i%3))}}>
              <strong>{op}</strong><span>{pct(result?.game[i]??1)}</span>
            </button>)}</div>
            <div className={s.line}>Row {Math.floor(cell/3)+1} · Column {cell%3+1}<a href="#source" onClick={()=>setSelected("game_"+Math.floor(cell/3)+(cell%3))}>See circuit <ChevronDown size={14}/></a></div>
          </div>
          <div className={s.card}>
            <h3>Where does the strategy break?</h3>
            <Meter name={label} value={result?.win??1}/>
            <Meter name="Classical limit · 8/9" value={8/9} alt/>
            <Meter name="Illustrative noise model" value={modeled.win}/>
            <label className={s.field}>Two-qubit noise / readout error
              <select value={point} onChange={e=>setPoint(Number(e.target.value))}>
                {noise.points.map((v,i)=><option key={i} value={i}>{pct(v.p2)} / {pct(v.readout)}</option>)}
              </select>
            </label>
            <p className={s.note}>The model replaces each gate’s two-qubit state with a maximally mixed state at the selected rate, then independently flips readout bits. No device calibration is assumed.</p>
          </div>
        </div>
        <p className={s.note}>The 8/9 limit applies to uniform questions and separated players. These circuits implement both players on one register. The score benchmarks the strategy. This setup cannot rule out communication between players.</p>
      </section>
      <section className={s.section} id="source">
        <div className={s.key}>03 &nbsp; / &nbsp; Reproduction</div>
        <h2>Inspect the experiment</h2>
        <div className={s.grid}>
          <div className={s.card}>
            <label className={s.field}>Circuit
              <select value={selected} onChange={e=>setSelected(e.target.value)}>{programs.cases.map(c=><option key={c.id}>{c.id}</option>)}</select>
            </label>
            <div className={s.tools}>
              <button aria-pressed={kind==="dna"} onClick={()=>setKind("dna")}>{q}</button>
              <button aria-pressed={kind==="qasm"} onClick={()=>setKind("qasm")}>OpenQASM 3</button>
              <button onClick={()=>download(selected+"."+kind,subject[kind])} aria-label="Download source"><Download size={16}/></button>
            </div>
            <pre tabIndex={0}>{subject[kind]}</pre>
            <div className={s.line}><span>Depth {subject.depth} · {subject.twoQubit} two-qubit gates</span><a href="/dark-port/programs.json" download>All sources <Download size={14}/></a></div>
          </div>
          <div className={s.card}>
            <div className={s.line}><h3>{selected}</h3><span>q₃ q₂ q₁ q₀</span></div>
            <div className={s.outcomes}>
              <table><thead><tr><th>Word</th><th>Ideal</th><th>{histogram?"Counts":"Unrun"}</th></tr></thead>
              <tbody>{Array.from({length:16},(_,i)=>i.toString(2).padStart(4,"0")).map(word=>{
                const p=(subject.oracle as Partial<Record<string,number>>)[word]??0
                if(!p && !histogram?.[word])return null
                return <tr key={word}><td>{word}</td><td>{pct(p,2)}</td><td>{histogram?n(histogram[word]??0):"—"}</td></tr>
              })}</tbody></table>
            </div>
            <p className={s.note}>The low two bits belong to A. The asymmetric wire control expects 1011 and the open interferometer expects 0000. Zero-count words with zero predicted probability are hidden.</p>
            {result && <div className={s.line}><span>Wire {pct(result.wire)}</span><span>Open {pct(result.open)}</span><b>{failed?"Check controls":"Controls passed"}</b></div>}
          </div>
        </div>
        <details><summary>Methods, uncertainty and limits</summary>
          <p>Two distinguishable four-level systems undergo Walsh transforms, alternating path phases, a contact phase exp(iχ) on equal paths and a final Walsh transform. The ideal dark-pair probability is ¾ sin²(χ/2). A local CZ on A corrects the π output before the X and Mermin–Peres readouts. The first Pauli in each cell acts on the low qubit. Four equally weighted Z masks form the scrambled control.</p>
          <p>With identical preparation and trusted readout, the two-basis score P(match Z) + P(match X) − 1 bounds fidelity to a four-dimensional maximally entangled state from below. A score above 75% is relevant to Schmidt number four only under those assumptions. Preparation drift and faulty correction can invalidate that inference.</p>
          {result && <p>One-sided simultaneous 95% lower limits under independent sampling are {pct(result.fidelityLower95,2)} for the fidelity witness and {pct(result.winLower95,2)} for game success. These Hoeffding limits cover sampling error only.</p>}
          <p>The simulation endpoint executes the 22 compiled programs. The browser repeats all 22 from the returned seed and checks the RFC 8785 SHA-256 digest. No physical hardware is invoked here. A separate personal pilot can be imported locally. Its results cannot earn the site’s verified hardware label.</p>
          <p>BlueQubit estimated $15.84 for 22 × 1,000 shots on 21 December 2026. The provider supplied only the device class quantum. Charges can vary. No payment or submission is possible on this page.</p>
          <p>Compiled with {q} 0.5 · {programs.compiler.slice(0,12)}. Plan SHA-256 <code>{programs.planSha256}</code></p>
          <div className={s.line}><a href="/dark-port/noise.json" download>Noise model data <Download size={14}/></a><Link href="/horus/studies">Earlier HORUS studies <ArrowUpRight size={14}/></Link></div>
        </details>
      </section>
    </div>
  </article>
}

function Meter({name,value,alt}:{name:string;value:number;alt?:boolean}) {
  return <div className={s.meter}>
    <div className={s.line}><span>{name}</span><b>{pct(value,2)}</b></div>
    <div><span style={{width:pct(Math.max(0,Math.min(1,value)),4),background:alt?"#b1a4ff":"#65efd0"}}/></div>
  </div>
}

"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowLeft, ArrowUpRight, Download, Play, Upload } from "lucide-react"
import { parseJsonStrict } from "@/lib/osiris/jcs"
import { verifySimulation, type Report } from "@/lib/calibration/run"
import { readPilot } from "@/lib/calibration/pilot"
import { programs } from "@/lib/calibration/programs"
import s from "../dark-port/dark.module.css"
import styles from "./readout.module.css"

type Histogram = Record<string, number>
type Stats = Report["statistics"]
const words = ["1000", "0100", "0010", "0001"]
const pct = (v:number) => (100*v).toFixed(1)+"%"
const pp = (v:number) => (v>0 ? "+" : "")+v.toFixed(1)+" pp"
const ideal = {nullDark:0, piDark:.75, nullStay:1, piMatch:1, liftPP:75}

function download(report: Report) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)], {type:"application/json"}))
  const a = document.createElement("a")
  a.href = url
  a.download = "experiment-02-simulation.json"
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1500)
}

function Readout({counts,stats}:{counts?:Record<string,Histogram>,stats?:Stats}) {
  return <div className={s.instrument}>
    <div className={s.line}><strong>Single-bit readout</strong><span>{counts?"Raw counts":"Expected counts"}</span></div>
    <table className={styles.matrix}>
      <caption className="sr-only">One-bit words in the reported order, out of 1,000 shots per preparation</caption>
      <thead><tr><th scope="col">Input</th>{words.map(w=><th scope="col" key={w}>{w}</th>)}</tr></thead>
      <tbody>{[0,1,2,3].map(i=><tr key={i}>
        <th scope="row">X q{i}</th>
        {words.map((word,j)=>{
          const hits = counts ? counts["probe_q"+i][word]??0 : (i===3-j ? 1000 : 0)
          return <td key={word} style={{backgroundColor:"rgba(101,239,208,"+(.045+.82*hits/1000)+")",
            color:hits>=500?"#041917":"#cfdeef"}}>{hits}</td>
        })}
      </tr>)}</tbody>
    </table>
    <div className={s.line}>
      <span>Declared order <code>q3 q2 q1 q0</code></span>
      {stats && (stats.mapping
        ? <strong>{stats.mapping.join("")==="0123"?"Order agrees":"Order differs"}</strong>
        : <span className={styles.warn}>Mapping withheld</span>)}
    </div>
    <p className={s.note}>Each row flips one qubit. The highlighted cells show where a single 1 appears. All other words still count toward the 1,000 shots.</p>
  </div>
}

function Echo({title,values}:{title:string,values:Stats["raw"]}) {
  const bars = [
    {name:"Phase 0",value:values.nullDark},
    {name:"Phase π",value:values.piDark},
  ]
  return <div className={s.card}>
    <div className={s.line}><h3>{title}</h3><b>{pp(values.liftPP)}</b></div>
    {bars.map(({name,value})=><div key={name} className={s.meter}>
      <div className={s.line}><span>{name}</span><b>{pct(value)}</b></div>
      <div><span style={{width:pct(value),background:"var(--mint)"}} /></div>
    </div>)}
    <div className={s.line}><span>1111 at phase 0</span><span>{pct(values.nullStay)}</span></div>
    <div className={s.line}><span>Matching halves at π</span><span>{pct(values.piMatch)}</span></div>
  </div>
}

export function Calibration() {
  const [run,setRun]=useState<Report|null>(null)
  const [pilot,setPilot]=useState<ReturnType<typeof readPilot>|null>(null)
  const [personal,setPersonal]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [selected,setSelected]=useState("echo_null")
  const [kind,setKind]=useState<"dna"|"qasm">("dna")
  const subject=programs.cases.find(p=>p.id===selected)!
  const oracle:Partial<Record<string,number>>=subject.oracle
  const stats=(personal?pilot:run)?.statistics
  const counts:Record<string,Histogram>|undefined = personal ? pilot?.counts :
    run ? Object.fromEntries(run.runs.map(row=>[row.id,row.counts])) : undefined
  const label=personal?"Imported pilot · unverified":run?"Simulation · replay checked":"Ideal prediction"
  async function execute(){
    setBusy(true)
    setError("")
    try {
      const res=await fetch("/api/horus/calibration",{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
        headers:{"X-Horus-Experiment":"calibration-v1"},signal:AbortSignal.timeout(25000)})
      if(!res.ok)throw Error()
      setRun(verifySimulation(parseJsonStrict(await res.text()) as Report))
      setPersonal(false)
    }catch{setError("Could not verify a new simulation. Reload to check for an updated plan.")}
    finally{setBusy(false)}
  }
  async function load(file?:File){
    if(!file)return
    setBusy(true)
    setError("")
    try{
      if(file.size>65536)throw Error()
      setPilot(readPilot(await file.text()))
      setPersonal(true)
    }catch{setError("Import rejected. Use an Experiment 02 personal counts file with 1,000 shots for each of the six circuits.")}
    finally{setBusy(false)}
  }
  return <article className={s.lab}>
    <div className={s.wrap}>
      <nav className={s.nav}>
        <Link href="/research"><ArrowLeft size={15}/> Research lab</Link>
        <Link href="/research/dark-port">01 · Dark Port <ArrowUpRight size={14}/></Link>
        <Link href="/research/echo">03 · Echo Drift <ArrowUpRight size={14}/></Link>
      </nav>
      <div className={s.hero}>
        <div>
          <div className={s.key}>HORUS &nbsp; / &nbsp; Experiment 02</div>
          <h1>Wire Check</h1>
          <p className={s.lead}>Which bit belongs to which qubit?</p>
          <p>Trace four individual flips through the readout. Then test whether the Dark Port signal survives when both phases use the same sequence of gates.</p>
          <button className={s.primary} disabled={busy} onClick={execute}><Play fill="currentColor" size={17}/>{busy?"Checking…":"Run simulation"}</button>
          <p className={s.note}>Free · 6 circuits × 1,000 shots · No hardware charges</p>
        </div>
        <Readout counts={counts} stats={stats}/>
      </div>
      <div className={s.tray}>
        <div role="status"><b>{label}</b>
          <div className={s.note}>{stats?"6,000 shots · All outcomes retained":"No shots collected"} · Imports stay in this browser</div>
        </div>
        <div className={s.tools}>
          {run && pilot && <button disabled={busy} onClick={()=>setPersonal(!personal)}>Show {personal?"simulation":"pilot"}</button>}
          {run && <button onClick={()=>download(run)}><Download size={15}/> Simulation data</button>}
          <label><Upload size={15}/> Import pilot
            <input className="sr-only" type="file" accept=".json" disabled={busy} onChange={e=>{load(e.target.files?.[0]);e.target.value=""}}/>
          </label>
        </div>
        {error && <span className={s.alert} role="alert">{error}</span>}
      </div>
      <section className={s.section}>
        <div className={s.key}>01 &nbsp; / &nbsp; Four probes</div>
        <h2>Test the bit order</h2>
        <p>Each probe must put a single 1 in a distinct position at least 900 times. The two echoes have no say in the assignment.</p>
        <div className={s.outcomes}>
          <table>
            <thead><tr><th>Flip</th><th>Expected</th><th>Top word</th><th>Hits</th><th>≥90%</th></tr></thead>
            <tbody>{[0,1,2,3].map(i=>{
              const p=stats?.probes[i]
              return <tr key={i}><td>q{i}</td><td>{words[3-i]}</td><td>{p?.word??"—"}</td>
                <td>{p?.hits??"—"}</td><td>{p?(p.pass?"Pass":"Fail"):"—"}</td></tr>
            })}</tbody>
          </table>
        </div>
        {stats && (stats.mapping
          ? <p>Candidate order for q3 q2 q1 q0 uses raw positions <code>{stats.mapping.join(" ")}</code>, counting from 0 at the left. This applies only to this set of probes.</p>
          : <p><span className={styles.warn}>No assignment passed the four-probe rule.</span> Only raw echo results are shown.</p>)}
      </section>
      <section className={s.section}>
        <div className={s.key}>02 &nbsp; / &nbsp; Matched echoes</div>
        <h2>Measure the change in dark pairs</h2>
        <p>Count 0000, 0101 and 1010 out of every 1,000 shots. Subtract the phase 0 fraction from the phase π fraction. The ideal change is +75 percentage points.</p>
        <div className={s.grid}>
          <Echo title="Ideal" values={ideal}/>
          {stats ? <Echo title={personal?"Pilot · raw":"Simulation · raw"} values={stats.raw}/>
            : <div className={s.card}><h3>Awaiting counts</h3><p>Run the simulation or import a pilot to compare the two endpoints with the ideal predictions.</p></div>}
          {personal && run && <Echo title="Simulation · raw" values={run.statistics.raw}/>}
          {stats?.mapped && <Echo title="Candidate order" values={stats.mapped}/>}
        </div>
        <p className={s.note}>Both echoes use 12 controlled-X gates and match in depth at four local optimization levels. Physical routing and depth on a provider device remain unknown. Raw results always use the returned bit strings.</p>
      </section>
      <section className={s.section}>
        <div className={s.key}>03 &nbsp; / &nbsp; Reproduction</div>
        <h2>Inspect a circuit</h2>
        <div className={s.grid}>
          <div className={s.card}>
            <label className={s.field}>Circuit
              <select value={selected} onChange={e=>setSelected(e.target.value)}>{programs.cases.map(c=><option key={c.id}>{c.id}</option>)}</select>
            </label>
            <div className={s.tools}>
              <button aria-pressed={kind==="dna"} onClick={()=>setKind("dna")}>{"dna::}{::lang"}</button>
              <button aria-pressed={kind==="qasm"} onClick={()=>setKind("qasm")}>OpenQASM 3</button>
            </div>
            <pre tabIndex={0}>{subject[kind]}</pre>
            <div className={s.line}><span>Depth {subject.depth} · {subject.twoQubit} CX</span><a href="/calibration/programs.json" download>All sources <Download size={14}/></a></div>
          </div>
          <div className={s.card}>
            <h3>{label}</h3>
            <p className={s.note}>All 16 raw words · {selected}</p>
            <div className={s.outcomes}><table>
              <thead><tr><th>Word</th><th>Ideal</th><th>Counts</th></tr></thead>
              <tbody>{Array.from({length:16},(_,i)=>{
                const word=i.toString(2).padStart(4,"0")
                return <tr key={word}><td>{word}</td><td>{pct(oracle[word]??0)}</td>
                  <td>{counts?(counts[selected][word]??0):"—"}</td></tr>
              })}</tbody>
            </table></div>
            <p className={s.note}>OpenQASM SHA-256 <code>{subject.qasmSha256}</code></p>
          </div>
        </div>
        <details><summary>Provenance and limits</summary>
          <p>Compiler <code>{programs.compiler}</code></p>
          <p>Plan SHA-256 <code>{programs.planSha256}</code></p>
          <p>Simulations run on the site and replay in your browser. Personal BlueQubit files are checked locally against the plan, program hashes and shot counts. A matching digest cannot establish who produced a file or which processor ran it. This page cannot submit paid jobs.</p>
        </details>
      </section>
    </div>
  </article>
}

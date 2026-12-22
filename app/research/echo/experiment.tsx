"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowLeft, ArrowUpRight, Download, Play, Upload } from "lucide-react"
import { parseJsonStrict } from "@/lib/osiris/jcs"
import { verifySimulation, type Report } from "@/lib/echo/run"
import { readPilot } from "@/lib/echo/pilot"
import { programs } from "@/lib/echo/programs"
import s from "../dark-port/dark.module.css"
import styles from "./echo.module.css"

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
  a.download = "experiment-03-simulation.json"
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1500)
}

function Readout({stats,inspect}:{stats?:Stats,inspect:(id:string)=>void}) {
  const echoes = programs.stages.slice(1,3).flat()
  return <div className={s.instrument}>
    <div className={s.line}><strong>Readout sequence</strong><span>{stats?"Most frequent words":"Ideal words"}</span></div>
    <div className={styles.diagram}>
      <span>Flip</span><span>Before</span><span className={styles.bridge}>Echoes</span><span>After</span>
      {echoes.map((id,i)=><button key={id} className={styles.echo} style={{gridColumn:3+i}}
        aria-label={id==="echo_null"?"Inspect zero echo":"Inspect pi echo"} onClick={()=>inspect(id)}>
        {id==="echo_null"?"0":"π"}<small>{stats?pct(id==="echo_null"?stats.raw.nullDark:stats.raw.piDark):"12 CX"}</small>
      </button>)}
      {[0,1,2,3].map(i=><div key={i} className={styles.row}>
        <span>q{i}</span>
        {(["pre","post"] as const).map(side=>{
          const p=stats?.[side].probes[i]
          return <button key={side} className={styles.probe} data-weak={p && !p.pass}
            style={{gridColumn:side==="pre"?2:5}} onClick={()=>inspect(side+"_q"+i)}>
            {p?.word??words[3-i]}<small>{p?p.hits+" / 1000":side+"_q"+i}</small>
          </button>
        })}
      </div>)}
    </div>
    <div className={s.line}><span>Raw order <code>q3 q2 q1 q0</code></span>
      {stats ? (stats.mapping ? <strong>Panels agree</strong> : <span className={styles.warn}>Mapping withheld</span>)
        : <span>10 planned jobs</span>}
    </div>
    <p className={s.note}>Select any probe or echo to inspect its program. {stats?"Echo percentages count raw dark pairs. Amber marks probes below the single-bit criterion.":"The random draw placed phase 0 first, then π. Both echoes have 12 controlled-X gates."}</p>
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

export function EchoDrift() {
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
      const res=await fetch("/api/horus/echo",{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
        headers:{"X-Horus-Experiment":"echo-v1"},signal:AbortSignal.timeout(25000)})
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
    }catch{setError("Import rejected. Use an Experiment 03 personal counts file with 1,000 shots for each of the ten jobs.")}
    finally{setBusy(false)}
  }
  return <article className={s.lab}>
    <div className={s.wrap}>
      <nav className={s.nav}>
        <Link href="/research"><ArrowLeft size={15}/> Research lab</Link>
        <Link href="/research/calibration">02 · Wire Check <ArrowUpRight size={14}/></Link>
        <Link href="/research/reversal">04 · Bit Order <ArrowUpRight size={14}/></Link>
      </nav>
      <div className={s.hero}>
        <div>
          <div className={s.key}>HORUS &nbsp; / &nbsp; Experiment 03</div>
          <h1>Echo Drift</h1>
          <p className={s.lead}>Do the same qubits light up twice?</p>
          <p>Flip each qubit once, run two matched-depth echoes in random order, then repeat the four flips. Compare the readout on both sides of the experiment.</p>
          <button className={s.primary} disabled={busy} onClick={execute}><Play fill="currentColor" size={17}/>{busy?"Checking…":"Run simulation"}</button>
          <p className={s.note}>Free · 10 jobs × 1,000 shots · No hardware charges</p>
        </div>
        <Readout stats={stats} inspect={id=>{setSelected(id);document.getElementById("inspect-echo")?.scrollIntoView()}}/>
      </div>
      <div className={s.tray}>
        <div role="status"><b>{label}</b>
          <div className={s.note}>{stats?"10,000 shots · All outcomes retained":"No shots collected"} · Imports stay in this browser</div>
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
        <div className={s.key}>01 &nbsp; / &nbsp; Before and after</div>
        <h2>Does the readout stay consistent?</h2>
        <p>Each flip must produce a word with a single 1 at least 900 times. The four positions must be distinct, and both panels must give the same assignment. Echo counts never choose the bit order.</p>
        <div className={s.grid}>
          {(["pre","post"] as const).map(side=><div key={side} className={s.card}>
            <div className={s.line}><h3>{side==="pre"?"Before":"After"} the echoes</h3>
              {stats && (stats[side].mapping?<b>Pass</b>:<span className={styles.warn}>Fail</span>)}
            </div>
            <div className={s.outcomes}>
              <table><thead><tr><th>Flip</th><th>Ideal</th><th>Top word</th><th>Hits</th><th>Test</th></tr></thead>
              <tbody>{[0,1,2,3].map(i=>{
                const p=stats?.[side].probes[i]
                return <tr key={i}><td>q{i}</td><td>{words[3-i]}</td><td>{p?.word??"—"}</td>
                  <td>{p?.hits??"—"}</td><td>{p?(p.pass?"Pass":"Fail"):"—"}</td></tr>
              })}</tbody></table>
            </div>
          </div>)}
        </div>
        {stats && <>
          {stats.mapping ? <p>Both panels support reading q3 q2 q1 q0 from positions <code>{stats.mapping.join(" ")}</code>, counting from 0 at the left. Transfer to the echoes remains unverified.</p>
            : <p><span className={styles.warn}>{stats.status==="disagree"?"The two assignments disagree.":"At least one panel failed."}</span> Only raw echo results are shown.</p>}
          <div className={styles.changes}>{stats.driftPP.map((d,i)=><div key={i}>
            <span>q{i} · {stats.pre.probes[i].word}</span><strong>{pp(d)}</strong>
          </div>)}</div>
          <p className={s.note}>Change in the frequency of each initial top word, after minus before, in percentage points. A single block cannot separate drift from sampling variation.</p>
        </>}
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
      <section id="inspect-echo" className={s.section}>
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
            <div className={s.line}><span>Depth {subject.depth} · {subject.twoQubit} CX</span><a href="/echo/programs.json" download>All sources <Download size={14}/></a></div>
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
          <p>One 32-byte random draw fixed the phase order before collection. The low bit of the first SHA-256 digest byte selected phase 0 first (0) or π first (1). The original draw in hex was <code>{programs.randomization.drawHex}</code>.</p>
          <p>The protocol waits for all four initial probes to finish before starting the first echo. Each echo finishes before the next stage starts. One randomized pair cannot establish repeatability. The import checks counts only. Execution timing requires the separate job records.</p>
          <p>Compiler <code>{programs.compiler}</code></p>
          <p>Plan SHA-256 <code>{programs.planSha256}</code></p>
          <p>Simulations run on the site and replay in your browser. Personal BlueQubit files are checked locally against the plan, program hashes and shot counts. A matching digest cannot establish who produced a file or which processor ran it. This page cannot submit paid jobs.</p>
        </details>
      </section>
    </div>
  </article>
}

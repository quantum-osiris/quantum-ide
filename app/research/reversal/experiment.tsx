"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowLeft, ArrowUpRight, Download, Play, Upload } from "lucide-react"
import { parseJsonStrict } from "@/lib/osiris/jcs"
import { verifySimulation, type Report } from "@/lib/reversal/run"
import { readPilot } from "@/lib/reversal/pilot"
import { programs } from "@/lib/reversal/programs"
import s from "../dark-port/dark.module.css"
import styles from "./reversal.module.css"

type Histogram = Record<string, number>
type Stats = Report["statistics"]
const words = ["1000", "0100", "0010", "0001"]
const pct = (v:number) => (100*v).toFixed(1)+"%"
const pp = (v:number) => (v>0 ? "+" : "")+v.toFixed(2)+" pp"
const ideal = {nullDark:0, piDark:.75, nullStay:1, piMatch:1, liftPP:75}

function download(report: Report) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)], {type:"application/json"}))
  const a = document.createElement("a")
  a.href = url
  a.download = "experiment-04-simulation.json"
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1500)
}

function Readout({stats}:{stats?:Stats}) {
  const [index,choose]=useState(0)
  const [side,setSide]=useState<"pre"|"post">("pre")
  const direct=words[3-index]
  const reverse=words[index]
  const test=stats?.tests[index+(side==="pre"?0:4)]
  return <div className={s.instrument}>
    <div className={s.line}><strong>Choose a flipped qubit</strong><span>{test?"Observed hits":"Two predictions"}</span></div>
    <div className={styles.selector}>
      {[0,1,2,3].map(i=><button key={i} aria-pressed={index===i} onClick={()=>choose(i)}>X q{i}</button>)}
    </div>
    <div className={styles.compare}>
      <div><span>Declared</span><b>{test?test.declaredHits+" / 1000":"q3 → q0"}</b></div>
      <div className={styles.word}>{[...direct].map((bit,i)=><span key={i} data-lit={bit==="1"}>{bit}</span>)}</div>
      <svg viewBox="0 0 400 64" role="img" aria-label="Reversing the word exchanges the outer two and inner two bit positions">
        {[0,1,2,3].map(i=><path key={i} d={`M${50+100*i},1 C${50+100*i},38 ${350-100*i},26 ${350-100*i},63`}
          fill="none" stroke={direct[i]==="1"?"#7cf2da":"#35506d"} strokeWidth={direct[i]==="1"?3:1.3}/>)}
      </svg>
      <div className={styles.word}>{[...reverse].map((bit,i)=><span key={i} data-lit={bit==="1"}>{bit}</span>)}</div>
      <div><span>Reversed</span><b>{test?test.reversedHits+" / 1000":"q0 → q3"}</b></div>
    </div>
    <div className={s.tools}>
      <button aria-pressed={side==="pre"} onClick={()=>setSide("pre")}>Before</button>
      <button aria-pressed={side==="post"} onClick={()=>setSide("post")}>After</button>
      {test && <span className={styles.value}>{pp(test.gapPP)}</span>}
    </div>
    <p className={s.note}>{test?"Difference in hit rates, reversed minus declared. All other words stay in the denominator.":"Choose a qubit to see both predictions. Run the simulation or import counts to test them."}</p>
  </div>
}

function Echo({title,values}:{title:string,values:Stats["blocks"][number]}) {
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

export function BitOrder() {
  const [run,setRun]=useState<Report|null>(null)
  const [pilot,setPilot]=useState<ReturnType<typeof readPilot>|null>(null)
  const [personal,setPersonal]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState("")
  const [selected,setSelected]=useState("b1_pi")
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
      const res=await fetch("/api/horus/reversal",{method:"POST",cache:"no-store",credentials:"omit",redirect:"error",
        headers:{"X-Horus-Experiment":"reversal-v1"},signal:AbortSignal.timeout(25000)})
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
    }catch{setError("Import rejected. Use an Experiment 04 personal counts file with 1,000 shots for each of the twelve jobs.")}
    finally{setBusy(false)}
  }
  return <article className={s.lab}>
    <div className={s.wrap}>
      <nav className={s.nav}>
        <Link href="/research"><ArrowLeft size={15}/> Research lab</Link>
        <Link href="/research/echo">03 · Echo Drift <ArrowUpRight size={14}/></Link>
      </nav>
      <div className={s.hero}>
        <div>
          <div className={s.key}>HORUS &nbsp; / &nbsp; Experiment 04</div>
          <h1>Bit Order</h1>
          <p className={s.lead}>Which end of the word is q0?</p>
          <p>Test two ways to read the same four bits. Then run two echo blocks in opposite phase orders and compare the results.</p>
          <button className={s.primary} disabled={busy} onClick={execute}><Play fill="currentColor" size={17}/>{busy?"Checking…":"Run simulation"}</button>
          <p className={s.note}>Free · 12 jobs × 1,000 shots · No hardware charges</p>
        </div>
        <Readout stats={stats}/>
      </div>
      <div className={s.tray}>
        <div role="status"><b>{label}</b>
          <div className={s.note}>{stats?"12,000 shots · All outcomes retained":"No shots collected"} · Imports stay in this browser</div>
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
        <div className={s.key}>01 &nbsp; / &nbsp; Eight readout probes</div>
        <h2>Which prediction wins?</h2>
        <p>For each probe, count the predicted word in both directions. Reversed order wins only if its hit rate exceeds the declared rate by more than 10.75 percentage points on all eight tests. The same rule applies in the opposite direction.</p>
        {stats && <div className={styles.summary}>
          <strong>{stats.direction==="reversed"?"Reversed order favored":stats.direction==="declared"?"Declared order favored":"Direction inconclusive"}</strong>
          <span className={!stats.mapping?styles.warn:undefined}>{stats.mapping?"Both panels agree":"Mapping withheld"}</span>
        </div>}
        <div className={s.grid}>
          {(["pre","post"] as const).map((side,j)=><div key={side} className={s.card}>
            <div className={s.line}><h3>{j?"After":"Before"} both blocks</h3>
              {stats && (stats[side].mapping?<b>Pass</b>:<span className={styles.warn}>Fail</span>)}
            </div>
            <div className={s.outcomes}>
              <table className={styles.results}><thead><tr><th>Flip</th><th>Declared</th><th>Reversed</th><th>Δ pp</th></tr></thead>
              <tbody>{[0,1,2,3].map(i=>{
                const t=stats?.tests[4*j+i]
                return <tr key={i}><td>q{i}</td>
                  <td>{words[3-i]}<strong>{t?.declaredHits??"—"}</strong></td>
                  <td>{words[i]}<strong>{t?.reversedHits??"—"}</strong></td>
                  <td>{t?(t.gapPP>0?"+":"")+t.gapPP.toFixed(1):"—"}</td></tr>
              })}</tbody></table>
            </div>
            <p className={s.note}>Hits per 1,000 shots appear under each predicted word.</p>
          </div>)}
        </div>
        <p>Identifying the more frequent word is only the first test. To assign wires, each of the four probes must produce a distinct single-bit word at least 900 times, and both panels must agree.</p>
        {stats && <p className={s.note}>{stats.mapping?
          "Candidate positions for q3 q2 q1 q0, counting from the left starting at 0, are "+stats.mapping.join(" ")+". Transfer to the echoes remains unverified.":
          stats.status==="disagree"?"The two panels disagree on the assignment.":"At least one panel missed the assignment criteria."} Raw words are preserved throughout.</p>}
      </section>
      <section className={s.section}>
        <div className={s.key}>02 &nbsp; / &nbsp; Matched echoes</div>
        <h2>Reverse the phase sequence</h2>
        <p>One random draw put π first in block 1. Block 2 uses the opposite order. In each block, subtract the phase 0 rate from the phase π rate. The ideal change is +75 percentage points.</p>
        <div className={styles.sequence}>
          {programs.cases.slice(4,8).map((c,i)=><button key={c.id} aria-label={"Inspect "+c.id} onClick={()=>{setSelected(c.id);document.getElementById("inspect-reversal")?.scrollIntoView()}}>
            <small>Block {i<2?1:2}</small><strong>{c.id.endsWith("pi")?"π":"0"}</strong><small>12 CX</small>
          </button>)}
        </div>
        <div className={s.grid}>
          {[0,1].map(i=><Echo key={i} title={"Block "+(i+1)+(stats?" · raw":" · ideal")} values={stats?.blocks[i]??ideal}/>)}
        </div>
        {stats && <>
          <div className={styles.summary}><strong>{personal?"Pilot":"Simulation"} · Mean change</strong><b>{pp(stats.mean.liftPP)}</b></div>
          <p className={s.note}>Block 1 minus block 2 is {pp(stats.orderGapPP)}. Each order ran once. This difference can include changes over time.</p>
          {personal && run && <p>Simulation mean {pp(run.statistics.mean.liftPP)}. Pilot minus simulation {pp(stats.mean.liftPP-run.statistics.mean.liftPP)}.</p>}
        </>}
        <p>The paired dark words are 0000, 0101 and 1010. Full reversal leaves 0000 fixed and swaps the other two. This rate cannot tell the two readout conventions apart.</p>
        <p className={s.note}>The echoes match in depth at four local optimization levels. Physical routing and depth remain unknown.</p>
      </section>
      <section id="inspect-reversal" className={s.section}>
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
            <div className={s.line}><span>Depth {subject.depth} · {subject.twoQubit} CX</span><a href="/reversal/programs.json" download>All sources <Download size={14}/></a></div>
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
          <p>The protocol waits for all four initial probes to finish before starting the first echo. Each echo finishes before the next stage starts. The opposite order is used in block 2. The same two probe panels bracket the complete sequence. The import checks counts only. Execution timing requires the separate job records.</p>
          <p>The 10.75-point margin rounds up a 95% simultaneous Hoeffding bound for eight differences. Each shot contributes +1 for the reversed word, −1 for the declared word and zero otherwise. The bound assumes independent shots and does not cover systematic device errors.</p>
          <p>Compiler <code>{programs.compiler}</code></p>
          <p>Plan SHA-256 <code>{programs.planSha256}</code></p>
          <p>Simulations run on the site and replay in your browser. Personal BlueQubit files are checked locally against the plan, program hashes and shot counts. A matching digest cannot establish who produced a file or which processor ran it. This page cannot submit paid jobs.</p>
        </details>
      </section>
    </div>
  </article>
}

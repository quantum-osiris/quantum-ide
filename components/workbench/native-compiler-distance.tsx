import { useState } from "react"
import { DISTANCE_GRID, DISTANCES, type DistanceSweep } from "@/lib/horus/native-distance"
import styles from "./native-compiler.module.css"

type Crossing = DistanceSweep["crossings"][number]
const pct = (v: number) => (100 * v).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%"
const series = [
  { color: "var(--chart-1)", marker: "M-4,0a4,4 0 1,0 8,0a4,4 0 1,0 -8,0" },
  { color: "var(--chart-3)", marker: "M0,-5L5,0L0,5L-5,0Z" },
  { color: "var(--chart-4)", marker: "M-4,-4H4V4H-4Z" },
  { color: "var(--chart-5)", marker: "M0,-5L5,4H-5Z" },
]

function crossingText(c: Crossing) {
  return `d=${c.lower} vs ${c.higher} · ≈${pct(c.estimate)} (${pct(c.left)}–${pct(c.right)}) · d=${c.higher} ` +
    (c.direction === "loss" ? "loses" : "gains") + " the advantage · " +
    (c.confirmed ? "intervals separated" : "uncertain")
}

const none = "No adjacent distances reversed order on this grid."

export function distanceSummary(report: DistanceSweep) {
  const { points, shotsPerPoint, seed, crossings } = report
  const summary = crossings.slice(0, 4).map(crossingText)
  if (crossings.length > 4) summary.push(`See distance.json for all ${crossings.length} candidates.`)
  return [
    `Stim repetition memory · d = ${DISTANCES.join(", ")} · ${shotsPerPoint} shots per point · seed ${seed}.`,
    "Physical 2Q error → logical failure rate in order of increasing distance",
    ...DISTANCE_GRID.map(p => pct(p) + " → " + points.filter(row => row.p === p).map(row => pct(row.rate)).join(" · ")),
    "Finite-distance crossings",
    ...(summary.length ? summary : [none]),
    "Curves compare this decoder and noise model. They cannot establish an asymptotic threshold.",
  ].join("\n")
}

export function DistanceResults({ report }: { report: DistanceSweep }) {
  const [focus, setFocus] = useState(0)
  const [delta, setDelta] = useState(false)
  const { points, shotsPerPoint, crossings } = report
  const byDistance = DISTANCES.map(d => points.filter(row => row.distance === d))
  const d = DISTANCES[focus]
  // Keep true zeros on a linear vertical axis, and keep all four series on
  // the same scale as the user switches between their confidence intervals.
  const ceiling = Math.ceil(Math.max(.1, ...points.map(row => row.ci[1])) * 10) / 10
  const x = (p: number) => 46 + (Math.log10(p) + 3) * 190
  const y = (r: number) => 174 - r / ceiling * 154
  return <div data-testid="native-distance-results" className={styles.sweep}>
    <h3>Logical failure rate by code distance</h3>
    <p>Each point uses {shotsPerPoint.toLocaleString()} shots and d rounds of parity checks. A failure means the decoder returned 0 for a stored 1.</p>
    <div className={styles.legend} role="group" aria-label="Show 95% intervals for one distance">
      {DISTANCES.map((distance, i) =>
        <button type="button" key={distance} aria-pressed={focus === i} onClick={() => setFocus(i)}>
          <svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden>
            <path d={series[i].marker} fill={focus === i ? "currentColor" : series[i].color} />
          </svg>
          d={distance}
        </button>)}
    </div>
    <figure>
      <svg viewBox="0 0 452 212" role="img" data-testid="native-distance-chart"
        aria-label={`Physical versus logical error for all four distances with 95% intervals for d=${d}. Numerical results follow.`}>
        {[0, ceiling / 2, ceiling].map(rate => <g key={rate}>
          <line x1="46" x2="426" y1={y(rate)} y2={y(rate)} stroke="var(--divider)" />
          <text x="38" y={y(rate) + 5} textAnchor="end">{pct(rate)}</text>
        </g>)}
        {[.001, .003, .01, .03, .1].map(p => <text key={p} x={x(p)} y="201" textAnchor="middle">{pct(p)}</text>)}
        {byDistance[focus].map(({p, ci}) => <path key={p} stroke={series[focus].color} strokeWidth="1.5"
          transform={`translate(${x(p)} 0)`} d={`M-5 ${y(ci[0])}h10 M0 ${y(ci[0])}V${y(ci[1])} M-5 ${y(ci[1])}h10`} />)}
        {/* Draw the selected series last, even when several lines coincide. */}
        {series.map((_, k) => {
          const index = (focus + 1 + k) % series.length
          const rows = byDistance[index]
          const { color, marker } = series[index]
          return <g key={index} stroke={color} strokeWidth={index === focus ? 2.5 : 1.6}>
            <polyline fill="none" points={rows.map(row => x(row.p) + "," + y(row.rate)).join(" ")} />
            {rows.map(row => <path key={row.p} d={marker} fill={index === focus ? color : "var(--well)"}
              transform={`translate(${x(row.p)} ${y(row.rate)})`}>
              <title>d={row.distance} · {pct(row.p)} physical → {pct(row.rate)} logical · {row.failures}/{shotsPerPoint}</title>
            </path>)}
          </g>
        })}
      </svg>
      <figcaption aria-live="polite">Physical 2Q error (log scale) vs logical failure rate. Bars show pointwise 95% Wilson intervals for d={d}. Select another distance to inspect its uncertainty.</figcaption>
    </figure>
    <div className={styles.plan} data-testid="native-distance-crossings">
      <h3>Finite-distance crossings</h3>
      {crossings.length ? <>
        <ul>{crossings.map(c => <li key={c.lower + "-" + c.left}>{crossingText(c)}</li>)}</ul>
        <p>Estimates interpolate on log physical error. An uncertain crossing has overlapping 95% intervals at one or both ends of its bracket.</p>
      </> : <p>{none}</p>}
      <p>These results depend on the circuit, decoder and noise model. A finite grid cannot establish an asymptotic threshold.</p>
    </div>
    <div className={styles.options} role="group" aria-label="Compare logical error">
      <button type="button" aria-pressed={!delta} onClick={() => setDelta(false)}>Error rate</button>
      <button type="button" aria-pressed={delta} onClick={() => setDelta(true)}>Change by distance</button>
    </div>
    {delta && <p>Change in percentage points from the shorter to the longer code. A negative change means fewer logical failures.</p>}
    <table className={styles.rates} data-testid="native-distance-rates">
      <caption className="sr-only">{delta ? "Change in percentage points between adjacent distances" :
        "Logical failure rates by physical 2Q error and code distance"}</caption>
      <thead><tr><th scope="col">2Q error</th>
        {DISTANCES.map((distance, i) => (!delta || i > 0) && <th key={distance} scope="col" data-focus={i === focus}>
          {delta ? DISTANCES[i-1] + " → " + distance : "d=" + distance}
        </th>)}
      </tr></thead>
      <tbody>{DISTANCE_GRID.map((p, j) => <tr key={p}>
        <th scope="row">{pct(p)}</th>
        {byDistance.map((rows, i) => {
          const { rate, delta: change } = rows[j]
          if (delta && change === null) return null
          return <td key={i} data-focus={i === focus}>{delta && change !== null ?
            (change > 0 ? "+" : "") + (change * 100).toFixed(2) : pct(rate)}</td>
        })}
      </tr>)}</tbody>
    </table>
    <details className={styles.details}>
      <summary>Failures and intervals · d={d}</summary>
      <table>
        <caption className="sr-only">Failure counts and pointwise Wilson intervals for d={d}</caption>
        <thead><tr><th scope="col">2Q error</th><th scope="col">Failures</th><th scope="col">95% interval</th></tr></thead>
        <tbody>{byDistance[focus].map(row => <tr key={row.p}>
          <th scope="row">{pct(row.p)}</th><td>{row.failures}</td><td>{pct(row.ci[0])}–<wbr />{pct(row.ci[1])}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </div>
}

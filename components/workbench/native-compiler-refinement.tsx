import { useEffect, useState } from "react"
import { DISTANCES, DISTANCE_GRID, DISTANCE_POINTS } from "@/lib/horus/native-distance"
import { refineBudget, type Refinement } from "@/lib/horus/native-refinement"
import styles from "./native-compiler.module.css"

type Pair = Refinement["pairs"][number]
const count = (n: number) => n.toLocaleString("en-US")
const pct = (p: number, digits = 2) => (p * 100).toLocaleString("en-US", { maximumFractionDigits: digits }) + "%"
const bracket = ({ left, right }: { left: number; right: number }) => pct(left, 4) + "–" + pct(right, 4)
const label = (pair: Pair) => `d=${pair.lower} vs ${pair.higher}`
const pValue = (p: number) => p <= 1e-15 ? "≤1e−15" : p < .001 ? p.toExponential(1) : String(Number(p.toPrecision(4)))
const change = (distance: number, direction: "gain" | "loss") =>
  `d=${distance} ${direction === "gain" ? "gains" : "loses"} the advantage`

export function refinementSummary(report: Refinement) {
  return [
    `Adaptive threshold · Stim repetition memory · seed ${report.seed} · ${count(report.shotsPerPoint)} fresh shots per point.`,
    "95% familywise confidence · Holm-adjusted Fisher tests",
    ...report.pairs.map(pair => {
      const s = pair.supported
      return label(pair) + " · " + (s
        ? `${bracket(s)} · ${change(pair.higher, s.direction)} · adjusted p ${pValue(s.adjustedP)}`
        : pair.crossings.length ? "Observed reversal, inconclusive after adjustment" : "No reversal on the fresh grid")
    }),
    "These comparisons apply to finite distances and this decoder only.",
  ].join("\n")
}

// A preview only. The server still reserves all shots atomically at launch.
async function remainingShots(signal: AbortSignal): Promise<number | null> {
  const options = { cache: "no-store", credentials: "same-origin", redirect: "error", signal } as const
  const identity = await fetch("/api/horus/identity", options)
  if (!identity.ok) return null
  const { orgId } = await identity.json()
  if (typeof orgId !== "string" || !orgId) return null
  const usage = await fetch("/api/osiris/usage?orgId=" + encodeURIComponent(orgId), options)
  if (!usage.ok) return null
  const data = await usage.json()
  const limit = data.quotas?.monthlyShotQuota, used = data.usage?.shotsUsed
  if (data.orgId !== orgId || !Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(used) || used < 0) return null
  return Math.max(0, limit - used)
}

export function useRefinementBalance(enabled: boolean) {
  const [remaining, setRemaining] = useState<number | null>()
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 4000)
    let disposed = false
    void remainingShots(controller.signal).catch(() => null).then(balance => {
      clearTimeout(timeout)
      if (!disposed) setRemaining(balance)
    })
    return () => {
      disposed = true
      clearTimeout(timeout)
      controller.abort()
    }
  }, [enabled])
  return remaining
}

export function RefinementPlan({ model, shots, seed, remaining }: {
  model: string; shots: number; seed: number; remaining: number | null | undefined
}) {
  const { pilot, total } = refineBudget(shots)
  return <div className={styles.plan} role="status" data-testid="native-route">
    <div className={styles.route}>
      <span>Stim · {model}</span>
      <span>d = {DISTANCES.join(", ")}</span>
      <span>Seed {seed}</span>
    </div>
    <p><b>Pilot</b> · {DISTANCE_POINTS} × {count(pilot)} shots. Test bit-flip repetition memories at {DISTANCE_GRID.length} noise settings from 0.1% to 10%.</p>
    <p><b>Refinement</b> · 36 × {count(shots)} shots. Sample six settings per adjacent pair near a candidate crossing. Pairs without a candidate get a wider scan.</p>
    <p>Only fresh samples enter the 95% familywise test. A run can end without a supported crossing.</p>
    <strong>{count(total)} total shots from the workspace quota</strong>
    <p data-testid="native-refine-balance">
      {remaining === undefined ? "Checking monthly balance…" : remaining === null ? "The server will check the quota at launch." :
        count(remaining) + " shots remaining this month."}
      {remaining != null && remaining < total &&
        <strong> Short by {count(total - remaining)} shots. Choose fewer shots if available or view the example.</strong>}
    </p>
    <p>Cancelling after launch may still use the quota.</p>
    {shots < 128 && <p><b>Preview</b> · Small samples often give inconclusive results.</p>}
  </div>
}

function PairPlot({ pair }: { pair: Pair }) {
  const { points, lower, higher, supported } = pair
  const left = points[0].p
  const right = points[points.length - 1].p
  const max = Math.ceil(20 * Math.max(.05, ...points.flatMap(r => [r.low.rate, r.high.rate]))) / 20
  const x = (p: number) => 56 + Math.log(p / left) / Math.log(right / left) * 342
  const y = (r: number) => 166 - r / max * 150
  const middle = Math.sqrt(left * right)
  return <figure>
    <svg viewBox="0 0 452 204" role="img" aria-label={`Fresh logical failure rates for ${label(pair)}. Exact values follow.`}
      data-testid="native-refine-chart">
      {supported && <rect x={x(supported.left)} y={16} height={150} width={x(supported.right) - x(supported.left)}
        fill="var(--primary)" opacity=".12" />}
      {[0, max / 2, max].map(rate => <g key={rate}>
        <line x1="56" x2="398" y1={y(rate)} y2={y(rate)} stroke="var(--divider)" />
        <text x="48" y={y(rate) + 5} textAnchor="end">{pct(rate)}</text>
      </g>)}
      {[left, middle, right].map(p => <text key={p} x={x(p)} y="191" textAnchor="middle">{pct(p, 3)}</text>)}
      {(["low", "high"] as const).map(key => {
        const high = key === "high"
        const color = high ? "var(--chart-4)" : "var(--chart-1)"
        return <g key={key} stroke={color} strokeWidth="2.5">
          <polyline strokeDasharray={high ? "6 4" : undefined} fill="none"
            points={points.map(r => x(r.p) + "," + y(r[key].rate)).join(" ")} />
          {points.map(r => <path key={r.p} transform={`translate(${x(r.p)} ${y(r[key].rate)})`}
            d={high ? "M0,-5L5,0L0,5L-5,0Z" : "M-4,0a4,4 0 1,0 8,0a4,4 0 1,0 -8,0"}
            fill={high ? "var(--well)" : color}>
            <title>d={high ? higher : lower} · {pct(r.p, 4)} physical → {pct(r[key].rate, 3)} logical</title>
          </path>)}
        </g>
      })}
    </svg>
    <figcaption>Logical failure rate vs physical 2Q error (log scale). Solid line for d={lower}, dashed for d={higher}.
      {supported && " Shading marks a supported bracket."}</figcaption>
  </figure>
}

export function RefinementResults({ report }: { report: Refinement }) {
  const [focus, setFocus] = useState(0)
  const { pairs, shotsPerPoint, pilot } = report
  const pair = pairs[focus]
  const { target, supported, lower, higher, points, crossings } = pair
  return <div data-testid="native-refine-results" className={styles.sweep}>
    <h3>Crossing evidence · {pairs.filter(row => row.supported).length} of {pairs.length} pairs supported</h3>
    <div role="group" aria-label="Compare two code distances" className={styles.options}>
      {pairs.map((item, i) => <button type="button" key={item.lower} aria-pressed={i === focus}
        onClick={() => setFocus(i)}>{label(item)}</button>)}
    </div>
    <div className={styles.plan} aria-live="polite" data-testid="native-refine-confidence">
      <strong>{supported ? `Supported within ${bracket(supported)}` : "Inconclusive"} · 95% familywise confidence</strong>
      <p>{supported
        ? `${change(higher, supported.direction)}. The larger adjusted p-value at the two endpoints is ${pValue(supported.adjustedP)}.`
        : "No two settings show opposite advantages after correction."}</p>
      <p>{count(pilot.shotsPerPoint)} pilot shots per point · {target
        ? `Refined the ${bracket(target)} candidate.` : "No candidate. Repeated a broad scan."}</p>
    </div>
    <PairPlot pair={pair} />
    <p data-testid="native-refine-crossings">{crossings.length
      ? "Observed reversals near " + crossings.map(c => pct(c.estimate, 3)).join(", ") + ". These estimates can fluctuate with sampling."
      : "No reversal on the fresh grid."}</p>
    <h3>Fresh samples · {count(shotsPerPoint)} shots per point</h3>
    <p>Bold marks the lower failure rate when the directional test passes.</p>
    <table className={styles.rates} data-testid="native-refine-rates">
      <caption className="sr-only">Logical failure rates and Holm-adjusted p-values for {label(pair)}</caption>
      <thead><tr><th scope="col">2Q error</th><th scope="col">d={lower}</th><th scope="col">d={higher}</th><th scope="col">Adj. p</th></tr></thead>
      <tbody>{points.map(r => <tr key={r.p}>
        <th scope="row">{pct(r.p, 4)}</th>
        <td data-focus={r.advantage === "lower"}>{pct(r.low.rate, 3)}</td>
        <td data-focus={r.advantage === "higher"}>{pct(r.high.rate, 3)}</td>
        <td>{pValue(r.adjustedP)}</td>
      </tr>)}</tbody>
    </table>
    <details className={styles.details}>
      <summary>Failures and pointwise 95% Wilson intervals</summary>
      <table className={styles.rates}>
        <caption className="sr-only">Failure counts and intervals for {label(pair)}</caption>
        <thead><tr><th scope="col">2Q error</th><th scope="col">d={lower}</th><th scope="col">d={higher}</th></tr></thead>
        <tbody>{points.map(r => <tr key={r.p}>
          <th scope="row">{pct(r.p, 4)}</th>
          {([r.low, r.high]).map((s, i) => <td key={i}>{count(s.failures)} failures<br />{pct(s.ci[0])}–<wbr />{pct(s.ci[1])}</td>)}
        </tr>)}</tbody>
      </table>
    </details>
    <p>At each point the table shows the smaller adjusted p-value from two one-sided Fisher exact tests. Holm correction controls false positives across all 36 tests. A supported bracket requires opposite advantages at its endpoints.</p>
    <p>A failure means the decoder recovered 0 for a stored 1 after d rounds. Finite-distance crossings cannot establish an asymptotic threshold.</p>
  </div>
}

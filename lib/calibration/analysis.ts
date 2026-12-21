/** Experiment 02. Raw words are read left to right, with declared order q3 q2 q1 q0. */
const SHOTS = 1000
const ONE_HOT = ["0001", "0010", "0100", "1000"]
const PROBES = ONE_HOT.map((_, i) => `probe_q${i}`)
export const IDS: readonly string[] = Object.freeze([...PROBES, "echo_null", "echo_pi"])

type Histogram = Record<string, number>
type Bins = [string, number][]

function entries(value: unknown, max: number) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a count map")
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw new Error("Unexpected count map prototype")
  const keys = Reflect.ownKeys(value)
  if (!keys.length || keys.length > max) throw new Error("Unexpected count map size")
  return keys.map(key => {
    const prop = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== "string" || !prop?.enumerable || !("value" in prop)) throw new Error("Invalid count entry")
    return [key, prop.value as unknown] as const
  })
}

function unpack(counts: Record<string, Histogram>) {
  const bins: Record<string, Bins> = Object.create(null)
  for (const [id, histogram] of entries(counts, IDS.length)) {
    if (!IDS.includes(id)) throw new Error("Unknown calibration circuit")
    let remaining = SHOTS
    bins[id] = entries(histogram, 16).map(([word, n]) => {
      if (!/^[01]{4}$/.test(word) || typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > remaining) {
        throw new Error(`Invalid outcome or count for ${id}`)
      }
      remaining -= n
      return [word, n]
    })
    if (remaining !== 0) throw new Error(`Expected ${SHOTS} shots for ${id}`)
  }
  if (IDS.some(id => !bins[id])) throw new Error("Missing calibration circuit")
  return bins
}

function score(bins: Bins, order: number[]) {
  let dark = 0
  let stay = 0
  for (const [raw, hits] of bins) {
    const word = order.map(i => raw[i]).join("")
    if (word === "1111") stay += hits
    else if (word.slice(0, 2) === word.slice(2)) dark += hits
  }
  return { dark, stay }
}

function endpoints(bins: Record<string, Bins>, order: number[]) {
  const zero = score(bins.echo_null, order)
  const pi = score(bins.echo_pi, order)
  return {
    nullDark: zero.dark / SHOTS,
    piDark: pi.dark / SHOTS,
    liftPP: (pi.dark - zero.dark) * 100 / SHOTS,
    nullStay: zero.stay / SHOTS,
    piMatch: (pi.dark + pi.stay) / SHOTS,
  }
}

/**
 * The four probes alone determine the candidate assignment. Raw statistics
 * remain primary. Neither analysis discards shots or corrects readout noise.
 */
export function analyze(counts: Record<string, Histogram>) {
  const bins = unpack(counts)
  const probes = PROBES.map((id, i) => {
    const [word, hits] = bins[id].reduce((best, row) => row[1] > best[1] ? row : best)
    return { id, expected: ONE_HOT[i], word, hits, pass: ONE_HOT.includes(word) && 10 * hits >= 9 * SHOTS }
  })
  const indices = probes.map(probe => probe.word.indexOf("1"))
  const mapping = probes.every(probe => probe.pass) && new Set(indices).size === 4 ? indices.reverse() : null
  return {
    probes,
    mapping,
    raw: endpoints(bins, [0, 1, 2, 3]),
    mapped: mapping && endpoints(bins, mapping),
  }
}

/** Four-path experiment. Each word is q3 q2 q1 q0, with A in the low two bits. */
const scans = Array.from({ length: 6 }, (_, i) => `scan_${i}`)
const masks = Array.from({ length: 4 }, (_, i) => `mix_${i}`)
const settings = Array.from({ length: 9 }, (_, i) => `game_${Math.floor(i / 3)}${i % 3}`)
export const IDS: readonly string[] = Object.freeze([
  "wire", "open", ...scans, "x_coherent", ...masks, ...settings,
])

type Histogram = Record<string, number>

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

function unpack(counts: Record<string, Histogram>, shots: number) {
  if (!Number.isSafeInteger(shots) || shots < 1) throw new Error("Expected a positive shot count")
  const bins: Record<string, number[]> = Object.create(null)
  for (const [id, histogram] of entries(counts, IDS.length)) {
    if (!IDS.includes(id)) throw new Error("Unknown circuit")
    const words = Array<number>(16).fill(0)
    let remaining = shots
    for (const [word, n] of entries(histogram, 16)) {
      if (!/^[01]{4}$/.test(word) || typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || n > remaining) {
        throw new Error(`Invalid outcome or count for ${id}`)
      }
      words[Number.parseInt(word, 2)] = n
      remaining -= n
    }
    if (remaining !== 0) throw new Error(`Incomplete histogram for ${id}`)
    bins[id] = words
  }
  if (IDS.some(id => !bins[id])) throw new Error("Missing circuit")
  return bins
}

// The first two eigenvalue bits are measured. Even parity fixes the third
// in each row and in columns 0 and 1. Column 2 has odd parity.
function answer(bits: number, index: number, parity: number) {
  const first = bits & 1
  const second = bits >> 1
  return index === 0 ? first : index === 1 ? second : first ^ second ^ parity
}

/**
 * Score a complete, fixed-shot panel without postselection or mitigation.
 * Supply parsed count maps only after checking the source and rejecting
 * duplicate JSON keys. These statistics make no provenance assertion.
 */
export function analyze(counts: Record<string, Histogram>, shots: number) {
  const bins = unpack(counts, shots)
  const wire = bins.wire[0b1011] / shots
  const open = bins.open[0] / shots
  const equalCount = (h: number[]) => h[0] + h[5] + h[10] + h[15]
  const scan = scans.map(id => {
    const h = bins[id]
    const matched = equalCount(h)
    return {
      pair: (matched - h[15]) / shots,
      split: (shots - matched) / shots,
      stay: h[15] / shots,
      equal: matched / shots,
    }
  })
  const xEqual = equalCount(bins.x_coherent) / shots
  const mixedEqual = masks.reduce((sum, id) => sum + equalCount(bins[id]) / shots, 0) / masks.length
  // For a common output state and trusted corrected Z/X readout, the two
  // equality projectors commute and intersect on the four-path Bell state.
  // Keep the raw sample witness, including negative estimates.
  const fidelityLower = scan[5].equal + xEqual - 1
  const game = settings.map((id, i) => {
    const row = Math.floor(i / 3)
    const col = i % 3
    const wins = bins[id].reduce((sum, n, word) => {
      const a = answer(word & 3, col, 0)
      const b = answer(word >> 2, row, col === 2 ? 1 : 0)
      return sum + (a === b ? n : 0)
    }, 0)
    return wins / shots
  })
  const win = game.reduce((sum, p) => sum + p, 0) / settings.length
  // Two one-sided Hoeffding bounds at alpha = 0.025 each. For independent
  // shots the sums of squared weights are 2/shots and 1/(9*shots).
  // The 95% simultaneous guarantee covers only fidelity and game win rate.
  const fidelityLower95 = Math.max(0, fidelityLower - Math.sqrt(Math.log(40) / shots))
  const winLower95 = Math.max(0, win - Math.sqrt(Math.log(40) / (18 * shots)))
  // Descriptive sanity checks only. A failure never changes the denominators.
  const checks = {
    wire: wire >= 0.9,
    open: open >= 0.9,
    endpoints: scan[0].stay >= 0.9 && scan[5].equal >= 0.9 && [0, 5, 10, 15].every(i => {
      const p = bins.scan_5[i] / shots
      return p >= 0.15 && p <= 0.35
    }),
  }
  return { wire, open, scan, xEqual, mixedEqual, fidelityLower, game, win, fidelityLower95, winLower95, checks }
}

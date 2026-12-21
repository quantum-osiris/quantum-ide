// Closed, ideal 12-site model. No user-supplied programs or external execution.
export const FLOQUET_DRIVES = [
  { label: "A · Reference", angles: [1.57, 0.34, 1.05] },
  { label: "B · Zero Z field", angles: [1.57, 0, 1.05] },
  { label: "C · Stronger fields", angles: [1.65, 1.32, 1.05] },
  { label: "D · Uncoupled control", angles: [Math.PI / 2, 0, 0] },
] as const
export const PATCH_WIDTHS: readonly number[] = [3, 5, 7, 9, 11, 12]
export const SITE_TOLERANCE = 0.01
const PERIODS = 30

// A patch has open ends. The full ring closes its last edge. Offset preserves
// the original three edge colors, including for patches crossing site zero.
function magnetization(width: number, offset: number, angles: readonly [number, number, number]) {
  const [a, b, c] = angles
  const size = 1 << width
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  re[0] = 1
  const co = Math.cos(a / 6)
  const si = Math.sin(a / 6)
  // The Z and ZZ rotations commute within each layer.
  const phases = [0, 1, 2].map((color) => {
    const cos = new Float64Array(size)
    const sin = new Float64Array(size)
    for (let x = 0; x < size; x++) {
      let z = 0
      let zz = 0
      for (let i = 0; i < width; i++) {
        const spin = 1 - 2 * ((x >> i) & 1)
        z += spin
        if ((12 + offset + i) % 3 === color && (i + 1 < width || width === 12)) {
          zz += spin * (1 - 2 * ((x >> ((i + 1) % width)) & 1))
        }
      }
      const phase = -b * z / 6 - c * zz / 2
      cos[x] = Math.cos(phase)
      sin[x] = Math.sin(phase)
    }
    return { cos, sin }
  })
  return Array.from({ length: PERIODS }, () => {
    for (const { cos, sin } of phases) {
      for (let mask = 1; mask < size; mask *= 2) {
        for (let start = 0; start < size; start += 2 * mask) {
          for (let i = start; i < start + mask; i++) {
            const j = i + mask
            const ri = re[i], ii = im[i]
            re[i] = co * ri + si * im[j]
            im[i] = co * ii - si * re[j]
            re[j] = co * re[j] + si * ii
            im[j] = co * im[j] - si * ri
          }
        }
      }
      for (let x = 0; x < size; x++) {
        const r = re[x]
        re[x] = r * cos[x] - im[x] * sin[x]
        im[x] = r * sin[x] + im[x] * cos[x]
      }
    }
    const values = new Array<number>(width).fill(0)
    let norm = 0
    for (let x = 0; x < size; x++) {
      const probability = re[x] ** 2 + im[x] ** 2
      norm += probability
      for (let i = 0; i < width; i++) values[i] += x & (1 << i) ? -probability : probability
    }
    if (!Number.isFinite(norm) || Math.abs(norm - 1) > 1e-10) throw new Error("State normalization failed")
    return values
  })
}

export function floquetSweep(drive: number, width: number) {
  if (!Number.isInteger(drive) || drive < 0 || drive >= FLOQUET_DRIVES.length || !PATCH_WIDTHS.includes(width)) {
    throw new RangeError("Choose a listed drive and patch width")
  }
  const angles = FLOQUET_DRIVES[drive].angles
  const ring = magnetization(12, 0, angles)
  const center = Math.floor(width / 2)
  // A translation by three sites preserves all layers, so there are three
  // inequivalent patch centers rather than twelve expensive state evolutions.
  const patches = width === 12 ? null : [0, 1, 2].map(i => magnetization(width, i - center, angles))
  return ring.map((full, index) => {
    const patch = patches ? full.map((_, site) => patches[site % 3][index][center]) : full.slice()
    const delta = patch.map((z, site) => z - full[site])
    const meanError = Math.abs(delta.reduce((sum, v) => sum + v, 0) / 12)
    const worstError = Math.max(...delta.map(Math.abs))
    const within = delta.filter(v => Math.abs(v) <= SITE_TOLERANCE).length
    return { cycle: index + 1, full, patch, delta, meanError, worstError, within }
  })
}

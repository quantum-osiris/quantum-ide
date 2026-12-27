import { BACKEND_ASSUMPTIONS } from "../config/backend-assumptions.ts"
import type { NoiseConfig } from "./engine.ts"

// Illustrative Workbench presets shared by the editor and the hosted simulator.
export type NoiseKey = "ideal" | "heron" | "qccd"
const HERON_A = BACKEND_ASSUMPTIONS.heron_r2_heavy_hex
const QCCD_A = BACKEND_ASSUMPTIONS.qccd_all_to_all

export const NOISE_OPTIONS: Record<NoiseKey, { label: string; config: NoiseConfig }> = {
  ideal: { label: "Statevector (Ideal)", config: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 } },
  heron: {
    label: "Heron r2 Noise",
    config: { depolarizing1Q: HERON_A.p1.value, depolarizing2Q: HERON_A.p2.value, readoutError: HERON_A.pm.value },
  },
  qccd: {
    label: "QCCD Trapped-Ion (offline model)",
    config: { depolarizing1Q: QCCD_A.p1.value, depolarizing2Q: QCCD_A.p2.value, readoutError: QCCD_A.pm.value },
  },
}

// Fixed logarithmic grid (three steps per decade). Exact constants keep the
// canonical receipt stable across browser and server math libraries.
const p2Grid = [0.001, 0.002154434690031884, 0.004641588833612779, 0.01, 0.02154434690031884, 0.04641588833612779, 0.1]

export function sweepGrid(key: Exclude<NoiseKey, "ideal">, seed: number) {
  if ((key !== "heron" && key !== "qccd") || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError("Choose a Workbench noise preset and an unsigned 32-bit seed for the sweep.")
  }
  const preset = NOISE_OPTIONS[key].config
  return p2Grid.map((p, i) => {
    // Mulberry32 advances by an odd increment. Spacing states by 2^29
    // partitions its cycle into 8 disjoint streams. Each point draws at
    // most 3 * 8192 * 4096 values. Skip the zero state (special seed).
    const pointSeed = ((seed + (i + 1) * 0x20000000) >>> 0) || seed
    const noise: NoiseConfig = {
      depolarizing1Q: p * (preset.depolarizing1Q / preset.depolarizing2Q),
      depolarizing2Q: p,
      readoutError: p * (preset.readoutError / preset.depolarizing2Q),
    }
    return { p, noise, seed: pointSeed }
  })
}

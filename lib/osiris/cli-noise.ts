import type { NoiseConfig } from "../quantum/engine.ts"

export const NOISE_MAP: Record<string, NoiseConfig> = {
  ideal: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  depolarizing: { depolarizing1Q: 0.001, depolarizing2Q: 0.005, readoutError: 0.01 },
  heron_r2: { depolarizing1Q: 0.001, depolarizing2Q: 0.006, readoutError: 0.012 },
  qccd: { depolarizing1Q: 0.0003, depolarizing2Q: 0.0015, readoutError: 0.003 },
}

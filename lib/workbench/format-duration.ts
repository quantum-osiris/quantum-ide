/**
 * Sub-millisecond duration labels for in-browser timings (performance.now() deltas).
 *
 * A 1,024-shot 5-qubit statevector run finishes in well under a millisecond, which `toFixed(0)` rendered as
 * "0 ms" and looked like an uninitialised timer. Browsers may coarsen performance.now() (e.g. to 0.1 ms or
 * 1 ms), so very small or zero deltas are shown as an upper bound rather than as 0.
 *
 * Erasable TypeScript, no imports, so `node --test` can load it.
 */
export function formatComputeMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "n/a"
  if (ms < 0.1) return "<0.1 ms"
  if (ms < 10) return `${(Math.round(ms * 10) / 10).toFixed(1)} ms`
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

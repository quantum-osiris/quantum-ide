/**
 * Runs the seeded pass-ordering search in the simulation worker and shares one result per source.
 *
 * The search takes hundreds of milliseconds on a phone, so it must not run while the Workbench renders.
 * The Workbench asks for the same source twice (the Copilot snapshot and the evidence receipt); both
 * callers get the same promise. The search is deterministic, so a cached result equals a fresh one.
 */
import type { PassSearchResult } from "../quantum/optimizer.ts"
import { runSimulationJob } from "../quantum/sim-client.ts"

const LIMIT = 8
const cache = new Map<string, Promise<PassSearchResult | null>>()

/** Resolves to null if the search could not run. A failed search is not cached, so a later call retries. */
export function passSearchFor(
  source: string,
  run: (source: string) => Promise<PassSearchResult> = async (value) =>
    (await runSimulationJob({ kind: "pass-search", source: value })).result,
): Promise<PassSearchResult | null> {
  const hit = cache.get(source)
  if (hit) {
    cache.delete(source)
    cache.set(source, hit)
    return hit
  }
  const job = run(source).catch(() => {
    cache.delete(source)
    return null
  })
  cache.set(source, job)
  if (cache.size > LIMIT) cache.delete(cache.keys().next().value!)
  return job
}

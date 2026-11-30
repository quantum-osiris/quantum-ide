/// <reference lib="webworker" />
/**
 * Browser simulation worker: runs the existing TypeScript engine off the UI thread.
 * Created by lib/quantum/sim-client.ts with `new Worker(new URL("./sim.worker.ts", import.meta.url))`.
 */
import { runSimJob, type SimRequest, type SimResponse } from "./sim-protocol.ts"

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SimRequest>) => void) | null
  postMessage: (message: SimResponse) => void
}

scope.onmessage = (event) => {
  const { id, job } = event.data
  const started = performance.now()
  try {
    const result = runSimJob(job)
    scope.postMessage({ id, ok: true, result, computeMs: performance.now() - started })
  } catch (err) {
    scope.postMessage({ id, ok: false, error: err instanceof Error ? err.message : "Simulation failed in worker" })
  }
}

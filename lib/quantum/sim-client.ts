"use client"

/**
 * One shared simulation worker per tab, created eagerly (warmSimWorker) so that it is already loaded if
 * the network goes away later. If the worker cannot be created, fails to load, errors, or times out, the
 * job runs on the UI thread with the same engine, and the result says so.
 */
import {
  EXECUTOR_UI_THREAD,
  EXECUTOR_WORKER,
  runSimJob,
  type SimExecutor,
  type SimJob,
  type SimJobResult,
  type SimRequest,
  type SimResponse,
} from "./sim-protocol"

export interface SimRun<J extends SimJob> {
  result: SimJobResult<J>
  executor: SimExecutor
  /** Time spent computing (inside the worker, or on the UI thread). */
  computeMs: number
  /** Wall-clock time from request to result, including message passing. */
  wallMs: number
  fallbackReason?: string
}

export interface RunSimJobOptions {
  timeoutMs?: number
  signal?: AbortSignal
  allowUiThreadFallback?: boolean
}

const JOB_TIMEOUT_MS = 120_000
export const MAX_JOB_SOURCE_BYTES = 65_536

let worker: Worker | null = null
let workerBroken: string | null = null
let nextId = 1
const pending = new Map<number, { resolve: (r: SimResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()

function failAll(reason: string) {
  workerBroken = reason
  for (const [id, p] of pending) {
    clearTimeout(p.timer)
    p.reject(new Error(reason))
    pending.delete(id)
  }
  try {
    worker?.terminate()
  } catch {
    /* already gone */
  }
  worker = null
}

function getWorker(): Worker | null {
  if (workerBroken || typeof window === "undefined" || typeof Worker === "undefined") return null
  if (worker) return worker
  try {
    worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" })
  } catch (err) {
    workerBroken = err instanceof Error ? err.message : "Worker could not be created"
    return null
  }
  worker.onmessage = (event: MessageEvent<SimResponse>) => {
    const p = pending.get(event.data.id)
    if (!p) return
    clearTimeout(p.timer)
    pending.delete(event.data.id)
    p.resolve(event.data)
  }
  worker.onerror = (event) => {
    event.preventDefault?.()
    failAll(event.message || "Worker failed to load or crashed")
  }
  return worker
}

/** Create the worker now (no job), so later runs do not depend on fetching the worker script. */
export function warmSimWorker(): void {
  getWorker()
}

/**
 * Deterministically cancel any in-flight worker jobs, terminate the worker, and clear the broken
 * flag so the next `runSimulationJob` call spawns a clean replacement worker.
 */
export function cancelSimulationJobs(reason = "Simulation cancelled by user"): void {
  for (const [id, p] of pending) {
    clearTimeout(p.timer)
    p.reject(new Error(reason))
    pending.delete(id)
  }
  try {
    worker?.terminate()
  } catch {
    /* already terminated */
  }
  worker = null
  workerBroken = null
}

export function simWorkerStatus(): { available: boolean; reason: string | null; pendingJobs: number } {
  return {
    available: !workerBroken && typeof Worker !== "undefined",
    reason: workerBroken,
    pendingJobs: pending.size,
  }
}

function runOnUiThread<J extends SimJob>(job: J, started: number, reason: string): SimRun<J> {
  const t0 = performance.now()
  const result = runSimJob(job) as SimJobResult<J>
  const t1 = performance.now()
  return { result, executor: EXECUTOR_UI_THREAD, computeMs: t1 - t0, wallMs: t1 - started, fallbackReason: reason }
}

export async function runSimulationJob<J extends SimJob>(
  job: J,
  options: RunSimJobOptions = {},
): Promise<SimRun<J>> {
  const started = performance.now()
  if (typeof job.source === "string" && job.source.length > MAX_JOB_SOURCE_BYTES) {
    throw new RangeError(`Circuit source exceeds ${MAX_JOB_SOURCE_BYTES} byte limit.`)
  }
  if (options.signal?.aborted) {
    throw new Error("Simulation aborted before dispatch.")
  }
  // If a previous crash or timeout set workerBroken, attempt automatic recovery on a new job
  if (workerBroken && pending.size === 0) {
    workerBroken = null
  }
  const w = getWorker()
  if (!w) return runOnUiThread(job, started, workerBroken ?? "Web Workers are not available in this browser")
  const id = nextId++
  const timeoutMs = options.timeoutMs ?? JOB_TIMEOUT_MS
  try {
    const response = await new Promise<SimResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        failAll(`Worker did not answer within ${timeoutMs / 1000}s`)
        reject(new Error(`Worker did not answer within ${timeoutMs / 1000}s`))
      }, timeoutMs)

      const onAbort = () => {
        clearTimeout(timer)
        pending.delete(id)
        cancelSimulationJobs("Simulation aborted by signal")
        reject(new Error("Simulation aborted by signal"))
      }
      options.signal?.addEventListener("abort", onAbort, { once: true })

      pending.set(id, {
        resolve: (res) => {
          options.signal?.removeEventListener("abort", onAbort)
          resolve(res)
        },
        reject: (err) => {
          options.signal?.removeEventListener("abort", onAbort)
          reject(err)
        },
        timer,
      })
      w.postMessage({ id, job } satisfies SimRequest)
    })
    if (!response.ok) return runOnUiThread(job, started, `Worker error: ${response.error}`)
    return {
      result: response.result as SimJobResult<J>,
      executor: EXECUTOR_WORKER,
      computeMs: response.computeMs,
      wallMs: performance.now() - started,
    }
  } catch (err) {
    if (options.allowUiThreadFallback === false || options.signal?.aborted) {
      throw err
    }
    return runOnUiThread(job, started, err instanceof Error ? err.message : "Worker failed")
  }
}

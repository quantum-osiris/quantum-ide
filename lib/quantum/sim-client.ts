"use client"

/**
 * One shared simulation worker per tab, created eagerly (warmSimWorker) so that it is already loaded if
 * the network goes away later. If the worker cannot be created, fails to load, or errors, the
 * job may run on the UI thread when permitted with the same engine, and the result says so.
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
} from "./sim-protocol.ts"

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

// The kernel is synchronous. Keep waiting jobs here so a single cancellation
// can terminate the busy worker without losing the other requests in its mailbox.
interface Task {
  request: SimRequest
  finish: (value: SimResponse | Error) => void
}

let worker: Worker | null = null
let workerBroken: string | null = null
let nextId = 1
const pending = new Map<number, Task>()
let active: Task | null = null

function dispose() {
  const old = worker
  worker = null
  if (old) {
    old.onmessage = null
    old.onerror = null
    old.onmessageerror = null
    old.terminate()
  }
}

function getWorker(): Worker | null {
  if (worker) return worker
  if (typeof window === "undefined" || typeof Worker === "undefined") return null
  try {
    const current = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" })
    worker = current
    workerBroken = null
    current.onmessage = (event: MessageEvent<SimResponse>) => {
      if (current === worker && active && event.data.id === active.request.id) active.finish(event.data)
    }
    const fail = (reason: string) => {
      if (current !== worker) return
      workerBroken = reason
      dispose()
      active?.finish(new Error(reason))
    }
    current.onerror = (event) => {
      event.preventDefault?.()
      fail(event.message || "Worker failed to load or crashed")
    }
    current.onmessageerror = () => fail("Worker response could not be decoded")
    return current
  } catch (err) {
    workerBroken = err instanceof Error ? err.message : "Worker could not be created"
    return null
  }
}

function pump() {
  if (active || !pending.size) return
  const task = pending.values().next().value!
  active = task
  const w = getWorker()
  if (!w) return task.finish(new Error(workerBroken ?? "Web Workers are not available in this browser"))
  try {
    w.postMessage(task.request)
  } catch (error) {
    dispose()
    task.finish(error instanceof Error ? error : new Error("Worker dispatch failed"))
  }
}

export function warmSimWorker(): void {
  getWorker()
}

export function cancelSimulationJobs(reason = "Simulation cancelled by user"): void {
  dispose()
  workerBroken = null
  for (const task of pending.values()) task.finish(new DOMException(reason, "AbortError"))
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
  for (const source of ["source" in job ? job.source : undefined, job.kind === "verify_proposal" ? job.baseSource : undefined]) {
    if (typeof source === "string" && (source.length > MAX_JOB_SOURCE_BYTES ||
      new TextEncoder().encode(source).length > MAX_JOB_SOURCE_BYTES)) {
      throw new RangeError(`Circuit source exceeds ` + MAX_JOB_SOURCE_BYTES + " byte limit.")
    }
  }
  if (options.signal?.aborted) throw new DOMException("Simulation aborted before dispatch.", "AbortError")
  const id = nextId++
  const timeoutMs = options.timeoutMs ?? JOB_TIMEOUT_MS
  try {
    const response = await new Promise<SimResponse>((resolve, reject) => {
      const task: Task = {
        request: { id, job },
        finish(value) {
          if (!pending.delete(id)) return
          if (task === active) active = null
          clearTimeout(timer)
          options.signal?.removeEventListener("abort", abort)
          if (value instanceof Error) reject(value)
          else resolve(value)
          queueMicrotask(pump)
        },
      }
      const stop = (reason: string, name: string) => {
        if (task === active) dispose()
        task.finish(new DOMException(reason, name))
      }
      const abort = () => stop("Simulation aborted by signal", "AbortError")
      const timer = setTimeout(() => stop("Worker deadline exceeded", "TimeoutError"), timeoutMs)
      options.signal?.addEventListener("abort", abort, { once: true })
      pending.set(id, task)
      pump()
    })
    if (!response.ok) throw new Error("Worker error: " + response.error)
    return {
      result: response.result as SimJobResult<J>,
      executor: EXECUTOR_WORKER,
      computeMs: response.computeMs,
      wallMs: performance.now() - started,
    }
  } catch (err) {
    // A cancellation or expired budget must never restart the kernel synchronously.
    if (options.allowUiThreadFallback === false || options.signal?.aborted ||
      (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"))) throw err
    return runOnUiThread(job, started, err instanceof Error ? err.message : "Worker failed")
  }
}

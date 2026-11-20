/**
 * Quantities this Node process can read. No quantum, network, or inference figures.
 * Erasable TypeScript so `node --test` can load it. GET /api/performance returns this object.
 */
import os from "node:os"

export interface HostPerformance {
  cpu: {
    cores: number
    model: string | null
    speed_mhz: number | null
  }
  memory: {
    total_bytes: number
    rss_bytes: number
    heap_used_bytes: number
    heap_total_bytes: number
    external_bytes: number
  }
  uptime_seconds: number
}

export function readHostPerformance(): HostPerformance {
  const cpus = os.cpus()
  const first = cpus[0]
  const memory = process.memoryUsage()
  const model = first?.model?.trim() ?? ""
  return {
    cpu: {
      cores: cpus.length,
      model: model.length > 0 ? model : null,
      speed_mhz: typeof first?.speed === "number" ? first.speed : null,
    },
    memory: {
      total_bytes: os.totalmem(),
      rss_bytes: memory.rss,
      heap_used_bytes: memory.heapUsed,
      heap_total_bytes: memory.heapTotal,
      external_bytes: memory.external,
    },
    uptime_seconds: process.uptime(),
  }
}

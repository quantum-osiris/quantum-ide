// Neon removes client-provided x-neon-* headers before delivering a request.
// A valid schedule must also belong to this exact branch and worker. A branch
// cloned from production must never call back into production.
import { parseTriggerInvocation } from "@neon/functions/triggers"

export const counters = {
  cli: ["claimed", "completed", "refused"],
  verifier: ["inspected", "verified", "failedParity", "skipped"],
  bluequbit: ["claimed", "finished", "review", "failed"],
  oauth: ["checked", "refreshed", "skipped", "failed", "configuredProviders", "missingCredentials"],
}

const reply = status => new Response(null, { status, headers: { "Cache-Control": "no-store" } })

export function schedule(kind, run, env = process.env, log = console.log) {
  if (!Object.hasOwn(counters, kind)) throw new Error("Unknown worker")
  return {
    async fetch(request) {
      const { pathname, search } = new URL(request.url)
      if (pathname !== "/cron" || search || request.method !== "POST") return reply(404)
      if (!env.QAL_BRANCH_ID || env.QAL_BRANCH_ID !== env.NEON_BRANCH_ID ||
          env.QAL_IDENTITY_BACKEND !== "neon") return reply(403)
      const parsed = await parseTriggerInvocation(request)
      if (!parsed.ok || parsed.invocation.trigger.name !== "qal-" + kind ||
          parsed.invocation.trigger.id !== env.QAL_TRIGGER_ID) return reply(403)
      try {
        const stats = await run()
        const fields = counters[kind]
        if (Object.keys(stats).length !== fields.length ||
          !fields.every(k => Number.isSafeInteger(stats[k]) && stats[k] >= 0)) throw new Error("Bad result")
        // No exceptions, circuit contents, provider messages, tokens or user IDs in logs.
        const degraded = !!(stats.failed || stats.failedParity || stats.missingCredentials || stats.review)
        log(JSON.stringify({ worker: kind, status: degraded ? "attention" : "ok",
          ...Object.fromEntries(fields.map(k => [k, stats[k]])) }))
        // Work was acknowledged. A new tick, not an automatic replay, handles later work.
        return reply(204)
      } catch {
        log(JSON.stringify({ worker: kind, status: "unavailable" }))
        return reply(503)
      }
    },
  }
}

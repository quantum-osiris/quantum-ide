// This is the only OAuth module bundled into the Neon schedule. Provider and
// vault keys stay at Vercel. Both sides accept only this aggregate contract.
const counts = ["checked", "refreshed", "skipped", "failed", "configuredProviders", "missingCredentials"]
const url = "https://www.quantumagentlab.com/api/horus/workers/oauth"

export function oauthSummary(value) {
  if (!value || Array.isArray(value) || typeof value !== "object"
    || Object.keys(value).length !== counts.length
    || !counts.every(k => Object.hasOwn(value, k) && Number.isSafeInteger(value[k]) && value[k] >= 0 && value[k] <= 50)
    || value.checked !== value.refreshed + value.failed + value.skipped
    || value.missingCredentials > value.skipped || value.configuredProviders > 2) {
    throw new Error("Invalid OAuth worker result")
  }
  return Object.fromEntries(counts.map(k => [k, value[k]]))
}

export async function tick() {
  const secret = process.env.QAL_OAUTH_WORKER_SECRET
  if (!/^[a-f0-9]{64}$/i.test(secret ?? "")) throw new Error("OAuth trigger unconfigured")
  try {
    const response = await fetch(url, {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
      signal: AbortSignal.timeout(50_000),
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
    })
    if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel()
      throw new Error("Unexpected OAuth worker response")
    }
    return oauthSummary(await response.json())
  } catch {
    // Never surface upstream error bodies, headers, request objects or URLs.
    throw new Error("OAuth worker unavailable")
  }
}

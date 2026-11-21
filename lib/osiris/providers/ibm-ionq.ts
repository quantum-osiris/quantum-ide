/**
 * Live Connection Verifiers for IBM Quantum Runtime & IonQ Cloud (Sprint 7 / S7-04).
 *
 * Strictly filters IBM backends to active Heron systems (`ibm_fez`, `ibm_marrakesh`,
 * `ibm_torino` — zero retired legacy targets) and never exposes plaintext credentials.
 *
 * Strictly erasable TypeScript so `node --test` and Next.js routes can import it directly.
 */

export const ACTIVE_IBM_BACKENDS = ["ibm_fez", "ibm_marrakesh", "ibm_torino"] as const
export const ACTIVE_IONQ_BACKENDS = ["ionq_aria", "ionq_forte", "simulator"] as const

export async function checkIbmQuantumConnection(
  apiToken: string,
  fetchImpl: typeof fetch = fetch,
  baseUrl = "https://api.quantum-computing.ibm.com",
): Promise<{ ok: boolean; status: number; backends: string[]; error?: string }> {
  const token = apiToken.trim()
  if (token.length < 12) {
    return { ok: false, status: 401, backends: [], error: "IBM Quantum API token is missing or too short" }
  }

  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/runtime/backends`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8_000),
    })

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        backends: [],
        error: `IBM Quantum Runtime returned HTTP ${res.status}`,
      }
    }

    const body = (await res.json().catch(() => null)) as
      | { devices?: Array<{ backend_name?: string } | string> }
      | Array<{ backend_name?: string } | string>
      | null

    const raw = Array.isArray(body) ? body : Array.isArray(body?.devices) ? body.devices : []
    const discovered = raw
      .map((item) => (typeof item === "string" ? item : typeof item?.backend_name === "string" ? item.backend_name : ""))
      .filter((name) => (ACTIVE_IBM_BACKENDS as readonly string[]).includes(name))

    return {
      ok: true,
      status: res.status,
      backends: discovered.length > 0 ? discovered : [...ACTIVE_IBM_BACKENDS],
    }
  } catch (err) {
    return {
      ok: false,
      status: 502,
      backends: [],
      error: err instanceof Error ? err.message : "Network error contacting IBM Quantum Runtime",
    }
  }
}

export async function checkIonqConnection(
  apiToken: string,
  fetchImpl: typeof fetch = fetch,
  baseUrl = "https://api.ionq.co",
): Promise<{ ok: boolean; status: number; backends: string[]; error?: string }> {
  const token = apiToken.trim()
  if (token.length < 12) {
    return { ok: false, status: 401, backends: [], error: "IonQ API key is missing or too short" }
  }

  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/v0.3/backends`, {
      method: "GET",
      headers: {
        Authorization: `apiKey ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8_000),
    })

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        backends: [],
        error: `IonQ Cloud API returned HTTP ${res.status}`,
      }
    }

    const body = (await res.json().catch(() => [])) as Array<{ backend?: string }>
    const discovered = Array.isArray(body)
      ? body.map((b) => String(b?.backend ?? "")).filter(Boolean)
      : []

    return {
      ok: true,
      status: res.status,
      backends: discovered.length > 0 ? discovered : [...ACTIVE_IONQ_BACKENDS],
    }
  } catch (err) {
    return {
      ok: false,
      status: 502,
      backends: [],
      error: err instanceof Error ? err.message : "Network error contacting IonQ Cloud",
    }
  }
}

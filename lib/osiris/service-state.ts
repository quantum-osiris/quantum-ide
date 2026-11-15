/**
 * What the local OSIRIS service reports about itself and its receipt chains, as a display
 * model. The sources are GET /api/osiris/workbench/status (IDE API `GET /api/v1/meta`) and the
 * terminal command `receipts` (IDE API `GET /api/v1/governance/receipts`).
 *
 * Nothing here is computed in the browser. A response without the shape the contract gives it
 * yields "not connected" or null, and the interface then shows nothing.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export type ServiceSummary =
  | { connected: true; service: string; apiVersion: string; contract: string | null; githubWritesViaApi: boolean }
  | { connected: false; reason: string }

const NOT_CONNECTED = "The local OSIRIS service is not connected."

/** The answer of GET /api/osiris/workbench/status: `{connected: true, backend}` or `{ok: false, error}`. */
export function summariseStatus(httpOk: boolean, body: unknown): ServiceSummary {
  const answer = body as { connected?: unknown; backend?: unknown; error?: unknown } | null
  if (answer === null || typeof answer !== "object") return { connected: false, reason: NOT_CONNECTED }
  if (!httpOk || answer.connected !== true) {
    return { connected: false, reason: typeof answer.error === "string" && answer.error ? answer.error : NOT_CONNECTED }
  }
  const backend = answer.backend as { service?: unknown; api_version?: unknown; contract_sha256?: unknown; github_writes_via_api?: unknown } | null
  if (
    backend === null ||
    typeof backend !== "object" ||
    typeof backend.service !== "string" ||
    typeof backend.api_version !== "string" ||
    typeof backend.github_writes_via_api !== "boolean"
  ) {
    return { connected: false, reason: "The OSIRIS service answered with an unexpected shape." }
  }
  return {
    connected: true,
    service: backend.service,
    apiVersion: backend.api_version,
    contract: typeof backend.contract_sha256 === "string" ? backend.contract_sha256 : null,
    githubWritesViaApi: backend.github_writes_via_api,
  }
}

export interface ChainSummary {
  /** "slice" (simulator runs) or "github" (governance decisions on GitHub proposals). */
  name: "slice" | "github"
  count: number
  /** null when the service did not report it. */
  chainValid: boolean | null
  /** The distinct `evidence_class` values the receipts on this chain carry, sorted. */
  evidenceClasses: string[]
}

export interface ReceiptLine {
  chain: "slice" | "github"
  kind: string
  ts: string
  hash: string
}

export interface ReceiptsSummary {
  chains: ChainSummary[]
  /** The most recent receipts across both chains, newest first. */
  latest: ReceiptLine[]
}

const CHAINS = ["slice", "github"] as const

/** The `receipts` result (`{slice: {chain_valid, count, rows}, github: {count, rows}}`), or null for any other shape. */
export function summariseReceipts(result: unknown, latestCount = 3): ReceiptsSummary | null {
  const payload = result as Record<string, unknown> | null
  if (payload === null || typeof payload !== "object") return null
  const chains: ChainSummary[] = []
  const lines: ReceiptLine[] = []
  for (const name of CHAINS) {
    const chain = payload[name] as { count?: unknown; chain_valid?: unknown; rows?: unknown } | null | undefined
    if (chain === null || chain === undefined || typeof chain !== "object" || typeof chain.count !== "number" || !Array.isArray(chain.rows)) return null
    const evidence = new Set<string>()
    for (const item of chain.rows as unknown[]) {
      const row = item as { kind?: unknown; ts?: unknown; hash?: unknown; payload?: unknown } | null
      if (row === null || typeof row !== "object" || typeof row.kind !== "string" || typeof row.ts !== "string" || typeof row.hash !== "string") return null
      lines.push({ chain: name, kind: row.kind, ts: row.ts, hash: row.hash })
      const evidenceClass = (row.payload as { evidence_class?: unknown } | null | undefined)?.evidence_class
      if (typeof evidenceClass === "string") evidence.add(evidenceClass)
    }
    chains.push({ name, count: chain.count, chainValid: typeof chain.chain_valid === "boolean" ? chain.chain_valid : null, evidenceClasses: [...evidence].sort() })
  }
  // Timestamps are ISO 8601 in UTC, so text order is time order.
  lines.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0))
  return { chains, latest: lines.slice(0, Math.max(0, latestCount)) }
}

export const CHAIN_LABELS: Record<ChainSummary["name"], string> = {
  slice: "Simulator receipts",
  github: "GitHub governance receipts",
}

/** For example "Simulator receipts: 25, chain valid, evidence class SIMULATED". */
export function chainLine(chain: ChainSummary): string {
  const validity = chain.chainValid === null ? "validity not reported" : chain.chainValid ? "chain valid" : "CHAIN NOT VALID"
  const evidence = chain.evidenceClasses.length > 0 ? `, evidence class ${chain.evidenceClasses.join(", ")}` : ""
  return `${CHAIN_LABELS[chain.name]}: ${chain.count}, ${validity}${evidence}`
}

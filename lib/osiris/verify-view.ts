/**
 * Display model for the /verify page. The verdict comes only from `POST /api/pqa/verify`
 * (lib/osiris/pqa-verify.ts); this module checks the reply's shape and words it for people.
 * No imports, erasable TypeScript only, so `node --test` can load it.
 */
export const VERIFY_ROUTE = "/api/pqa/verify"
export const CHECK_NAMES = ["manifest_hash", "results_integrity", "chain_lookup"] as const
export const CHECK_LABEL: Record<(typeof CHECK_NAMES)[number], string> = {
  manifest_hash: "Manifest digest equals experiment_id",
  results_integrity: "Results digest equals expected_results_sha256",
  chain_lookup: "Receipt is in the OSIRIS ledger and binds this experiment",
}
export const STATUS_TEXT: Record<string, string> = {
  INTEGRITY_VERIFIED: "Digests match and a ledger receipt binds them.",
  MISSING_EVIDENCE: "The bundle is incomplete.",
  MALFORMED_MANIFEST: "The manifest is not in the expected shape.",
  MALFORMED_RESULTS: "The results or their digest are not in the expected shape.",
  DIGEST_MISMATCH: "A digest does not match its content.",
  PAYLOAD_TAMPERED: "The content does not match what the receipt recorded.",
  RECEIPT_NOT_IN_LEDGER: "No receipt with that hash is in the connected ledger.",
  RECEIPT_NOT_BOUND: "The receipt exists but does not record this experiment and result.",
  UNAUTHORIZED_ORIGIN: "Cross-origin or non-loopback access to the local receipt ledger was denied.",
  UNSUPPORTED_LEDGER_UNAVAILABLE: "The OSIRIS receipt ledger is not connected here (for example on the public site), so nothing can be verified.",
}

export interface VerifyView {
  verified: boolean
  status: string
  statusText: string
  checks: { name: string; label: string; state: string }[]
  error: string
  disclaimer: string
  experimentId: string | null
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** null when the reply is not a verifier reply. `verified` is true only if the server said exactly true. */
export function parseVerifyReply(v: unknown): VerifyView | null {
  const r = obj(v)
  if (!r || typeof r.status !== "string" || typeof r.verified !== "boolean") return null
  const c = obj(r.checks) ?? {}
  const verified = r.verified === true && r.status === "INTEGRITY_VERIFIED"
  return {
    verified,
    status: r.status.slice(0, 60),
    statusText: STATUS_TEXT[r.status] ?? "Unrecognised status; treated as not verified.",
    checks: CHECK_NAMES.map((n) => ({ name: n, label: CHECK_LABEL[n], state: typeof c[n] === "string" ? (c[n] as string).slice(0, 20) : "NOT_PROVIDED" })),
    error: typeof r.error === "string" ? r.error.slice(0, 400) : "",
    disclaimer: typeof r.disclaimer === "string" ? r.disclaimer.slice(0, 400) : "",
    experimentId: typeof r.experiment_id === "string" ? r.experiment_id.slice(0, 64) : null,
  }
}

/** Parses the pasted bundle locally only to reject non-JSON early; the server does all checks. */
export function readBundle(text: string): { ok: true; body: unknown } | { ok: false; error: string } {
  try {
    const body = JSON.parse(text)
    return obj(body) ? { ok: true, body } : { ok: false, error: "Paste a JSON object." }
  } catch {
    return { ok: false, error: "That is not valid JSON." }
  }
}

export const EXAMPLE_BUNDLE = `{
  "experiment_id": "<sha256 of canonical manifest>",
  "manifest": { },
  "claimed_results": { },
  "expected_results_sha256": "<sha256 of canonical claimed_results>",
  "receipt_hash": "<hash of the OSIRIS receipt that records both>"
}`

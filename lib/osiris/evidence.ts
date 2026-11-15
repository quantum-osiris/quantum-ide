/**
 * Evidence status of the assertions this interface displays, as the project's own claims
 * register records it (osiris_cli.claims.REGISTER in osiris-cli; the IDE API serves it at
 * GET /api/v1/research/claims).
 *
 * CLAIM_VERDICTS is a snapshot of that register read on CLAIMS_AS_OF, for the claims the
 * interface shows without a backend connection. The register is the authority: the terminal
 * command `claims` prints it live, and this file must be updated when it changes.
 *
 * No imports and only erasable TypeScript, so `node --test` can load it.
 */
export const CLAIMS_REGISTER = "osiris_cli.claims.REGISTER"
export const CLAIMS_AS_OF = "2026-11-15"

export const CLAIM_VERDICTS = {
  /** "CCCE metrics measure consciousness, coherence, decoherence and efficiency" */
  CCCE_METRICS: "NOT_MEASURED",
  /** "Lambda-Phi = 2.176435e-8 is a universal memory constant" */
  LAMBDA_PHI: "NOT_MEASURED",
  /** "theta_lock = 51.843 degrees is a resonance or lock angle" */
  THETA_LOCK: "REFUTED",
  /** "Phi = 0.7734 consciousness threshold and phase transition" */
  PHI_THRESHOLD: "ARTIFACT",
  /** "tau-phase coherence anomaly: fidelity oscillates with tau_0 = phi^8, about 46 microseconds" */
  TAU_PHASE: "ARTIFACT",
} as const

export type ClaimId = keyof typeof CLAIM_VERDICTS

/** For example "THETA_LOCK: REFUTED". */
export function claimStatus(id: ClaimId): string {
  return `${id}: ${CLAIM_VERDICTS[id]}`
}

const clip = (value: unknown, max: number): string => {
  const text = typeof value === "string" ? value : ""
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * The response of GET /api/v1/research/claims as terminal text: one entry per claim, in the
 * register's order. The contract requires `source`, `count` and `claims`, and `id`, `statement`
 * and `standing` on each claim; `verdict` is shown when the register supplies it.
 */
export function formatClaimsRegister(payload: unknown): string {
  const data = payload as { source?: unknown; claims?: unknown } | null
  if (!data || typeof data !== "object" || !Array.isArray(data.claims)) {
    return "The claims route returned an unexpected shape; nothing is shown."
  }
  const counts = new Map<string, number>()
  const entries: string[] = []
  for (const item of data.claims as unknown[]) {
    const claim = item as { id?: unknown; statement?: unknown; standing?: unknown; verdict?: unknown } | null
    if (!claim || typeof claim !== "object" || typeof claim.id !== "string" || typeof claim.standing !== "string") {
      return "The claims route returned an unexpected shape; nothing is shown."
    }
    const verdict = typeof claim.verdict === "string" && claim.verdict ? clip(claim.verdict, 24) : "(no verdict)"
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1)
    entries.push(`${verdict} | ${clip(claim.standing, 24)} | ${clip(claim.id, 48)}\n  ${clip(claim.statement, 160)}`)
  }
  const summary = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([verdict, n]) => `${verdict} ${n}`)
    .join(", ")
  const source = clip(data.source, 64) || "claims register"
  return [`Claims register: ${source} (${entries.length} claims)`, `Verdicts: ${summary || "none"}`, "", ...entries].join("\n")
}

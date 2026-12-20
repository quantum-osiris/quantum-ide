/**
 * Governance gate for Tier 2 and Tier 3 CLI commands (app/api/osiris/cli).
 *
 * The only thing that can approve a Tier >= 2 command is a server-signed, single-use
 * approval token (lib/osiris/approval-token.ts) that the route verifies. A flag the browser
 * sends, such as `approvedByHuman: true`, is never an authorization input: a client can set it
 * to anything. When the server has no approval signing secret, nothing at Tier >= 2 can be
 * approved, so the gate fails closed instead of falling back to the browser's flag.
 *
 * This file has no imports and uses only erasable TypeScript, so `node --test` can load it.
 */
export type ApprovalGateDecision =
  | { kind: "not_required" }
  | { kind: "verify_token" }
  | { kind: "refuse"; status: 409 | 503; errorCode: "APPROVAL_TOKEN_REQUIRED" | "APPROVAL_SIGNING_UNCONFIGURED"; message: string }

export function decideApprovalGate(input: {
  tier: number
  command: string
  approvalTokenPresent: boolean
  hmacConfigured: boolean
  /** Accepted for wire compatibility and deliberately ignored: see the file comment. */
  approvedByHuman?: boolean
}): ApprovalGateDecision {
  if (input.tier < 2) return { kind: "not_required" }
  if (!input.hmacConfigured) {
    return {
      kind: "refuse",
      status: 503,
      errorCode: "APPROVAL_SIGNING_UNCONFIGURED",
      message: `Command '${input.command}' is Tier ${input.tier}. Approval signing is not configured on this server, so it cannot be approved here.`,
    }
  }
  if (!input.approvalTokenPresent) {
    return {
      kind: "refuse",
      status: 409,
      errorCode: "APPROVAL_TOKEN_REQUIRED",
      message: `Command '${input.command}' is Tier ${input.tier} and requires explicit human approval with a signed approvalToken.`,
    }
  }
  return { kind: "verify_token" }
}

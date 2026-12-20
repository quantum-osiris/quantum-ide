/**
 * Whether a request may use credentials that belong to the server operator (for example a
 * GOOGLE_REFRESH_TOKEN in the server's environment) rather than credentials the caller sent.
 *
 * Operator credentials act as the operator. A public, unauthenticated route must never lend
 * them to an anonymous caller, so they are usable only on a non-Vercel server reached on a
 * loopback address by this application's own origin (the same rule as the local workbench).
 *
 * Only erasable TypeScript and a relative import, so `node --test` can load it.
 */
import { checkLocalOrigin } from "./local-origin.ts"

export function mayUseOperatorCredentials(input: {
  env: Record<string, string | undefined>
  host: string | null
  origin: string | null
}): { ok: true } | { ok: false; reason: string } {
  if (input.env.VERCEL === "1") {
    return { ok: false, reason: "Operator credentials are disabled on this public deployment." }
  }
  const verdict = checkLocalOrigin(input.host, input.origin)
  if (!verdict.ok) return { ok: false, reason: verdict.reason }
  return { ok: true }
}

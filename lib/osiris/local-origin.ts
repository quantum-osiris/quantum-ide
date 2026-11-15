/**
 * Who may call the routes that reach the local OSIRIS service (app/api/osiris/workbench/*).
 *
 * 1. The request must arrive on a loopback address: its Host header names localhost,
 *    127.0.0.1 or [::1]. A page on another site that points its own name at 127.0.0.1
 *    (DNS rebinding) still sends its own name as Host, so it is refused.
 * 2. If the request carries an Origin header, which browsers send on every POST and on every
 *    cross-origin request, it must be this application on that same address.
 *
 * The Host header is used rather than `new URL(req.url)`: Next.js builds req.url with the
 * hostname "localhost" whatever address the browser used, so comparing Origin with it refused
 * the application's own pages when they were opened at http://127.0.0.1:<port>.
 *
 * This file has no imports and uses only erasable TypeScript, so `node --test` can load it.
 */
export const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"] as const

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/

export type OriginVerdict = { ok: true } | { ok: false; reason: string }

export function checkLocalOrigin(host: string | null, origin: string | null): OriginVerdict {
  const address = (host ?? "").toLowerCase()
  if (!LOOPBACK_HOST.test(address)) {
    return { ok: false, reason: "The OSIRIS workbench answers on a loopback address only (localhost, 127.0.0.1 or [::1])." }
  }
  if (origin === null) return { ok: true }
  const caller = origin.toLowerCase()
  // The scheme is not in the Host header; one port serves either http or https, never both.
  if (caller === `http://${address}` || caller === `https://${address}`) return { ok: true }
  return { ok: false, reason: "Cross-origin request denied." }
}

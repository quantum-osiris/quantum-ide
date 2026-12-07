import { NextResponse, type NextRequest } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Safe 307 query-preserving OAuth callback alias:
 * Forwards `/api/integrations/zenodo/callback?...` to canonical
 * `/api/osiris/oauth/zenodo/callback?...` with `via_alias=integrations` so
 * Zenodo OAuth applications configured with either Redirect URI succeed cleanly
 * under RFC 6749 §4.1.3 while preserving the `osiris_oauth_zenodo` (`path: "/"`)
 * CSRF state cookie.
 */
export async function GET(request: NextRequest) {
  const incoming = new URL(request.url)
  const target = new URL("/api/osiris/oauth/zenodo/callback", incoming.origin)
  incoming.searchParams.forEach((value, key) => {
    target.searchParams.set(key, value)
  })
  if (!target.searchParams.has("via_alias")) {
    target.searchParams.set("via_alias", "integrations")
  }
  const response = NextResponse.redirect(target.toString(), 307)
  response.headers.set("Cache-Control", "no-store")
  return response
}

import { NextResponse, type NextRequest } from "next/server"
import { resolveCanonicalOAuthOrigin } from "@/lib/osiris/oauth-providers"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Safe 307 query-preserving OAuth callback alias:
 * Forwards `/api/integrations/zenodo/callback?...` to canonical
 * `https://www.quantumagentlab.com/api/osiris/oauth/zenodo/callback?...` with
 * `via_alias=integrations` while preserving `.quantumagentlab.com` (`path: "/"`)
 * CSRF state cookies and RFC 6749 §4.1.3 `redirect_uri` provenance.
 */
export async function GET(request: NextRequest) {
  const incoming = new URL(request.url)
  const canonicalOrigin = resolveCanonicalOAuthOrigin(incoming)
  const target = new URL("/api/osiris/oauth/zenodo/callback", canonicalOrigin)
  incoming.searchParams.forEach((value, key) => {
    target.searchParams.set(key, value)
  })
  if (!target.searchParams.has("via_alias")) {
    target.searchParams.set("via_alias", "integrations")
  }
  if (incoming.hostname.toLowerCase() === "quantumagentlab.com" && !target.searchParams.has("alias_origin")) {
    target.searchParams.set("alias_origin", "apex")
  }
  const response = NextResponse.redirect(target.toString(), 307)
  response.headers.set("Cache-Control", "no-store")
  return response
}

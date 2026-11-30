import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import { authPath, isProtectedWorkspacePath, workspaceConfig } from "./config"

function signInRedirect(
  request: NextRequest,
  response: NextResponse,
  error?: "workspace_unconfigured",
) {
  const url = request.nextUrl.clone()
  url.pathname = authPath
  url.search = ""
  url.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`)
  if (error) url.searchParams.set("error", error)

  const redirect = NextResponse.redirect(url)
  for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie)
  redirect.headers.set("Cache-Control", "private, no-store")
  return redirect
}

export async function refreshWorkspaceSession(request: NextRequest) {
  let response = NextResponse.next({ request })
  const protectedPage = isProtectedWorkspacePath(request.nextUrl.pathname)
  const config = workspaceConfig()
  if (!config) {
    if (protectedPage) return signInRedirect(request, response, "workspace_unconfigured")
    response.headers.set("Cache-Control", "private, no-store")
    return response
  }

  const client = createServerClient(config.url, config.key, {
    cookieOptions: config.cookieOptions,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(updates, headers) {
        for (const { name, value } of updates) request.cookies.set(name, value)
        response = NextResponse.next({ request })
        for (const { name, value, options } of updates) response.cookies.set(name, value, options)
        for (const [name, value] of Object.entries(headers)) response.headers.set(name, value)
      },
    },
  })

  // Keep this immediately after client creation. It verifies the JWT and refreshes stale cookies.
  const { data, error } = await client.auth.getClaims()

  if (protectedPage && (error || !data?.claims?.sub)) {
    return signInRedirect(request, response)
  }

  response.headers.set("Cache-Control", "private, no-store")
  return response
}

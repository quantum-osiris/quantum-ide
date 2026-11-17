import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import { workspaceConfig } from "./config"

export async function refreshWorkspaceSession(request: NextRequest) {
  let response = NextResponse.next({ request })
  const config = workspaceConfig()
  if (config) {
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
    await client.auth.getClaims()
  }
  response.headers.set("Cache-Control", "private, no-store")
  return response
}

import "server-only"

import { createServerClient } from "@supabase/ssr"
import { cookies, headers } from "next/headers"
import { workspaceConfig } from "./config"

export async function workspaceClient({ writable = false } = {}) {
  let host: string | null = null
  try {
    const headerStore = await headers()
    host = headerStore.get("x-forwarded-host") ?? headerStore.get("host")
  } catch {
    host = null
  }

  const config = workspaceConfig(host)
  if (!config) return null

  const cookieStore = await cookies()
  return createServerClient(config.url, config.key, {
    cookieOptions: config.cookieOptions,
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(updates) {
        if (!writable) return // The request proxy refreshes the cookies before page rendering.
        for (const { name, value, options } of updates) cookieStore.set(name, value, options)
      },
    },
  })
}

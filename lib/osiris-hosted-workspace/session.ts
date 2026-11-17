import "server-only"

import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"
import { workspaceConfig } from "./config"

export async function workspaceClient({ writable = false } = {}) {
  const config = workspaceConfig()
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

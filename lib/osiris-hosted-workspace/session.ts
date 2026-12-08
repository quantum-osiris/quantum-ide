import "server-only"

import { createServerClient } from "@supabase/ssr"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { cookies, headers } from "next/headers"
import { extractBearerToken } from "@/lib/osiris/grounding-corpus"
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

/**
 * Resolves a Postgres-RLS-enforced Supabase client from either:
 *   1. Native mobile `Authorization: Bearer <user_jwt>` header (using strictly the
 *      publishable anon key `sb_publishable_*` + user JWT — NEVER a secret/service-role key), or
 *   2. Browser SSR cookie session (`workspaceClient`).
 */
export async function workspaceClientForRequest(
  request: Request,
  { writable = false }: { writable?: boolean } = {},
): Promise<{ supabase: SupabaseClient; bearerToken: string | null } | null> {
  const bearerToken = extractBearerToken(request.headers.get("authorization"))
  if (bearerToken) {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host")
    const config = workspaceConfig(host)
    if (!config) return null
    const supabase = createClient(config.url, config.key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    })
    return { supabase, bearerToken }
  }

  const cookieClient = await workspaceClient({ writable })
  if (!cookieClient) return null
  return { supabase: cookieClient, bearerToken: null }
}

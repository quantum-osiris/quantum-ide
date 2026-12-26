"use client"

import { createBrowserClient } from "@supabase/ssr"
import type { SupabaseClient } from "@supabase/supabase-js"
import { resolveBrowserSupabaseConfig } from "./browser-config"
import { sharedCookieDomain } from "./config"

let singletonClient: SupabaseClient | null = null
let authListenerAttached = false

/**
 * Returns a single shared Supabase browser client configured for OSIRIS Realtime
 * (Postgres Changes + private Broadcast channels) with auth token refresh wired in.
 * Returns `null` safely during SSR or when public Supabase env vars are unconfigured.
 */
export function getOsirisRealtimeClient(): SupabaseClient | null {
  if (process.env.OSIRIS_NATIVE_NEON === "1" || typeof window === "undefined") return null

  const config = resolveBrowserSupabaseConfig({
    workspaceUrl: process.env.OSIRIS_PUBLIC_WORKSPACE_SUPABASE_URL,
    workspaceKey: process.env.OSIRIS_PUBLIC_WORKSPACE_SUPABASE_PUBLISHABLE_KEY,
    publicUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    publicKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    publicAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  })

  if (!config) return null

  if (!singletonClient) {
    const domain = sharedCookieDomain(window.location.hostname)
    singletonClient = createBrowserClient(config.url, config.key, {
      cookieOptions: {
        httpOnly: false,
        sameSite: "lax",
        secure: window.location.protocol === "https:",
        ...(domain ? { domain } : {}),
      },
      realtime: {
        params: {
          eventsPerSecond: 20,
        },
        heartbeatIntervalMs: 15_000,
        reconnectAfterMs: (tries: number) => Math.min(1000 * 2 ** tries, 15_000),
      },
    })
  }

  if (!authListenerAttached) {
    authListenerAttached = true
    singletonClient.auth.onAuthStateChange((_event, session) => {
      singletonClient?.realtime.setAuth(session?.access_token ?? null)
    })
  }

  return singletonClient
}
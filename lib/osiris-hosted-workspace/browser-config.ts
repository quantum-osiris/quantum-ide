/**
 * Picks the browser's Supabase URL + key as a matched pair. The server session's pair
 * (OSIRIS_WORKSPACE_SUPABASE_*, exposed via next.config `env`) wins so the browser and the
 * server always talk to the same Supabase project; the NEXT_PUBLIC_* pair is only a fallback.
 */
export function resolveBrowserSupabaseConfig(env: {
  workspaceUrl?: string
  workspaceKey?: string
  publicUrl?: string
  publicKey?: string
  publicAnonKey?: string
}): { url: string; key: string } | null {
  const workspaceUrl = env.workspaceUrl?.trim()
  const workspaceKey = env.workspaceKey?.trim()
  if (workspaceUrl && workspaceKey?.startsWith("sb_publishable_")) {
    return { url: workspaceUrl, key: workspaceKey }
  }

  const url = env.publicUrl?.trim()
  const key = env.publicKey?.trim() || env.publicAnonKey?.trim() || ""
  // A secret key must never reach the browser, even if it was misplaced in a NEXT_PUBLIC_ variable.
  if (!url || !key || key.startsWith("sb_secret_")) return null
  return { url, key }
}

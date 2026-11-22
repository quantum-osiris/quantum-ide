export const workspacePath = "/mission-control/workspace"
export const signInPath = `${workspacePath}/sign-in`
export const developerPath = "/mission-control/developer"

export function workspaceConfig() {
  const url = process.env.OSIRIS_WORKSPACE_SUPABASE_URL
  const key = process.env.OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key?.startsWith("sb_publishable_")) return null

  return {
    url,
    key,
    cookieOptions: {
      // Not httpOnly: the workbench, Copilot and Realtime run Supabase's browser client, which reads the session
      // from document.cookie. An httpOnly session (set by OAuth/SSO, Mission Control sign-in and every proxy
      // refresh) left signed-in users looking signed out in the browser. This is @supabase/ssr's default.
      httpOnly: false,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production",
    },
  }
}

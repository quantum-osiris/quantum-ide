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
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production",
    },
  }
}

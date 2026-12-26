export const workspacePath = "/mission-control/workspace"
export const signInPath = `${workspacePath}/sign-in`
export const developerPath = "/mission-control/developer"
export const authPath = "/auth"

// Exact routes only. Legacy pages, capture history and queue endpoints
// still require the previous account and must never inherit a Neon session.
export const neonAccountPages = [
  { href: "/ide-platform/settings", label: "Workspace settings" },
  { href: "/ide-platform/integrations", label: "Integrations" },
] as const

const nativeApis = new Set([
  "approvals", "audit/export", "audit-export", "auth/sso-lookup", "benchmarks",
  "capabilities", "cli", "copilot", "copilot/sessions", "execution-receipts",
  "integrations", "models", "onboarding", "org/governance", "projects",
  "providers/test", "research-projects", "research-radar", "sync", "usage",
].map(path => "/api/osiris/" + path))

export function workspaceAuthRoute(path: string, backend: string | undefined) {
  if (backend === "neon") {
    if (neonAccountPages.some(page => page.href === path)) return "neon-page"
    if (nativeApis.has(path)) return "neon-api"
  }
  return "legacy"
}

/**
 * Public read-only guest workspace view: Multi-QPU Decision/Benchmark Matrix (/ide-platform/terminal).
 * Mutating or compute-spending actions remain gated behind /api/** auth and inline sign-in CTAs.
 */
export const publicGuestWorkspacePaths = [
  "/ide-platform/terminal",
] as const

const protectedPagePrefixes = [
  workspacePath,
  developerPath,
  "/ide-platform",
  "/workspace",
] as const

export function isProtectedWorkspacePath(pathname: string) {
  // Keep the legacy Mission Control form reachable while newer sign-in flows use /auth.
  if (pathname === signInPath || pathname.startsWith(`${signInPath}/`)) return false

  if (
    publicGuestWorkspacePaths.some(
      (guestPath) => pathname === guestPath || pathname.startsWith(`${guestPath}/`),
    )
  ) {
    return false
  }

  return protectedPagePrefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

/**
 * Returns `.quantumagentlab.com` strictly when serving on `quantumagentlab.com` or any
 * subdomain (`www.quantumagentlab.com`), leaving `localhost` and `*.vercel.app` host-scoped.
 */
export function sharedCookieDomain(hostname?: string | null): string | undefined {
  const clean = (hostname ?? "").trim().toLowerCase().split(",")[0]?.trim().split(":")[0] ?? ""
  if (clean === "quantumagentlab.com" || clean.endsWith(".quantumagentlab.com")) {
    return ".quantumagentlab.com"
  }
  return undefined
}

export function workspaceConfig(hostname?: string | null) {
  const url = (
    process.env.OSIRIS_WORKSPACE_SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    process.env.SUPABASE_URL
  )?.trim()
  const key = [
    process.env.OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    process.env.SUPABASE_PUBLISHABLE_KEY,
  ]
    .map((candidate) => candidate?.trim())
    .find((candidate) => candidate?.startsWith("sb_publishable_"))
  if (!url || !key) return null

  const domain = sharedCookieDomain(hostname)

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
      ...(domain ? { domain } : {}),
    },
  }
}

import type { NextRequest } from "next/server"
import { refreshWorkspaceSession } from "@/lib/osiris-hosted-workspace/proxy"

export function proxy(request: NextRequest) {
  return refreshWorkspaceSession(request)
}

export const config = {
  matcher: [
    "/auth/:path*",
    "/mission-control/workspace/:path*",
    "/mission-control/developer/:path*",
    "/ide-platform/:path*",
    "/workspace/:path*",
    "/api/osiris/:path*",
  ],
}

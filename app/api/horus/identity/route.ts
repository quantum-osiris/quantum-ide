import { StorageError } from "@/lib/neon/database"
import { horusError, horusIdentity } from "@/lib/neon/horus-identity"
import { horusJson, publicScope, requireHorusOrigin } from "@/lib/neon/horus-access"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams
    if (query.size !== Number(query.has("orgId")) + Number(query.has("workspaceId"))) {
      return horusJson({ error: "INVALID_QUERY" }, 400)
    }
    // The public shell probes optional workspace availability on every visit.
    // A disabled adapter is a valid guest state and carries no principal.
    requireHorusOrigin(request)
    if (!process.env.NEON_AUTH_BASE_URL) return horusJson({ configured: false })
    const identity = await horusIdentity(request, {
      orgId: query.get("orgId") ?? undefined, workspaceId: query.get("workspaceId") ?? undefined,
    })
    return horusJson(publicScope(identity))
  } catch (error) {
    if (error instanceof StorageError && error.status === 401) {
      return horusJson({ error: "UNAUTHORIZED", emailOtp: process.env.HORUS_NEON_OTP === "1" }, 401)
    }
    return horusError(error)
  }
}

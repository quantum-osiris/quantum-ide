import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import {
  GOOGLE_PLAYGROUND_REDIRECT_URI,
  GOOGLE_READONLY_SCOPES,
  GoogleReadonlyImportError,
  exchangeGoogleRefreshToken,
  importGoogleDriveReadonly,
  listGoogleDriveReadonly,
  resolveServerGoogleOAuthEnv,
} from "@/lib/osiris/google-readonly-import"
import { mayUseOperatorCredentials } from "@/lib/osiris/server-credential-gate"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

const RequestSchema = z.object({
  action: z.enum(["list", "notebooks", "import"]),
  accessToken: z.string().max(4096).optional(),
  refreshToken: z.string().max(4096).optional(),
  query: z.string().max(160).optional(),
  fileId: z.string().max(128).optional(),
  pageSize: z.number().int().min(1).max(50).optional(),
})

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET() {
  const envCfg = resolveServerGoogleOAuthEnv()
  const serverRefreshConfigured = Boolean(
    envCfg.clientId && envCfg.clientSecret && envCfg.refreshToken,
  )
  const serverAccessConfigured = Boolean(envCfg.accessToken)
  return jsonNoStore({
    schema: "osiris.google-readonly-status.v1",
    serverConfigured: serverRefreshConfigured || serverAccessConfigured,
    authMode: serverRefreshConfigured
      ? "server_refresh_token"
      : serverAccessConfigured
        ? "server_access_token"
        : "ephemeral_client_token",
    oauthPlaygroundRedirectUri: GOOGLE_PLAYGROUND_REDIRECT_URI,
    readonlyScopes: GOOGLE_READONLY_SCOPES,
    persistsTokensToDatabase: false,
  })
}

export async function POST(request: NextRequest) {
  const rawText = await request.text().catch(() => "")
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload exceeds maximum size limit", error_code: "PAYLOAD_TOO_LARGE" }, 413)
  }

  let rawBody: unknown
  try {
    rawBody = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body", error_code: "INVALID_JSON" }, 400)
  }

  const parsed = RequestSchema.safeParse(rawBody)
  if (!parsed.success) {
    return jsonNoStore(
      { error: "Invalid Google read-only request", error_code: "VALIDATION_FAILED" },
      400,
    )
  }

  const { action, accessToken, refreshToken, query, fileId, pageSize } = parsed.data
  // This route has no sign-in. The operator's own Google credentials (server environment) are lent
  // only to a loopback request on a non-Vercel server; anyone else must bring their own token.
  const operatorGate = mayUseOperatorCredentials({
    env: process.env,
    host: request.headers.get("host"),
    origin: request.headers.get("origin"),
  })
  const serverEnv = resolveServerGoogleOAuthEnv()
  const envCfg = operatorGate.ok
    ? serverEnv
    : { clientId: "", clientSecret: "", refreshToken: "", accessToken: "" }

  try {
    let resolvedAccessToken = (accessToken ?? "").trim()
    if (!resolvedAccessToken) {
      const candidateRefresh = (refreshToken ?? "").trim() || envCfg.refreshToken
      if (candidateRefresh && envCfg.clientId && envCfg.clientSecret) {
        resolvedAccessToken = await exchangeGoogleRefreshToken({
          clientId: envCfg.clientId,
          clientSecret: envCfg.clientSecret,
          refreshToken: candidateRefresh,
        })
      } else if (envCfg.accessToken) {
        resolvedAccessToken = envCfg.accessToken
      }
    }

    if (!resolvedAccessToken) {
      return jsonNoStore(
        {
          error:
            "Provide an ephemeral read-only Google OAuth access token (drive.readonly / notebooks.readonly), or configure GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN on the local server.",
          error_code: "MISSING_ACCESS_TOKEN",
        },
        401,
      )
    }

    if (action === "list" || action === "notebooks") {
      const files = await listGoogleDriveReadonly({
        accessToken: resolvedAccessToken,
        query,
        notebooksOnly: action === "notebooks",
        pageSize,
      })
      return jsonNoStore({
        ok: true,
        action,
        files,
      })
    }

    const imported = await importGoogleDriveReadonly({
      accessToken: resolvedAccessToken,
      fileId: fileId ?? "",
    })
    return jsonNoStore({
      ok: true,
      action: "import",
      ...imported,
    })
  } catch (err) {
    if (err instanceof GoogleReadonlyImportError) {
      return jsonNoStore({ error: err.message, error_code: err.code }, err.httpStatus)
    }
    return jsonNoStore(
      {
        error: err instanceof Error ? err.message : "Google read-only import failed",
        error_code: "GOOGLE_IMPORT_ERROR",
      },
      500,
    )
  }
}

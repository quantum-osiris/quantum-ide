/**
 * Read-Only Google Drive & Colab/Jupyter Notebooks Knowledge Importer
 * (`osiris.google-readonly-import.v1`).
 *
 * Uses only erasable TypeScript so both Next.js 16 route handlers and `node --test`
 * import it directly without a transpile step.
 *
 * Invariants enforced (I2, I7, I9, I12, I14, I15, L14):
 * - Read-only HTTP GET for all Google Drive / Notebooks data calls (`drive.readonly`,
 *   `notebooks.readonly`); POST is permitted exclusively to `oauth2.googleapis.com/token`
 *   to exchange a refresh token in memory.
 * - Secret-shaped filenames (`.env*`, `*apikey*.json`, `*secret*`, `*.pem`, `*.key`,
 *   `id_ed25519*`) are rejected before any media download.
 * - Credential tokens inside fetched text or `.ipynb` cell outputs (`ya29.*`, `1//*`,
 *   `4/0A*`, `GOCSPX-*`, `AIza*`, `sk-*`, `ghp_*`, `sb_secret_*`, JWTs, PEM blocks)
 *   are scrubbed to `[REDACTED:<KIND>:sha256:<10hex>]` before hashing or returning.
 * - Every import mints a deterministic RFC 8785 JCS SHA-256 receipt labeled
 *   `CLASSICAL_SIMULATOR`, `hardware: false`, `learnable: false`, `training_eligible: false`.
 */

import { createHash } from "node:crypto"
import { jcsSha256Hex } from "./jcs.ts"
import { OSIRIS_HTTP_USER_AGENT } from "./oauth-providers.ts"
import { sanitizeExternalText } from "./research-radar.ts"

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
export const GOOGLE_DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
export const GOOGLE_PLAYGROUND_REDIRECT_URI = "https://developers.google.com/oauthplayground"

export const GOOGLE_READONLY_SCOPES = [
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/notebooks.readonly",
  "https://www.googleapis.com/auth/gmail.readonly",
] as const

export const MAX_GOOGLE_IMPORT_BYTES = 2 * 1024 * 1024
const GOOGLE_FETCH_TIMEOUT_MS = 8_000
const FILE_ID_RE = /^[A-Za-z0-9_-]{3,128}$/

const WRITE_SCOPE_MARKERS = [
  "auth/drive.file",
  "auth/drive.appdata",
  "auth/gmail.modify",
  "auth/gmail.send",
  "auth/gmail.compose",
  "auth/cloud-platform",
] as const

const ALLOWED_ENV_TEMPLATES = new Set([".env.example", ".env.sample", ".env.template"])

const FORBIDDEN_FILENAME_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\..+)?$/i,
  /^envdotlocal/i,
  /apikey.*\.json$/i,
  /credentials/i,
  /secret/i,
  /token/i,
  /^id_(?:rsa|ed25519)/i,
  /\.(?:pem|key|age|p12|pfx|keystore|jks)$/i,
  /^\.netrc$/i,
]

const SECRET_TOKEN_PATTERNS: ReadonlyArray<{ kind: string; regex: RegExp }> = [
  { kind: "GOOGLE_ACCESS_TOKEN", regex: /\bya29\.[A-Za-z0-9_.-]{20,}/g },
  { kind: "GOOGLE_REFRESH_TOKEN", regex: /\b1\/\/[A-Za-z0-9_-]{20,}/g },
  { kind: "GOOGLE_AUTH_CODE", regex: /\b4\/0A[A-Za-z0-9_-]{20,}/g },
  { kind: "GOOGLE_CLIENT_SECRET", regex: /\bGOCSPX-[A-Za-z0-9_-]{16,}/g },
  { kind: "GOOGLE_API_KEY", regex: /\bAIza[0-9A-Za-z_-]{30,}/g },
  {
    kind: "SUPABASE_KEY",
    regex: /\b(?:sbp_[A-Za-z0-9]{20,}|sb_(?:secret|publishable)_[A-Za-z0-9_-]{16,})/g,
  },
  { kind: "GITHUB_TOKEN", regex: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g },
  { kind: "API_SECRET", regex: /\b(?:sk-[A-Za-z0-9_-]{20,}|vcp_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{30,})/g },
  { kind: "JWT", regex: /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/g },
  {
    kind: "PRIVATE_KEY",
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
]

const DRIVE_EXPORT_MIMES: Record<string, { exportMime: string; ext: string }> = {
  "application/vnd.google-apps.document": { exportMime: "text/plain", ext: ".txt" },
  "application/vnd.google-apps.spreadsheet": { exportMime: "text/csv", ext: ".csv" },
  "application/vnd.google-apps.presentation": { exportMime: "text/plain", ext: ".txt" },
}

export class GoogleReadonlyImportError extends Error {
  readonly code: string
  readonly httpStatus: number

  constructor(code: string, message: string, httpStatus = 400) {
    super(message)
    this.name = "GoogleReadonlyImportError"
    this.code = code
    this.httpStatus = httpStatus
  }
}

export interface GoogleDriveItemSummary {
  id: string
  name: string
  mimeType: string
  modifiedTime: string
  isNotebook: boolean
  blockedSecretName: boolean
}

export interface GoogleReadonlyImportReceipt {
  schema: "osiris.google-readonly-import.v1"
  file_id: string
  source_name: string
  mime_type: string
  is_notebook: boolean
  detected_format: "dna_lang" | "openqasm3" | "notebook_markdown" | "plain_text"
  byte_length: number
  content_sha256: string
  redactions_applied: number
  execution_class: "CLASSICAL_SIMULATOR"
  hardware: false
  learnable: false
  training_eligible: false
  imported_at_utc: string
}

export interface GoogleReadonlyImportResult {
  content: string
  extractedCircuitSource: string | null
  receipt: GoogleReadonlyImportReceipt
  receipt_sha256: string
}

export function sha256HexUtf8(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex")
}

export function isForbiddenSecretFilename(name: string): boolean {
  const base = (name || "").trim().split(/[\\/]/).pop() ?? ""
  if (!base) return true
  const low = base.toLowerCase()
  if (ALLOWED_ENV_TEMPLATES.has(low)) return false
  return FORBIDDEN_FILENAME_PATTERNS.some((rx) => rx.test(low))
}

export function scrubGoogleSecretTokens(text: string): {
  cleanText: string
  redactionsApplied: number
} {
  if (!text) return { cleanText: "", redactionsApplied: 0 }
  let redactionsApplied = 0
  let out = text
  for (const { kind, regex } of SECRET_TOKEN_PATTERNS) {
    out = out.replace(regex, (matched) => {
      redactionsApplied += 1
      const fp = sha256HexUtf8(matched).slice(0, 10)
      return `[REDACTED:${kind}:sha256:${fp}]`
    })
  }
  return { cleanText: out, redactionsApplied }
}

export function validateReadonlyGoogleScopes(scopeStr?: string | null): void {
  const tokens = (scopeStr ?? "")
    .split(/\s+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  for (const tok of tokens) {
    if (tok.endsWith("/auth/drive") || tok.endsWith("/auth/gmail")) {
      throw new GoogleReadonlyImportError(
        "WRITE_SCOPE_REJECTED",
        `Refusing non-readonly Google OAuth scope '${tok}'. Authorize *.readonly scopes only.`,
        403,
      )
    }
    for (const marker of WRITE_SCOPE_MARKERS) {
      if (tok.includes(marker)) {
        throw new GoogleReadonlyImportError(
          "WRITE_SCOPE_REJECTED",
          `Refusing write-capable Google OAuth scope '${tok}'. Authorize *.readonly scopes only.`,
          403,
        )
      }
    }
  }
}

export function detectQuantumCircuitBlock(text: string): {
  detectedFormat: "dna_lang" | "openqasm3" | "plain_text"
  extractedCircuitSource: string | null
} {
  const trimmed = text.trim()
  if (/\borganism\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/.test(trimmed)) {
    return { detectedFormat: "dna_lang", extractedCircuitSource: trimmed }
  }
  if (/\bOPENQASM\s+[23](?:\.\d+)?\s*;/.test(trimmed)) {
    return { detectedFormat: "openqasm3", extractedCircuitSource: trimmed }
  }
  return { detectedFormat: "plain_text", extractedCircuitSource: null }
}

export function parseIpynbToAttributableMarkdown(
  rawJsonText: string,
  notebookTitle = "Notebook",
): {
  markdown: string
  redactionsApplied: number
  extractedCircuitSource: string | null
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJsonText)
  } catch {
    throw new GoogleReadonlyImportError(
      "INVALID_IPYNB_JSON",
      "Notebook payload is malformed or truncated JSON.",
      422,
    )
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !Array.isArray((parsed as { cells?: unknown }).cells)
  ) {
    throw new GoogleReadonlyImportError(
      "INVALID_IPYNB_SCHEMA",
      "Notebook payload is missing a valid 'cells' array.",
      422,
    )
  }

  const safeTitle = sanitizeExternalText(notebookTitle, 160) || "Notebook"
  const sections: string[] = [`# ${safeTitle}`]
  let totalRedactions = 0
  let firstCircuit: string | null = null

  const cells = (parsed as { cells: unknown[] }).cells
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i]
    if (!cell || typeof cell !== "object") continue
    const rec = cell as { cell_type?: unknown; source?: unknown }
    const cellType = typeof rec.cell_type === "string" ? rec.cell_type.toLowerCase() : "unknown"
    const rawSrc = Array.isArray(rec.source)
      ? rec.source.map((line) => String(line ?? "")).join("")
      : typeof rec.source === "string"
        ? rec.source
        : ""
    const { cleanText, redactionsApplied } = scrubGoogleSecretTokens(rawSrc.trim())
    totalRedactions += redactionsApplied
    if (!cleanText) continue

    if (!firstCircuit) {
      const detected = detectQuantumCircuitBlock(cleanText)
      if (detected.extractedCircuitSource) {
        firstCircuit = detected.extractedCircuitSource
      }
    }

    if (cellType === "markdown") {
      sections.push(cleanText)
    } else if (cellType === "code") {
      sections.push(`## Cell ${i + 1} (code)\n\n\`\`\`python\n${cleanText}\n\`\`\``)
    } else {
      sections.push(`## Cell ${i + 1} (${sanitizeExternalText(cellType, 32) || "raw"})\n\n${cleanText}`)
    }
  }

  return {
    markdown: `${sections.join("\n\n").trim()}\n`,
    redactionsApplied: totalRedactions,
    extractedCircuitSource: firstCircuit,
  }
}

export function resolveServerGoogleOAuthEnv(
  env: Record<string, string | undefined> = process.env,
): {
  clientId: string
  clientSecret: string
  refreshToken: string
  accessToken: string
} {
  return {
    clientId: (env.GOOGLE_OAUTH_CLIENT_ID || env.GOOGLE_CLIENT_ID || env.OSIRIS_GOOGLE_CLIENT_ID || "").trim(),
    clientSecret: (
      env.GOOGLE_OAUTH_CLIENT_SECRET ||
      env.GOOGLE_CLIENT_SECRET ||
      env.OSIRIS_GOOGLE_CLIENT_SECRET ||
      ""
    ).trim(),
    refreshToken: (env.GOOGLE_REFRESH_TOKEN || env.OSIRIS_GOOGLE_REFRESH_TOKEN || "").trim(),
    accessToken: (env.GOOGLE_ACCESS_TOKEN || env.OSIRIS_GOOGLE_ACCESS_TOKEN || "").trim(),
  }
}

export async function exchangeGoogleRefreshToken(options: {
  clientId: string
  clientSecret: string
  refreshToken: string
  fetchImpl?: typeof fetch
}): Promise<string> {
  const fetchFn = options.fetchImpl ?? fetch
  if (!options.clientId || !options.clientSecret || !options.refreshToken) {
    throw new GoogleReadonlyImportError(
      "GOOGLE_OAUTH_UNCONFIGURED",
      "Provide a read-only Google OAuth access token, or configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET for refresh-token exchange.",
      400,
    )
  }

  const body = new URLSearchParams({
    client_id: options.clientId,
    client_secret: options.clientSecret,
    refresh_token: options.refreshToken,
    grant_type: "refresh_token",
  })

  const resp = await fetchFn(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": OSIRIS_HTTP_USER_AGENT,
    },
    body: body.toString(),
    signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS),
  })

  if (!resp.ok) {
    throw new GoogleReadonlyImportError(
      "TOKEN_REFRESH_FAILED",
      `Google OAuth refresh-token exchange returned HTTP ${resp.status}.`,
      502,
    )
  }

  const payload = (await resp.json().catch(() => null)) as {
    access_token?: unknown
    scope?: unknown
  } | null
  if (!payload || typeof payload.access_token !== "string" || !payload.access_token.trim()) {
    throw new GoogleReadonlyImportError(
      "MISSING_ACCESS_TOKEN",
      "Google OAuth token endpoint did not return an access_token.",
      502,
    )
  }
  if (typeof payload.scope === "string") {
    validateReadonlyGoogleScopes(payload.scope)
  }
  return payload.access_token.trim()
}

export async function listGoogleDriveReadonly(options: {
  accessToken: string
  query?: string
  notebooksOnly?: boolean
  pageSize?: number
  fetchImpl?: typeof fetch
}): Promise<GoogleDriveItemSummary[]> {
  const fetchFn = options.fetchImpl ?? fetch
  const token = options.accessToken.trim()
  if (!token) {
    throw new GoogleReadonlyImportError("MISSING_ACCESS_TOKEN", "Google OAuth access token is required.", 401)
  }

  const bounded = Math.max(1, Math.min(Number(options.pageSize ?? 20) || 20, 50))
  const clauses = ["trashed = false"]
  if (options.notebooksOnly) {
    clauses.push("(mimeType = 'application/vnd.google.colaboratory' or name contains '.ipynb')")
  }
  const cleanQuery = (options.query ?? "").trim()
  if (cleanQuery) {
    const escaped = cleanQuery.replace(/\\/g, "\\\\").replace(/'/g, "\\'")
    clauses.push(`name contains '${escaped}'`)
  }

  const params = new URLSearchParams({
    q: clauses.join(" and "),
    pageSize: String(bounded),
    fields: "files(id,name,mimeType,modifiedTime)",
    orderBy: "modifiedTime desc",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  })

  const resp = await fetchFn(`${GOOGLE_DRIVE_API_BASE}/files?${params.toString()}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": OSIRIS_HTTP_USER_AGENT,
    },
    signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS),
  })

  if (!resp.ok) {
    throw new GoogleReadonlyImportError(
      "DRIVE_LIST_FAILED",
      `Google Drive read-only list failed with HTTP ${resp.status}. Verify drive.readonly scope and token validity.`,
      resp.status === 401 || resp.status === 403 ? resp.status : 502,
    )
  }

  const data = (await resp.json().catch(() => null)) as { files?: unknown[] } | null
  const files = Array.isArray(data?.files) ? data.files : []

  return files
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
    .map((f) => {
      const rawName = typeof f.name === "string" ? f.name : "Untitled"
      const safeName = sanitizeExternalText(rawName, 180) || "Untitled"
      const mimeType = sanitizeExternalText(typeof f.mimeType === "string" ? f.mimeType : "", 120)
      const isNotebook =
        safeName.toLowerCase().endsWith(".ipynb") ||
        mimeType === "application/vnd.google.colaboratory"
      return {
        id: typeof f.id === "string" ? f.id.trim() : "",
        name: safeName,
        mimeType,
        modifiedTime: sanitizeExternalText(typeof f.modifiedTime === "string" ? f.modifiedTime : "", 40),
        isNotebook,
        blockedSecretName: isForbiddenSecretFilename(rawName),
      }
    })
    .filter((item) => FILE_ID_RE.test(item.id))
}

export async function importGoogleDriveReadonly(options: {
  accessToken: string
  fileId: string
  nowIso?: string
  fetchImpl?: typeof fetch
}): Promise<GoogleReadonlyImportResult> {
  const fetchFn = options.fetchImpl ?? fetch
  const token = options.accessToken.trim()
  const cleanId = (options.fileId ?? "").trim()
  if (!token) {
    throw new GoogleReadonlyImportError("MISSING_ACCESS_TOKEN", "Google OAuth access token is required.", 401)
  }
  if (!FILE_ID_RE.test(cleanId)) {
    throw new GoogleReadonlyImportError("INVALID_FILE_ID", "Invalid Google Drive fileId format.", 400)
  }

  const metaResp = await fetchFn(
    `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(cleanId)}?fields=id,name,mimeType,size&supportsAllDrives=true`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "User-Agent": OSIRIS_HTTP_USER_AGENT,
      },
      signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS),
    },
  )

  if (!metaResp.ok) {
    throw new GoogleReadonlyImportError(
      "DRIVE_METADATA_FAILED",
      `Google Drive metadata check returned HTTP ${metaResp.status}.`,
      metaResp.status === 401 || metaResp.status === 403 || metaResp.status === 404
        ? metaResp.status
        : 502,
    )
  }

  const meta = (await metaResp.json().catch(() => null)) as {
    name?: unknown
    mimeType?: unknown
    size?: unknown
  } | null
  const rawName = typeof meta?.name === "string" ? meta.name : `drive-${cleanId}`
  if (isForbiddenSecretFilename(rawName)) {
    throw new GoogleReadonlyImportError(
      "FORBIDDEN_SECRET_FILENAME",
      `Refusing to download credential-shaped Drive file '${sanitizeExternalText(rawName, 80)}'.`,
      403,
    )
  }

  const declaredSize = Number(meta?.size ?? 0)
  if (Number.isFinite(declaredSize) && declaredSize > MAX_GOOGLE_IMPORT_BYTES) {
    throw new GoogleReadonlyImportError(
      "PAYLOAD_TOO_LARGE",
      `Drive file exceeds ${MAX_GOOGLE_IMPORT_BYTES} byte read-only import limit.`,
      413,
    )
  }

  const safeName = sanitizeExternalText(rawName, 180) || `drive-${cleanId}`
  const mimeType = typeof meta?.mimeType === "string" ? meta.mimeType : "application/octet-stream"
  const exportSpec = DRIVE_EXPORT_MIMES[mimeType]
  const downloadUrl = exportSpec
    ? `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(cleanId)}/export?mimeType=${encodeURIComponent(exportSpec.exportMime)}`
    : `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(cleanId)}?alt=media&supportsAllDrives=true`

  const dlResp = await fetchFn(downloadUrl, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "text/plain, application/json, */*",
      "User-Agent": OSIRIS_HTTP_USER_AGENT,
    },
    signal: AbortSignal.timeout(GOOGLE_FETCH_TIMEOUT_MS),
  })

  if (!dlResp.ok) {
    throw new GoogleReadonlyImportError(
      "DRIVE_DOWNLOAD_FAILED",
      `Google Drive content fetch returned HTTP ${dlResp.status}.`,
      502,
    )
  }

  const rawBuf = Buffer.from(await dlResp.arrayBuffer())
  if (rawBuf.byteLength > MAX_GOOGLE_IMPORT_BYTES) {
    throw new GoogleReadonlyImportError(
      "PAYLOAD_TOO_LARGE",
      `Downloaded content exceeds ${MAX_GOOGLE_IMPORT_BYTES} byte read-only import cap.`,
      413,
    )
  }

  const rawText = rawBuf.toString("utf8")
  const isNotebook =
    safeName.toLowerCase().endsWith(".ipynb") ||
    mimeType === "application/vnd.google.colaboratory"

  let finalContent: string
  let redactionsApplied: number
  let detectedFormat: GoogleReadonlyImportReceipt["detected_format"]
  let extractedCircuitSource: string | null

  if (isNotebook) {
    const nb = parseIpynbToAttributableMarkdown(rawText, safeName)
    finalContent = nb.markdown
    redactionsApplied = nb.redactionsApplied
    extractedCircuitSource = nb.extractedCircuitSource
    detectedFormat = "notebook_markdown"
  } else {
    const scrubbed = scrubGoogleSecretTokens(rawText)
    finalContent = scrubbed.cleanText
    redactionsApplied = scrubbed.redactionsApplied
    const detected = detectQuantumCircuitBlock(finalContent)
    detectedFormat = detected.detectedFormat
    extractedCircuitSource = detected.extractedCircuitSource
  }

  const byteLength = Buffer.byteLength(finalContent, "utf8")
  const contentSha256 = sha256HexUtf8(finalContent)
  const importedAt = options.nowIso ?? new Date().toISOString()

  const receipt: GoogleReadonlyImportReceipt = {
    schema: "osiris.google-readonly-import.v1",
    file_id: cleanId,
    source_name: safeName,
    mime_type: sanitizeExternalText(mimeType, 120) || "application/octet-stream",
    is_notebook: isNotebook,
    detected_format: detectedFormat,
    byte_length: byteLength,
    content_sha256: contentSha256,
    redactions_applied: redactionsApplied,
    execution_class: "CLASSICAL_SIMULATOR",
    hardware: false,
    learnable: false,
    training_eligible: false,
    imported_at_utc: importedAt,
  }

  const receiptSha256 = jcsSha256Hex(receipt)
  return {
    content: finalContent,
    extractedCircuitSource,
    receipt,
    receipt_sha256: receiptSha256,
  }
}

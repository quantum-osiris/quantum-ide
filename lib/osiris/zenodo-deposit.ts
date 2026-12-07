/**
 * Zenodo DOI deposition contracts, retryable bucket uploader, and pipeline helper
 * (Sprint 3 / S3-02).
 *
 * Uses only erasable TypeScript so `node --test` and Next.js routes can import it directly.
 */
import { z } from "zod"
import { hashCommandArgs } from "./approval-token.ts"

export const ZenodoCreatorSchema = z.object({
  name: z.string().min(2).max(160),
  affiliation: z.string().max(160).optional(),
  orcid: z
    .string()
    .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/, "ORCID must match 0000-0000-0000-000X")
    .optional(),
})

export const ZenodoDepositRequestSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid(),
  dispositionId: z.string().uuid().optional(),
  environment: z.enum(["sandbox", "production"]).default("sandbox"),
  publishImmediately: z.boolean().default(false),
  approvalToken: z.string().min(16).max(2048).optional(),
  sourceOverride: z.string().max(65_536).optional(),
  compiledQasmOverride: z.string().max(65_536).optional(),
  metadata: z.object({
    title: z.string().min(4).max(250),
    description: z.string().min(10).max(10_000),
    uploadType: z.enum(["software", "dataset", "publication"]).default("software"),
    creators: z.array(ZenodoCreatorSchema).min(1).max(20),
    keywords: z
      .array(z.string().min(1).max(60))
      .max(20)
      .default(["quantum-computing", "openqasm3", "dna-lang", "osiris"]),
    license: z.string().min(2).max(60).default("MIT"),
  }),
})

export type ZenodoDepositRequest = z.infer<typeof ZenodoDepositRequestSchema>

export const ZENODO_PUBLISH_COMMAND = "zenodo-publish"

/** Canonical approval binding payload for Tier 3 Zenodo production publishing. */
export function zenodoApprovalArgsHash(input: {
  projectId: string
  dispositionId?: string | null
  environment: "sandbox" | "production"
  publishImmediately: boolean
  title: string
}): string {
  return hashCommandArgs({
    cmd: ZENODO_PUBLISH_COMMAND,
    projectId: input.projectId,
    dispositionId: input.dispositionId ?? null,
    environment: input.environment,
    publishImmediately: input.publishImmediately,
    title: input.title,
  })
}

export function zenodoApiBaseUrl(environment: "sandbox" | "production"): string {
  return environment === "production"
    ? "https://zenodo.org/api"
    : "https://sandbox.zenodo.org/api"
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}

export interface UploadRetryResult {
  ok: boolean
  attempts: number
  status: number
  error?: string
}

/**
 * Uploads one file to a Zenodo deposition bucket with exponential backoff on
 * transient network failures, 429 rate limits, and 5xx errors (never retries 400/401/403).
 */
export async function uploadFileToZenodoBucketWithRetry(opts: {
  bucketUrl: string
  filename: string
  content: string
  token: string
  maxAttempts?: number
  baseDelayMs?: number
  fetchImpl?: typeof fetch
  sleepImpl?: (ms: number) => Promise<void>
}): Promise<UploadRetryResult> {
  const maxAttempts = Math.min(Math.max(opts.maxAttempts ?? 3, 1), 5)
  const baseDelayMs = opts.baseDelayMs ?? 300
  const fetchImpl = opts.fetchImpl ?? fetch
  const sleepImpl = opts.sleepImpl ?? defaultSleep
  const targetUrl = `${opts.bucketUrl.replace(/\/$/, "")}/${encodeURIComponent(opts.filename)}`

  let lastStatus = 0
  let lastError = "Unknown upload failure"

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchImpl(targetUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${opts.token}`,
          "Content-Type": "application/octet-stream",
          "User-Agent": "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)",
        },
        signal: AbortSignal.timeout(15_000),
        body: opts.content,
      })

      lastStatus = res.status
      if (res.ok) {
        return { ok: true, attempts: attempt, status: res.status }
      }

      const detail = await res.text().catch(() => "")
      lastError = `HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`

      if (!isRetryableStatus(res.status) || attempt === maxAttempts) {
        return { ok: false, attempts: attempt, status: res.status, error: lastError }
      }
    } catch (err) {
      lastStatus = 0
      lastError = err instanceof Error ? err.message : "Network error uploading to Zenodo"
      if (attempt === maxAttempts) {
        return { ok: false, attempts: attempt, status: 0, error: lastError }
      }
    }

    await sleepImpl(baseDelayMs * 2 ** (attempt - 1))
  }

  return { ok: false, attempts: maxAttempts, status: lastStatus, error: lastError }
}

export interface ZenodoPipelineResult {
  ok: true
  depositionId: number
  doi: string | null
  status: "draft" | "published"
  environment: "sandbox" | "production"
  url: string
  uploadedFiles: Array<{ name: string; sha256: string; attempts: number }>
}

export interface ZenodoPipelineError {
  ok: false
  status: number
  stage: "create_draft" | "upload" | "publish"
  error: string
  draftUrl?: string
  failedFile?: string
  attempts?: number
}

export async function runZenodoDepositionPipeline(opts: {
  environment: "sandbox" | "production"
  publishImmediately: boolean
  token: string
  metadata: ZenodoDepositRequest["metadata"]
  uploads: Array<{ name: string; content: string; sha256: string }>
  fetchImpl?: typeof fetch
  sleepImpl?: (ms: number) => Promise<void>
}): Promise<ZenodoPipelineResult | ZenodoPipelineError> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const baseUrl = zenodoApiBaseUrl(opts.environment)

  // 1. Create empty draft deposition (prereserves DOI)
  let createRes: Response
  try {
    createRes = await fetchImpl(`${baseUrl}/deposit/depositions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)",
      },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        metadata: {
          title: opts.metadata.title,
          upload_type: opts.metadata.uploadType,
          description: opts.metadata.description,
          creators: opts.metadata.creators,
          keywords: opts.metadata.keywords,
          license: opts.metadata.license,
          prereserve_doi: true,
        },
      }),
    })
  } catch (err) {
    return {
      ok: false,
      status: 502,
      stage: "create_draft",
      error: err instanceof Error ? err.message : "Unable to reach Zenodo API",
    }
  }

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => "")
    return {
      ok: false,
      status: createRes.status === 401 || createRes.status === 403 ? 502 : 502,
      stage: "create_draft",
      error: `Zenodo draft creation failed (HTTP ${createRes.status})${errText ? `: ${errText.slice(0, 200)}` : ""}`,
    }
  }

  const draft = (await createRes.json()) as {
    id: number
    links?: { bucket?: string; publish?: string; html?: string }
    metadata?: { prereserve_doi?: { doi?: string } }
  }

  const bucketUrl = draft.links?.bucket
  const htmlUrl = draft.links?.html ?? `${baseUrl.replace(/\/api$/, "")}/deposit/${draft.id}`
  if (!bucketUrl) {
    return {
      ok: false,
      status: 502,
      stage: "create_draft",
      error: "Zenodo draft response did not include a bucket upload URL",
    }
  }

  // 2. Upload every file with retryable backoff
  const uploadedFiles: Array<{ name: string; sha256: string; attempts: number }> = []
  for (const file of opts.uploads) {
    const up = await uploadFileToZenodoBucketWithRetry({
      bucketUrl,
      filename: file.name,
      content: file.content,
      token: opts.token,
      fetchImpl,
      sleepImpl: opts.sleepImpl,
    })
    if (!up.ok) {
      return {
        ok: false,
        status: 502,
        stage: "upload",
        failedFile: file.name,
        attempts: up.attempts,
        draftUrl: htmlUrl,
        error: `Failed to upload ${file.name} after ${up.attempts} attempt(s): ${up.error}`,
      }
    }
    uploadedFiles.push({ name: file.name, sha256: file.sha256, attempts: up.attempts })
  }

  // 3. Optionally publish to mint the DOI
  let finalDoi = draft.metadata?.prereserve_doi?.doi ?? null
  let recordUrl = htmlUrl
  let status: "draft" | "published" = "draft"

  if (opts.publishImmediately) {
    const publishUrl = draft.links?.publish ?? `${baseUrl}/deposit/depositions/${draft.id}/actions/publish`
    let pubRes: Response
    try {
      pubRes = await fetchImpl(publishUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.token}`, Accept: "application/json", "User-Agent": "OSIRIS-Quantum-IDE/1.0 (+https://www.quantumagentlab.com)" },
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err) {
      return {
        ok: false,
        status: 502,
        stage: "publish",
        draftUrl: htmlUrl,
        error: err instanceof Error ? err.message : "Network error publishing Zenodo draft",
      }
    }

    if (!pubRes.ok) {
      const errText = await pubRes.text().catch(() => "")
      return {
        ok: false,
        status: 502,
        stage: "publish",
        draftUrl: htmlUrl,
        error: `Draft uploaded but publish failed (HTTP ${pubRes.status})${errText ? `: ${errText.slice(0, 200)}` : ""}`,
      }
    }

    const published = (await pubRes.json().catch(() => ({}))) as {
      doi?: string
      links?: { record_html?: string }
    }
    finalDoi = published.doi ?? finalDoi
    recordUrl = published.links?.record_html ?? recordUrl
    status = "published"
  }

  return {
    ok: true,
    depositionId: draft.id,
    doi: finalDoi,
    status,
    environment: opts.environment,
    url: recordUrl,
    uploadedFiles,
  }
}

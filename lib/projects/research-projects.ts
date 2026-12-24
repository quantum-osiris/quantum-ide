/**
 * Neon Lakebase Postgres Research Projects, Tracked Runs, Artifact Lineage,
 * Evidence-Linked Paper Drafts, and PCID/DOI Deep-Link Replay Lookup.
 *
 * Architecture:
 * - Preserves existing Supabase Auth (`@supabase/ssr`), BYOK encrypted vault
 *   (`tenant_provider_secrets`), and GitHub integrations untouched.
 * - Uses `@neondatabase/serverless` against Neon Lakebase Postgres when
 *   `NEON_DATABASE_URL` or `DATABASE_URL` is configured on the server.
 * - Provides a deterministic, file-free `InMemoryResearchProjectStore` fallback
 *   enforcing identical schema and provenance invariants for offline tests and
 *   zero-credential local verification.
 *
 * Pure erasable TypeScript with relative `.ts` imports so `node --test` and Next.js both load it directly.
 */

import crypto from "node:crypto"
import { isOfflineQuantinuumBackend } from "../quantum/research-backends.ts"
import { neon } from "@neondatabase/serverless"
import { z } from "zod"
import { GitHubBranchSchema, GitHubRepoSchema } from "../osiris/github-sync.ts"
import { jcsSha256Hex } from "../osiris/jcs.ts"
import { sanitizeExternalText } from "../osiris/research-radar.ts"
import { compileSource, simulateSource, type NoiseConfig } from "../quantum/engine.ts"
import { buildEvidenceReceiptV2, verifyEvidenceReceiptBundle } from "../quantum/evidence-receipt.ts"
import { VERIFIED_EVIDENCE_LEDGER, type EvidenceRecord as PublishedLedgerRecord } from "../quantum/workspace-data.ts"
import {
  auditPaperDraft,
  EXECUTION_CLASSES,
  PAPER_DRAFT_STATUSES,
  RECEIPT_EVIDENCE_CLASSES,
  type CanonicalEvidenceClass,
  type CanonicalExecutionClass,
  type PaperDraftClaimInput,
  type PaperDraftEvidenceGap,
  type PaperDraftEvidenceLink,
  type PaperDraftFirewallViolation,
  type PaperDraftReviewManifest,
  type PaperDraftSectionInput,
  type PaperDraftStatus,
} from "./paper-drafts.ts"

export {
  auditPaperDraft,
  EXECUTION_CLASSES,
  PAPER_DRAFT_STATUSES,
  RECEIPT_EVIDENCE_CLASSES,
  type CanonicalEvidenceClass,
  type CanonicalExecutionClass,
  type PaperDraftClaimInput,
  type PaperDraftEvidenceGap,
  type PaperDraftEvidenceLink,
  type PaperDraftFirewallViolation,
  type PaperDraftReviewManifest,
  type PaperDraftSectionInput,
  type PaperDraftStatus,
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class ResearchProjectError extends Error {
  errorCode: string
  httpStatus: number

  constructor(message: string, errorCode: string, httpStatus = 400) {
    super(message)
    this.name = "ResearchProjectError"
    this.errorCode = errorCode
    this.httpStatus = httpStatus
  }
}

export class ProvenanceViolationError extends ResearchProjectError {
  constructor(message: string, errorCode = "PROVENANCE_VIOLATION") {
    super(message, errorCode, 422)
    this.name = "ProvenanceViolationError"
  }
}

export class SecretLeakRefusalError extends ResearchProjectError {
  constructor(message: string) {
    super(message, "RAW_SECRET_FORBIDDEN", 422)
    this.name = "SecretLeakRefusalError"
  }
}

export class PaperDraftFirewallError extends ResearchProjectError {
  manifest: PaperDraftReviewManifest

  constructor(message: string, manifest: PaperDraftReviewManifest) {
    super(message, "PAPER_DRAFT_FIREWALL_REJECTED", 422)
    this.name = "PaperDraftFirewallError"
    this.manifest = manifest
  }
}

// ── Domain Types & Schemas ────────────────────────────────────────────────────

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const HEX64_RE = /^[0-9a-f]{64}$/
export const GIT_REV_RE = /^[0-9a-f]{7,64}$/
export const DOI_RE = /^10\.[0-9]{4,9}\/[-._;()/:A-Za-z0-9]+$/
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/

export const BYOK_PROVIDERS = [
  "anthropic",
  "openai",
  "mistral",
  "google",
  "ollama",
  "gateway",
] as const
export type ByokProvider = (typeof BYOK_PROVIDERS)[number]

/**
 * Reference-only BYOK configuration bound to a Research Project.
 * Stores ONLY the vault credential reference ID and optional masked fingerprint — never raw keys.
 */
export interface ByokModelConfigRef {
  credentialRefId: string
  provider: ByokProvider
  modelId: string
  keyFingerprint?: string | null
}

export interface ResearchProject {
  projectId: string
  orgId: string
  workspaceId: string | null
  slug: string
  title: string
  summary: string
  campaignCode: string | null
  zenodoDoi: string | null
  githubRepo: string | null
  githubBranch: string
  pinnedGitRevision: string | null
  byokModelConfig: ByokModelConfigRef | null
  createdBy: string
  archived: boolean
  createdAt: string
  updatedAt: string
}

export interface ProjectRunRecord {
  runId: string
  projectId: string
  orgId: string
  gitRevision: string | null
  circuitLcid: string
  circuitPcid: string
  qpySha256: string | null
  sourceSha256: string
  qasmSha256: string
  backendName: string
  executionClass: CanonicalExecutionClass
  evidenceClass: CanonicalEvidenceClass
  hardware: boolean
  shots: number
  seed: number | null
  receiptId: string
  receiptJcsSha256: string
  rawArtifactSha256: string
  campaignCode: string | null
  zenodoDoi: string | null
  metricsSummary: Record<string, unknown>
  recordedBy: string
  createdAt: string
}

export const ARTIFACT_KINDS = [
  "circuit_source",
  "compiled_qasm",
  "qpy_payload",
  "evidence_receipt_v2",
  "histogram_counts",
  "zenodo_bundle",
] as const
export type ProjectArtifactKind = (typeof ARTIFACT_KINDS)[number]

export interface ProjectArtifactRecord {
  artifactId: string
  projectId: string
  runId: string | null
  orgId: string
  artifactKind: ProjectArtifactKind
  locator: string
  sha256: string
  parentArtifactId: string | null
  metadata: Record<string, unknown>
  createdAt: string
}

export interface ProjectPaperDraftRecord {
  draftId: string
  projectId: string
  orgId: string
  title: string
  status: PaperDraftStatus
  gitRevision: string | null
  sections: PaperDraftSectionInput[]
  evidenceLinks: PaperDraftEvidenceLink[]
  evidenceGaps: PaperDraftEvidenceGap[]
  firewallViolations: PaperDraftFirewallViolation[]
  reviewManifestJcsSha256: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface NeonStoreBackendInfo {
  backend: "neon_lakebase" | "in_memory_fallback"
  configured: boolean
  envSource: "NEON_DATABASE_URL" | "DATABASE_URL" | "injected_sql" | "none"
  connectionFingerprint: string | null
}

// ── Secret & Provenance Validators ────────────────────────────────────────────

const FORBIDDEN_SECRET_FIELDS = new Set([
  "apikey",
  "api_key",
  "secret",
  "secretkey",
  "secret_key",
  "token",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "encrypted_access_token",
  "encrypted_refresh_token",
  "password",
  "privatekey",
  "private_key",
  "authorization",
  "bearer",
  "ciphertext",
])

const RAW_SECRET_VALUE_RE =
  /^(?:sk-[A-Za-z0-9_-]{12,}|sbp_[A-Za-z0-9_-]{12,}|sb_secret_[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|Bearer\s+\S+)/i

const MASKED_FINGERPRINT_RE = /^[a-z0-9_-]{2,24}:len\d+:[0-9a-f]{8,16}$/i
const CREDENTIAL_REF_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|vaultref:[a-zA-Z0-9._:-]{4,96})$/i

/**
 * Validates a BYOK model config reference, ensuring zero raw API keys or tokens can be stored.
 */
export function validateByokModelReference(raw: unknown): ByokModelConfigRef {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ResearchProjectError("byokModelConfig must be a JSON object.", "INVALID_BYOK_CONFIG", 400)
  }
  const rec = raw as Record<string, unknown>
  for (const [key, val] of Object.entries(rec)) {
    const normalizedKey = key.replace(/[^a-zA-Z0-9_]/g, "").toLowerCase()
    if (FORBIDDEN_SECRET_FIELDS.has(normalizedKey)) {
      throw new SecretLeakRefusalError(
        `byokModelConfig forbids secret field "${key}". Store only credentialRefId from tenant_provider_secrets.`,
      )
    }
    if (typeof val === "string") {
      const trimmed = val.trim()
      if (RAW_SECRET_VALUE_RE.test(trimmed) || trimmed.includes("PRIVATE KEY")) {
        throw new SecretLeakRefusalError(
          `byokModelConfig field "${key}" appears to contain a raw credential token. Raw secrets are strictly forbidden.`,
        )
      }
    }
  }

  const credentialRefId = typeof rec.credentialRefId === "string" ? rec.credentialRefId.trim() : ""
  if (!CREDENTIAL_REF_ID_RE.test(credentialRefId)) {
    throw new SecretLeakRefusalError(
      "byokModelConfig.credentialRefId must be a vault UUID or `vaultref:<id>` reference (never a raw API key).",
    )
  }

  const provider = typeof rec.provider === "string" ? rec.provider.trim() : ""
  if (!(BYOK_PROVIDERS as readonly string[]).includes(provider)) {
    throw new ResearchProjectError(
      `Unsupported BYOK provider "${provider}". Expected one of: ${BYOK_PROVIDERS.join(", ")}.`,
      "INVALID_BYOK_PROVIDER",
      400,
    )
  }

  const modelId = typeof rec.modelId === "string" ? rec.modelId.trim() : ""
  if (modelId.length < 1 || modelId.length > 120 || /[\x00-\x1f\s]/.test(modelId)) {
    throw new ResearchProjectError("byokModelConfig.modelId must be a valid model identifier.", "INVALID_MODEL_ID", 400)
  }
  if (RAW_SECRET_VALUE_RE.test(modelId)) {
    throw new SecretLeakRefusalError("byokModelConfig.modelId appears to contain a raw secret key.")
  }

  let keyFingerprint: string | null = null
  if (rec.keyFingerprint !== undefined && rec.keyFingerprint !== null && rec.keyFingerprint !== "") {
    if (typeof rec.keyFingerprint !== "string" || !MASKED_FINGERPRINT_RE.test(rec.keyFingerprint.trim())) {
      throw new SecretLeakRefusalError(
        "byokModelConfig.keyFingerprint must use masked format `<provider>:len<N>:<sha256_8>`.",
      )
    }
    keyFingerprint = rec.keyFingerprint.trim()
  }

  return {
    credentialRefId,
    provider: provider as ByokProvider,
    modelId,
    keyFingerprint,
  }
}

/**
 * Known classical simulators, syntax checkers (`H2-1SC`), emulators (`H2-1E`), and offline APIs
 * (`QuantinuumAPIOffline`) that must NEVER emit `PHYSICAL_QPU`, `HARDWARE_VERIFIED`, or `hardware: true`.
 */
const NON_PHYSICAL_BACKEND_RE =
  /(?:simulator|statevector|aer|fake[a-z0-9_]+|syntax[-_]?checker|offline|braket_sv1|braket_dm1|bluequbit_(?:cpu|gpu)|osiris-cli-local|dna-lang-ts)/i

export type InputExecutionClass = CanonicalExecutionClass | "SIMULATED"

export function normalizeAndValidateRunProvenance(input: {
  backendName: string
  executionClass: InputExecutionClass
  evidenceClass?: CanonicalEvidenceClass
  hardware?: boolean
}): {
  executionClass: CanonicalExecutionClass
  evidenceClass: CanonicalEvidenceClass
  hardware: boolean
} {
  const backend = input.backendName.trim()
  if (backend.length < 1 || backend.length > 120) {
    throw new ResearchProjectError("backendName must be 1..120 characters.", "INVALID_BACKEND_NAME", 400)
  }

  const normalizedExecClass: CanonicalExecutionClass =
    input.executionClass === "SIMULATED" ? "CLASSICAL_SIMULATOR" : input.executionClass

  if (!(EXECUTION_CLASSES as readonly string[]).includes(normalizedExecClass)) {
    throw new ProvenanceViolationError(`Invalid executionClass "${String(input.executionClass)}".`)
  }

  const isNonPhysicalBackend = isOfflineQuantinuumBackend(backend) || NON_PHYSICAL_BACKEND_RE.test(backend)
  if (isNonPhysicalBackend && normalizedExecClass === "PHYSICAL_QPU") {
    throw new ProvenanceViolationError(
      `Backend "${backend}" does not identify physical hardware and cannot be recorded as PHYSICAL_QPU.`,
      "SIMULATOR_BACKEND_CANNOT_CLAIM_HARDWARE",
    )
  }

  if (normalizedExecClass !== "PHYSICAL_QPU") {
    if (input.hardware === true) {
      throw new ProvenanceViolationError(
        `Non-physical executionClass "${input.executionClass}" cannot record hardware=true.`,
        "HARDWARE_FLAG_FORBIDDEN_ON_SIMULATOR",
      )
    }
    if (input.evidenceClass === "HARDWARE_VERIFIED") {
      throw new ProvenanceViolationError(
        `Non-physical executionClass "${input.executionClass}" cannot claim evidenceClass="HARDWARE_VERIFIED".`,
        "HARDWARE_EVIDENCE_FORBIDDEN_ON_SIMULATOR",
      )
    }
    const defaultEvidence: CanonicalEvidenceClass =
      normalizedExecClass === "HARDWARE_EMULATOR" ? "MODELED" : "SIMULATED"
    const evidenceClass = input.evidenceClass ?? defaultEvidence
    if (!(RECEIPT_EVIDENCE_CLASSES as readonly string[]).includes(evidenceClass)) {
      throw new ProvenanceViolationError(`Invalid evidenceClass "${String(evidenceClass)}".`)
    }
    return {
      executionClass: normalizedExecClass,
      evidenceClass,
      hardware: false,
    }
  }

  // PHYSICAL_QPU path
  if (input.hardware === false) {
    throw new ProvenanceViolationError(
      "PHYSICAL_QPU runs require hardware=true (use CLASSICAL_SIMULATOR or HARDWARE_EMULATOR for hardware=false runs).",
      "INCONSISTENT_PHYSICAL_QPU_FLAG",
    )
  }
  const evidenceClass = input.evidenceClass ?? "HARDWARE_VERIFIED"
  if (evidenceClass !== "HARDWARE_VERIFIED") {
    throw new ProvenanceViolationError(
      `PHYSICAL_QPU runs require evidenceClass="HARDWARE_VERIFIED" (received "${evidenceClass}").`,
      "INCONSISTENT_PHYSICAL_QPU_EVIDENCE",
    )
  }
  return {
    executionClass: "PHYSICAL_QPU",
    evidenceClass: "HARDWARE_VERIFIED",
    hardware: true,
  }
}

export function deriveProjectSlug(title: string, explicitSlug?: string): string {
  const candidate = (explicitSlug?.trim() || title.trim())
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "")
  const padded = candidate.length >= 3 ? candidate : `proj-${candidate || "research"}`
  if (!SLUG_RE.test(padded)) {
    throw new ResearchProjectError(`Invalid project slug "${padded}".`, "INVALID_PROJECT_SLUG", 400)
  }
  return padded
}

// ── Input Contracts ───────────────────────────────────────────────────────────

export interface CreateResearchProjectInput {
  projectId?: string
  orgId: string
  workspaceId?: string | null
  slug?: string
  title: string
  summary?: string
  campaignCode?: string | null
  zenodoDoi?: string | null
  githubRepo?: string | null
  githubBranch?: string
  pinnedGitRevision?: string | null
  byokModelConfig?: unknown
  createdBy: string
  nowIso?: string
}

export interface BindGitHubRevisionInput {
  orgId: string
  projectId: string
  githubRepo: string
  githubBranch?: string
  commitSha: string
  nowIso?: string
}

export interface BindByokModelInput {
  orgId: string
  projectId: string
  byokModelConfig: unknown
  nowIso?: string
}

export interface RecordProjectRunInput {
  runId?: string
  projectId: string
  orgId: string
  gitRevision?: string | null
  circuitLcid: string
  circuitPcid: string
  qpySha256?: string | null
  sourceSha256: string
  qasmSha256: string
  backendName: string
  executionClass: InputExecutionClass
  evidenceClass?: CanonicalEvidenceClass
  hardware?: boolean
  shots: number
  seed?: number | null
  receiptId: string
  receiptJcsSha256: string
  rawArtifactSha256: string
  campaignCode?: string | null
  zenodoDoi?: string | null
  metricsSummary?: Record<string, unknown>
  recordedBy: string
  artifacts?: ReadonlyArray<{
    artifactId?: string
    artifactKind: ProjectArtifactKind
    locator: string
    sha256: string
    parentArtifactId?: string | null
    metadata?: Record<string, unknown>
  }>
  nowIso?: string
}

export interface SimulateAndRecordRunInput {
  runId?: string
  projectId: string
  orgId: string
  source: string
  shots?: number
  seed?: number
  noise?: Partial<NoiseConfig>
  backendName?: string
  gitRevision?: string | null
  qpySha256?: string | null
  campaignCode?: string | null
  zenodoDoi?: string | null
  recordedBy: string
  nowIso?: string
}

export interface SavePaperDraftInput {
  draftId?: string
  projectId: string
  orgId: string
  title: string
  gitRevision?: string | null
  sections: readonly PaperDraftSectionInput[]
  createdBy: string
  /** Defaults to true so positive assertions of refuted SYS-024 constants or fake hardware claims fail closed. */
  rejectOnFirewallViolation?: boolean
  nowIso?: string
}

export interface SearchProjectsFilter {
  orgId: string
  query?: string
  campaignCode?: string
  zenodoDoi?: string
  limit?: number
}

// ── PCID / DOI Replay Deep-Link Contract (`quantumosiris.com` -> `quantumagentlab.com`) ──

export interface ReplayDeepLinkQuery {
  source: string | null
  mode: "verify" | "replay"
  campaign: string | null
  doi: string | null
  backend: string | null
  qpySha256: string | null
  pcid: string | null
  lcid: string | null
}

export interface ReplayLookupMismatch {
  runId: string
  field: "qpy_sha256" | "doi" | "campaign" | "backend"
  expected: string
  actual: string | null
}

export interface ReplayLookupResult {
  ok: boolean
  status:
    | "MATCHED_PROJECT_RUN"
    | "MATCHED_PUBLISHED_LEDGER"
    | "PARTIAL_PUBLISHED_LEDGER_MATCH"
    | "MISMATCH_CONFLICT"
    | "NOT_FOUND"
  query: ReplayDeepLinkQuery
  verifiedIntegrity: boolean
  matchedRuns: ProjectRunRecord[]
  matchedArtifacts: ProjectArtifactRecord[]
  publishedLedgerMatches: PublishedLedgerRecord[]
  mismatches: ReplayLookupMismatch[]
}

function readParamMap(
  raw: URL | URLSearchParams | string | Record<string, string | undefined | null>,
): Map<string, string> {
  const out = new Map<string, string>()
  if (raw instanceof URL) {
    for (const [k, v] of raw.searchParams.entries()) out.set(k, v)
    return out
  }
  if (raw instanceof URLSearchParams) {
    for (const [k, v] of raw.entries()) out.set(k, v)
    return out
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    const qs = trimmed.includes("?") ? trimmed.slice(trimmed.indexOf("?") + 1) : trimmed
    const params = new URLSearchParams(qs.replace(/^[?#]/, ""))
    for (const [k, v] of params.entries()) out.set(k, v)
    return out
  }
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string") out.set(k, v)
    }
  }
  return out
}

/**
 * Parses and validates deep-link replay/verify queries originating from `quantumosiris.com`:
 * `?source=quantumosiris&mode=verify&campaign=...&doi=...&backend=...&qpy_sha256=...&pcid=...`
 */
export function parseReplayDeepLinkQuery(
  raw: URL | URLSearchParams | string | Record<string, string | undefined | null>,
): ReplayDeepLinkQuery {
  const params = readParamMap(raw)

  const cleanToken = (key: string, maxLen = 160): string | null => {
    const val = params.get(key)
    if (val === undefined) return null
    const trimmed = val.trim()
    if (!trimmed) return null
    if (/[\x00-\x1f\x7f<>]/.test(trimmed)) {
      throw new ResearchProjectError(`Deep-link parameter "${key}" contains forbidden control or HTML characters.`, "INVALID_DEEPLINK_PARAM", 400)
    }
    const sanitized = sanitizeExternalText(trimmed, maxLen).trim()
    if (sanitized.includes("[SYS-025-REDACTED]")) {
      throw new ResearchProjectError(`Deep-link parameter "${key}" failed SYS-025 external text validation.`, "INVALID_DEEPLINK_PARAM", 400)
    }
    return sanitized || null
  }

  const source = cleanToken("source", 64)
  const rawMode = cleanToken("mode", 32) ?? "verify"
  if (rawMode !== "verify" && rawMode !== "replay") {
    throw new ResearchProjectError(`Unsupported replay mode "${rawMode}" (expected "verify" or "replay").`, "INVALID_REPLAY_MODE", 400)
  }

  const campaign = cleanToken("campaign", 120)
  const doi = cleanToken("doi", 160)
  if (doi !== null && !DOI_RE.test(doi)) {
    throw new ResearchProjectError(`Invalid DOI format "${doi}" in replay query.`, "INVALID_REPLAY_DOI", 400)
  }

  const backend = cleanToken("backend", 120)
  const qpySha256Raw = cleanToken("qpy_sha256", 80)
  const qpySha256 = qpySha256Raw ? qpySha256Raw.toLowerCase() : null
  if (qpySha256 !== null && !HEX64_RE.test(qpySha256)) {
    throw new ResearchProjectError("qpy_sha256 must be a 64-character lowercase hexadecimal SHA-256 digest.", "INVALID_QPY_SHA256", 400)
  }

  const pcid = cleanToken("pcid", 160)
  if (pcid !== null && !/^[A-Za-z0-9._:-]{4,160}$/.test(pcid)) {
    throw new ResearchProjectError("pcid contains invalid characters.", "INVALID_PCID", 400)
  }

  const lcid = cleanToken("lcid", 160)
  if (lcid !== null && !/^[A-Za-z0-9._:-]{4,160}$/.test(lcid)) {
    throw new ResearchProjectError("lcid contains invalid characters.", "INVALID_LCID", 400)
  }

  if (!pcid && !qpySha256 && !doi && !campaign && !lcid) {
    throw new ResearchProjectError(
      "Replay lookup requires at least one selector (pcid, qpy_sha256, doi, campaign, or lcid).",
      "EMPTY_REPLAY_QUERY",
      400,
    )
  }

  return {
    source,
    mode: rawMode,
    campaign,
    doi,
    backend,
    qpySha256,
    pcid,
    lcid,
  }
}

function normalizeCircuitIdentifierHex(id: string): string {
  const lower = id.trim().toLowerCase()
  const prefixMatch = /^(?:pcid|lcid):(?:sha256:)?([0-9a-f]{64})$/.exec(lower)
  if (prefixMatch) return prefixMatch[1]
  return lower
}

function circuitIdentifiersMatch(stored: string, queried: string): boolean {
  if (stored.toLowerCase() === queried.toLowerCase()) return true
  return normalizeCircuitIdentifierHex(stored) === normalizeCircuitIdentifierHex(queried)
}

// ── Repository Interface ──────────────────────────────────────────────────────

export interface ResearchProjectStore {
  readonly backendInfo: NeonStoreBackendInfo
  createProject(input: CreateResearchProjectInput): Promise<ResearchProject>
  getProject(orgId: string, projectId: string): Promise<ResearchProject | null>
  searchProjects(filter: SearchProjectsFilter): Promise<ResearchProject[]>
  bindGitHubRevision(input: BindGitHubRevisionInput): Promise<ResearchProject>
  bindByokModelConfig(input: BindByokModelInput): Promise<ResearchProject>
  recordProjectRun(input: RecordProjectRunInput): Promise<{
    run: ProjectRunRecord
    artifacts: ProjectArtifactRecord[]
  }>
  simulateAndRecordProjectRun(input: SimulateAndRecordRunInput): Promise<{
    run: ProjectRunRecord
    artifacts: ProjectArtifactRecord[]
    receiptSha256: string
    outputCounts: Record<string, number>
  }>
  listProjectRuns(orgId: string, projectId: string): Promise<ProjectRunRecord[]>
  listProjectArtifacts(orgId: string, projectId: string, runId?: string): Promise<ProjectArtifactRecord[]>
  savePaperDraft(input: SavePaperDraftInput): Promise<{
    draft: ProjectPaperDraftRecord
    manifest: PaperDraftReviewManifest
  }>
  listPaperDrafts(orgId: string, projectId: string): Promise<ProjectPaperDraftRecord[]>
  lookupReplayByDeepLink(
    rawQuery: URL | URLSearchParams | string | Record<string, string | undefined | null>,
    opts?: { orgId?: string; includePublishedLedger?: boolean },
  ): Promise<ReplayLookupResult>
}

// ── Input Validation Helpers ──────────────────────────────────────────────────

const ProjectBaseSchema = z.object({
  orgId: z.string().regex(UUID_RE, "orgId must be a valid UUID"),
  workspaceId: z.string().regex(UUID_RE, "workspaceId must be a valid UUID").nullish(),
  title: z.string().trim().min(1).max(200),
  summary: z.string().max(4000).default(""),
  campaignCode: z.string().trim().min(1).max(120).nullish(),
  zenodoDoi: z.string().trim().regex(DOI_RE, "Invalid Zenodo DOI format").nullish(),
  githubRepo: GitHubRepoSchema.nullish(),
  githubBranch: GitHubBranchSchema.default("main"),
  pinnedGitRevision: z.string().trim().regex(GIT_REV_RE, "Invalid git commit SHA").nullish(),
  createdBy: z.string().trim().min(1).max(128),
})

function validateCreateProjectInput(input: CreateResearchProjectInput): {
  projectId: string
  orgId: string
  workspaceId: string | null
  slug: string
  title: string
  summary: string
  campaignCode: string | null
  zenodoDoi: string | null
  githubRepo: string | null
  githubBranch: string
  pinnedGitRevision: string | null
  byokModelConfig: ByokModelConfigRef | null
  createdBy: string
  nowIso: string
} {
  const parsed = ProjectBaseSchema.safeParse(input)
  if (!parsed.success) {
    throw new ResearchProjectError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "project"}: ${i.message}`).join("; "),
      "INVALID_PROJECT_INPUT",
      400,
    )
  }
  const projectId = input.projectId ?? crypto.randomUUID()
  if (!UUID_RE.test(projectId)) {
    throw new ResearchProjectError("projectId must be a valid UUID.", "INVALID_PROJECT_ID", 400)
  }
  const slug = deriveProjectSlug(parsed.data.title, input.slug)
  const byokModelConfig =
    input.byokModelConfig !== undefined && input.byokModelConfig !== null
      ? validateByokModelReference(input.byokModelConfig)
      : null
  const nowIso = input.nowIso ?? new Date().toISOString()

  return {
    projectId,
    orgId: parsed.data.orgId,
    workspaceId: parsed.data.workspaceId ?? null,
    slug,
    title: parsed.data.title,
    summary: parsed.data.summary,
    campaignCode: parsed.data.campaignCode ?? null,
    zenodoDoi: parsed.data.zenodoDoi ?? null,
    githubRepo: parsed.data.githubRepo ?? null,
    githubBranch: parsed.data.githubBranch,
    pinnedGitRevision: parsed.data.pinnedGitRevision ?? null,
    byokModelConfig,
    createdBy: parsed.data.createdBy,
    nowIso,
  }
}

function validateRecordRunInput(
  input: RecordProjectRunInput,
  project: ResearchProject,
): {
  run: ProjectRunRecord
  artifacts: ProjectArtifactRecord[]
} {
  const runId = input.runId ?? crypto.randomUUID()
  if (!UUID_RE.test(runId)) {
    throw new ResearchProjectError("runId must be a valid UUID.", "INVALID_RUN_ID", 400)
  }
  if (project.orgId !== input.orgId) {
    throw new ResearchProjectError("Project does not belong to caller organization.", "PROJECT_NOT_FOUND", 404)
  }

  const provenance = normalizeAndValidateRunProvenance({
    backendName: input.backendName,
    executionClass: input.executionClass,
    evidenceClass: input.evidenceClass,
    hardware: input.hardware,
  })

  const gitRevision = input.gitRevision !== undefined ? input.gitRevision : project.pinnedGitRevision
  if (gitRevision !== null && !GIT_REV_RE.test(gitRevision)) {
    throw new ResearchProjectError("gitRevision must be a 7..64 hex commit SHA.", "INVALID_GIT_REVISION", 400)
  }

  const lcid = input.circuitLcid.trim()
  const pcid = input.circuitPcid.trim()
  if (lcid.length < 4 || lcid.length > 160 || /[\x00-\x1f\s]/.test(lcid)) {
    throw new ResearchProjectError("circuitLcid must be 4..160 printable non-whitespace characters.", "INVALID_LCID", 400)
  }
  if (pcid.length < 4 || pcid.length > 160 || /[\x00-\x1f\s]/.test(pcid)) {
    throw new ResearchProjectError("circuitPcid must be 4..160 printable non-whitespace characters.", "INVALID_PCID", 400)
  }

  const qpySha256 = input.qpySha256 ? input.qpySha256.trim().toLowerCase() : null
  if (qpySha256 !== null && !HEX64_RE.test(qpySha256)) {
    throw new ResearchProjectError("qpySha256 must be a 64-hex SHA-256 digest.", "INVALID_QPY_SHA256", 400)
  }
  if (!HEX64_RE.test(input.sourceSha256)) {
    throw new ResearchProjectError("sourceSha256 must be a 64-hex SHA-256 digest.", "INVALID_SOURCE_SHA256", 400)
  }
  if (!HEX64_RE.test(input.qasmSha256)) {
    throw new ResearchProjectError("qasmSha256 must be a 64-hex SHA-256 digest.", "INVALID_QASM_SHA256", 400)
  }
  if (!HEX64_RE.test(input.receiptJcsSha256)) {
    throw new ResearchProjectError("receiptJcsSha256 must be a 64-hex SHA-256 digest.", "INVALID_RECEIPT_SHA256", 400)
  }
  if (!HEX64_RE.test(input.rawArtifactSha256)) {
    throw new ResearchProjectError("rawArtifactSha256 must be a 64-hex SHA-256 digest.", "INVALID_ARTIFACT_SHA256", 400)
  }
  if (!Number.isInteger(input.shots) || input.shots < 1 || input.shots > 1_000_000) {
    throw new ResearchProjectError("shots must be an integer between 1 and 1,000,000.", "INVALID_SHOTS", 400)
  }
  const seed = input.seed ?? null
  if (seed !== null && (!Number.isInteger(seed) || seed < 0)) {
    throw new ResearchProjectError("seed must be a non-negative integer.", "INVALID_SEED", 400)
  }
  const receiptId = input.receiptId.trim()
  if (receiptId.length < 8 || receiptId.length > 128) {
    throw new ResearchProjectError("receiptId must be 8..128 characters.", "INVALID_RECEIPT_ID", 400)
  }

  const campaignCode =
    input.campaignCode !== undefined ? (input.campaignCode?.trim() || null) : project.campaignCode
  const zenodoDoi =
    input.zenodoDoi !== undefined ? (input.zenodoDoi?.trim() || null) : project.zenodoDoi
  if (zenodoDoi !== null && !DOI_RE.test(zenodoDoi)) {
    throw new ResearchProjectError("zenodoDoi must be a valid DOI.", "INVALID_DOI", 400)
  }

  const createdAt = input.nowIso ?? new Date().toISOString()
  const run: ProjectRunRecord = {
    runId,
    projectId: project.projectId,
    orgId: project.orgId,
    gitRevision,
    circuitLcid: lcid,
    circuitPcid: pcid,
    qpySha256,
    sourceSha256: input.sourceSha256,
    qasmSha256: input.qasmSha256,
    backendName: input.backendName.trim(),
    executionClass: provenance.executionClass,
    evidenceClass: provenance.evidenceClass,
    hardware: provenance.hardware,
    shots: input.shots,
    seed,
    receiptId,
    receiptJcsSha256: input.receiptJcsSha256,
    rawArtifactSha256: input.rawArtifactSha256,
    campaignCode,
    zenodoDoi,
    metricsSummary: input.metricsSummary ? { ...input.metricsSummary } : {},
    recordedBy: input.recordedBy.trim(),
    createdAt,
  }

  const artifacts: ProjectArtifactRecord[] = (input.artifacts ?? []).map((a) => {
    const artifactId = a.artifactId ?? crypto.randomUUID()
    if (!UUID_RE.test(artifactId)) {
      throw new ResearchProjectError("artifactId must be a valid UUID.", "INVALID_ARTIFACT_ID", 400)
    }
    if (!(ARTIFACT_KINDS as readonly string[]).includes(a.artifactKind)) {
      throw new ResearchProjectError(`Invalid artifactKind "${String(a.artifactKind)}".`, "INVALID_ARTIFACT_KIND", 400)
    }
    if (!HEX64_RE.test(a.sha256)) {
      throw new ResearchProjectError("Artifact sha256 must be a 64-hex digest.", "INVALID_ARTIFACT_SHA256", 400)
    }
    return {
      artifactId,
      projectId: project.projectId,
      runId,
      orgId: project.orgId,
      artifactKind: a.artifactKind,
      locator: a.locator.trim(),
      sha256: a.sha256,
      parentArtifactId: a.parentArtifactId ?? null,
      metadata: a.metadata ? { ...a.metadata } : {},
      createdAt,
    }
  })

  return { run, artifacts }
}

function buildSimulationRunPayload(
  input: SimulateAndRecordRunInput,
): {
  recordInput: RecordProjectRunInput
  receiptSha256: string
  outputCounts: Record<string, number>
} {
  const compiled = compileSource(input.source)
  if (!compiled.ok) {
    const diag = compiled.diagnostics.map((d) => `line ${d.line}: ${d.message}`).join("; ")
    throw new ResearchProjectError(
      `Circuit compile gate failed: ${diag || "invalid circuit syntax"}`,
      "CIRCUIT_COMPILE_FAILED",
      422,
    )
  }

  const shots = input.shots ?? 1024
  if (!Number.isInteger(shots) || shots < 1 || shots > 100_000) {
    throw new ResearchProjectError("Simulation shots must be an integer in 1..100,000.", "INVALID_SHOTS", 400)
  }
  const seed = input.seed ?? 42
  const noise: NoiseConfig = {
    depolarizing1Q: input.noise?.depolarizing1Q ?? 0,
    depolarizing2Q: input.noise?.depolarizing2Q ?? 0,
    readoutError: input.noise?.readoutError ?? 0,
  }
  const nowIso = input.nowIso ?? new Date().toISOString()

  const sim = simulateSource(input.source, { shots, seed, noise })
  if (!sim.ok) {
    throw new ResearchProjectError("Offline statevector simulation failed.", "SIMULATION_FAILED", 422)
  }

  const bundle = buildEvidenceReceiptV2(sim, {
    source: input.source,
    executionMode: "ui-thread-ts",
    createdAt: nowIso,
  })
  const report = verifyEvidenceReceiptBundle(bundle)
  if (!report.ok || report.dimensions.payload_integrity !== "INTEGRITY_VERIFIED") {
    throw new ResearchProjectError(
      `Generated EvidenceReceipt v2 failed self-verification: ${report.errors.join("; ")}`,
      "RECEIPT_VERIFICATION_FAILED",
      500,
    )
  }

  const sourceArtifactId = crypto.randomUUID()
  const qasmArtifactId = crypto.randomUUID()
  const receiptArtifactId = crypto.randomUUID()
  const countsArtifactId = crypto.randomUUID()

  const circuitLcid = `lcid:sha256:${compiled.sourceSha256}`
  const circuitPcid = `pcid:sha256:${compiled.qasmSha256}`
  const rawArtifactSha256 = jcsSha256Hex({
    source_sha256: compiled.sourceSha256,
    qasm_sha256: compiled.qasmSha256,
    output_digest: bundle.receipt.output_digest,
  })

  const artifacts: NonNullable<RecordProjectRunInput["artifacts"]> = [
    {
      artifactId: sourceArtifactId,
      artifactKind: "circuit_source",
      locator: `circuit://${compiled.programName}.${compiled.language === "dna-lang" ? "dna" : "qasm"}`,
      sha256: compiled.sourceSha256,
      parentArtifactId: null,
      metadata: {
        language: compiled.language,
        programName: compiled.programName,
        numQubits: compiled.numQubits,
      },
    },
    {
      artifactId: qasmArtifactId,
      artifactKind: "compiled_qasm",
      locator: `qasm3://${compiled.programName}.qasm`,
      sha256: compiled.qasmSha256,
      parentArtifactId: sourceArtifactId,
      metadata: {
        depth: compiled.metrics.depth,
        twoQubitGates: compiled.metrics.twoQubitGates,
      },
    },
    {
      artifactId: receiptArtifactId,
      artifactKind: "evidence_receipt_v2",
      locator: `receipt://${bundle.receipt.receipt_id}`,
      sha256: bundle.receipt.receipt_sha256,
      parentArtifactId: qasmArtifactId,
      metadata: {
        canonicalization: "RFC-8785-JCS",
        evidenceClass: "SIMULATED",
        hardware: false,
      },
    },
    {
      artifactId: countsArtifactId,
      artifactKind: "histogram_counts",
      locator: `counts://${bundle.receipt.receipt_id}`,
      sha256: bundle.receipt.output_sha256,
      parentArtifactId: receiptArtifactId,
      metadata: {
        shots: sim.shots,
        seed: sim.seed,
        entropyBits: bundle.receipt.output_digest.entropy_bits,
        parityExpectation: bundle.receipt.output_digest.parity_expectation,
      },
    },
  ]

  return {
    recordInput: {
      runId: input.runId,
      projectId: input.projectId,
      orgId: input.orgId,
      gitRevision: input.gitRevision,
      circuitLcid,
      circuitPcid,
      qpySha256: input.qpySha256 ?? null,
      sourceSha256: compiled.sourceSha256,
      qasmSha256: compiled.qasmSha256,
      backendName: input.backendName ?? "dna-lang-ts-statevector",
      executionClass: "CLASSICAL_SIMULATOR",
      evidenceClass: "SIMULATED",
      hardware: false,
      shots: sim.shots,
      seed: sim.seed,
      receiptId: bundle.receipt.receipt_id,
      receiptJcsSha256: bundle.receipt.receipt_sha256,
      rawArtifactSha256,
      campaignCode: input.campaignCode,
      zenodoDoi: input.zenodoDoi,
      metricsSummary: {
        numQubits: compiled.numQubits,
        depth: compiled.metrics.depth,
        twoQubitGates: compiled.metrics.twoQubitGates,
        entropyBits: bundle.receipt.output_digest.entropy_bits,
        parityExpectation: bundle.receipt.output_digest.parity_expectation,
        counts: bundle.receipt.output_digest.counts,
      },
      recordedBy: input.recordedBy,
      artifacts,
      nowIso,
    },
    receiptSha256: bundle.receipt.receipt_sha256,
    outputCounts: bundle.receipt.output_digest.counts,
  }
}

function reconcileReplayCandidates(
  query: ReplayDeepLinkQuery,
  candidates: readonly ProjectRunRecord[],
  artifactsForRun: (runId: string) => ProjectArtifactRecord[],
  includePublishedLedger: boolean,
): ReplayLookupResult {
  const matchedRuns: ProjectRunRecord[] = []
  const mismatches: ReplayLookupMismatch[] = []

  for (const run of candidates) {
    const primaryHit =
      (query.pcid !== null && circuitIdentifiersMatch(run.circuitPcid, query.pcid)) ||
      (query.lcid !== null && circuitIdentifiersMatch(run.circuitLcid, query.lcid)) ||
      (query.qpySha256 !== null && run.qpySha256 === query.qpySha256) ||
      (!query.pcid && !query.lcid && !query.qpySha256 && query.doi !== null && run.zenodoDoi === query.doi) ||
      (!query.pcid &&
        !query.lcid &&
        !query.qpySha256 &&
        !query.doi &&
        query.campaign !== null &&
        run.campaignCode?.toLowerCase() === query.campaign.toLowerCase())

    if (!primaryHit) continue

    let runHasMismatch = false
    if (query.qpySha256 !== null && run.qpySha256 !== query.qpySha256) {
      runHasMismatch = true
      mismatches.push({
        runId: run.runId,
        field: "qpy_sha256",
        expected: query.qpySha256,
        actual: run.qpySha256,
      })
    }
    if (query.doi !== null && run.zenodoDoi !== query.doi) {
      runHasMismatch = true
      mismatches.push({
        runId: run.runId,
        field: "doi",
        expected: query.doi,
        actual: run.zenodoDoi,
      })
    }
    if (
      query.campaign !== null &&
      (!run.campaignCode || run.campaignCode.toLowerCase() !== query.campaign.toLowerCase())
    ) {
      runHasMismatch = true
      mismatches.push({
        runId: run.runId,
        field: "campaign",
        expected: query.campaign,
        actual: run.campaignCode,
      })
    }
    if (
      query.backend !== null &&
      !run.backendName.toLowerCase().includes(query.backend.toLowerCase())
    ) {
      runHasMismatch = true
      mismatches.push({
        runId: run.runId,
        field: "backend",
        expected: query.backend,
        actual: run.backendName,
      })
    }

    if (!runHasMismatch) {
      matchedRuns.push(run)
    }
  }

  if (matchedRuns.length > 0) {
    const matchedArtifacts: ProjectArtifactRecord[] = []
    for (const r of matchedRuns) {
      matchedArtifacts.push(...artifactsForRun(r.runId))
    }
    return {
      ok: true,
      status: "MATCHED_PROJECT_RUN",
      query,
      verifiedIntegrity: mismatches.length === 0,
      matchedRuns,
      matchedArtifacts,
      publishedLedgerMatches: [],
      mismatches,
    }
  }

  if (mismatches.length > 0) {
    return {
      ok: false,
      status: "MISMATCH_CONFLICT",
      query,
      verifiedIntegrity: false,
      matchedRuns: [],
      matchedArtifacts: [],
      publishedLedgerMatches: [],
      mismatches,
    }
  }

  if (includePublishedLedger && (query.doi !== null || query.campaign !== null)) {
    const ledgerMatches = VERIFIED_EVIDENCE_LEDGER.filter((rec) => {
      const doiOk = query.doi ? rec.doi === query.doi : true
      const campaignOk = query.campaign
        ? rec.id.toLowerCase().includes(query.campaign.toLowerCase()) ||
          rec.title.toLowerCase().includes(query.campaign.toLowerCase())
        : true
      const backendOk = query.backend
        ? rec.backend.toLowerCase().includes(query.backend.toLowerCase())
        : true
      return doiOk && campaignOk && backendOk && rec.verdict !== "REFUTED"
    })

    if (ledgerMatches.length > 0) {
      const requestedCircuitDigest = query.pcid !== null || query.qpySha256 !== null || query.lcid !== null
      return {
        ok: !requestedCircuitDigest,
        status: requestedCircuitDigest ? "PARTIAL_PUBLISHED_LEDGER_MATCH" : "MATCHED_PUBLISHED_LEDGER",
        query,
        verifiedIntegrity: !requestedCircuitDigest,
        matchedRuns: [],
        matchedArtifacts: [],
        publishedLedgerMatches: ledgerMatches,
        mismatches: [],
      }
    }
  }

  return {
    ok: false,
    status: "NOT_FOUND",
    query,
    verifiedIntegrity: false,
    matchedRuns: [],
    matchedArtifacts: [],
    publishedLedgerMatches: [],
    mismatches: [],
  }
}

// ── Deterministic File-Free In-Memory Fallback Store ─────────────────────────

export class InMemoryResearchProjectStore implements ResearchProjectStore {
  readonly backendInfo: NeonStoreBackendInfo
  private projects: Map<string, ResearchProject>
  private runs: Map<string, ProjectRunRecord>
  private artifacts: Map<string, ProjectArtifactRecord>
  private drafts: Map<string, ProjectPaperDraftRecord>

  constructor(backendInfo?: NeonStoreBackendInfo) {
    this.backendInfo = backendInfo ?? {
      backend: "in_memory_fallback",
      configured: false,
      envSource: "none",
      connectionFingerprint: null,
    }
    this.projects = new Map()
    this.runs = new Map()
    this.artifacts = new Map()
    this.drafts = new Map()
  }

  async createProject(input: CreateResearchProjectInput): Promise<ResearchProject> {
    const validated = validateCreateProjectInput(input)
    for (const existing of this.projects.values()) {
      if (existing.orgId === validated.orgId && existing.slug === validated.slug) {
        throw new ResearchProjectError(
          `A research project with slug "${validated.slug}" already exists in this organization.`,
          "DUPLICATE_PROJECT_SLUG",
          409,
        )
      }
    }

    const project: ResearchProject = {
      projectId: validated.projectId,
      orgId: validated.orgId,
      workspaceId: validated.workspaceId,
      slug: validated.slug,
      title: validated.title,
      summary: validated.summary,
      campaignCode: validated.campaignCode,
      zenodoDoi: validated.zenodoDoi,
      githubRepo: validated.githubRepo,
      githubBranch: validated.githubBranch,
      pinnedGitRevision: validated.pinnedGitRevision,
      byokModelConfig: validated.byokModelConfig,
      createdBy: validated.createdBy,
      archived: false,
      createdAt: validated.nowIso,
      updatedAt: validated.nowIso,
    }
    this.projects.set(project.projectId, project)
    return { ...project }
  }

  async getProject(orgId: string, projectId: string): Promise<ResearchProject | null> {
    const found = this.projects.get(projectId)
    if (!found || found.orgId !== orgId || found.archived) return null
    return { ...found }
  }

  async searchProjects(filter: SearchProjectsFilter): Promise<ResearchProject[]> {
    if (!UUID_RE.test(filter.orgId)) {
      throw new ResearchProjectError("orgId must be a valid UUID.", "INVALID_ORG_ID", 400)
    }
    const q = filter.query?.trim().toLowerCase() ?? ""
    const campaign = filter.campaignCode?.trim().toLowerCase() ?? ""
    const doi = filter.zenodoDoi?.trim() ?? ""
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 25), 1), 100)

    const items: ResearchProject[] = []
    for (const p of this.projects.values()) {
      if (p.orgId !== filter.orgId || p.archived) continue
      if (campaign && (p.campaignCode?.toLowerCase() ?? "") !== campaign) continue
      if (doi && (p.zenodoDoi ?? "") !== doi) continue
      if (q) {
        const hay = `${p.title} ${p.summary} ${p.slug} ${p.campaignCode ?? ""} ${p.githubRepo ?? ""}`.toLowerCase()
        const terms = q.split(/\s+/).filter(Boolean)
        if (!terms.every((t) => hay.includes(t))) continue
      }
      items.push({ ...p })
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return items.slice(0, limit)
  }

  async bindGitHubRevision(input: BindGitHubRevisionInput): Promise<ResearchProject> {
    const existing = this.projects.get(input.projectId)
    if (!existing || existing.orgId !== input.orgId || existing.archived) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    const repoParsed = GitHubRepoSchema.safeParse(input.githubRepo)
    if (!repoParsed.success) {
      throw new ResearchProjectError("Invalid GitHub repository (expected owner/name).", "INVALID_GITHUB_REPO", 400)
    }
    const branchParsed = GitHubBranchSchema.safeParse(input.githubBranch ?? existing.githubBranch)
    if (!branchParsed.success) {
      throw new ResearchProjectError("Invalid GitHub branch name.", "INVALID_GITHUB_BRANCH", 400)
    }
    const commitSha = input.commitSha.trim().toLowerCase()
    if (!GIT_REV_RE.test(commitSha)) {
      throw new ResearchProjectError("commitSha must be a 7..64 hex git commit digest.", "INVALID_GIT_REVISION", 400)
    }

    const updated: ResearchProject = {
      ...existing,
      githubRepo: repoParsed.data,
      githubBranch: branchParsed.data,
      pinnedGitRevision: commitSha,
      updatedAt: input.nowIso ?? new Date().toISOString(),
    }
    this.projects.set(updated.projectId, updated)
    return { ...updated }
  }

  async bindByokModelConfig(input: BindByokModelInput): Promise<ResearchProject> {
    const existing = this.projects.get(input.projectId)
    if (!existing || existing.orgId !== input.orgId || existing.archived) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    const validatedRef = validateByokModelReference(input.byokModelConfig)
    const updated: ResearchProject = {
      ...existing,
      byokModelConfig: validatedRef,
      updatedAt: input.nowIso ?? new Date().toISOString(),
    }
    this.projects.set(updated.projectId, updated)
    return { ...updated }
  }

  async recordProjectRun(input: RecordProjectRunInput): Promise<{
    run: ProjectRunRecord
    artifacts: ProjectArtifactRecord[]
  }> {
    const project = this.projects.get(input.projectId)
    if (!project || project.orgId !== input.orgId || project.archived) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    const { run, artifacts } = validateRecordRunInput(input, project)
    if (this.runs.has(run.runId)) {
      throw new ResearchProjectError(`Run "${run.runId}" already exists.`, "DUPLICATE_RUN_ID", 409)
    }
    this.runs.set(run.runId, run)
    for (const art of artifacts) {
      this.artifacts.set(art.artifactId, art)
    }
    this.projects.set(project.projectId, {
      ...project,
      updatedAt: run.createdAt,
    })
    return {
      run: { ...run },
      artifacts: artifacts.map((a) => ({ ...a })),
    }
  }

  async simulateAndRecordProjectRun(input: SimulateAndRecordRunInput): Promise<{
    run: ProjectRunRecord
    artifacts: ProjectArtifactRecord[]
    receiptSha256: string
    outputCounts: Record<string, number>
  }> {
    const built = buildSimulationRunPayload(input)
    const saved = await this.recordProjectRun(built.recordInput)
    return {
      ...saved,
      receiptSha256: built.receiptSha256,
      outputCounts: built.outputCounts,
    }
  }

  async listProjectRuns(orgId: string, projectId: string): Promise<ProjectRunRecord[]> {
    const out: ProjectRunRecord[] = []
    for (const r of this.runs.values()) {
      if (r.orgId === orgId && r.projectId === projectId) {
        out.push({ ...r })
      }
    }
    out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return out
  }

  async listProjectArtifacts(
    orgId: string,
    projectId: string,
    runId?: string,
  ): Promise<ProjectArtifactRecord[]> {
    const out: ProjectArtifactRecord[] = []
    for (const a of this.artifacts.values()) {
      if (a.orgId !== orgId || a.projectId !== projectId) continue
      if (runId !== undefined && a.runId !== runId) continue
      out.push({ ...a })
    }
    out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return out
  }

  async savePaperDraft(input: SavePaperDraftInput): Promise<{
    draft: ProjectPaperDraftRecord
    manifest: PaperDraftReviewManifest
  }> {
    const project = this.projects.get(input.projectId)
    if (!project || project.orgId !== input.orgId || project.archived) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    const draftId = input.draftId ?? crypto.randomUUID()
    if (!UUID_RE.test(draftId)) {
      throw new ResearchProjectError("draftId must be a valid UUID.", "INVALID_DRAFT_ID", 400)
    }
    const title = input.title.trim()
    if (title.length < 1 || title.length > 300) {
      throw new ResearchProjectError("Draft title must be 1..300 characters.", "INVALID_DRAFT_TITLE", 400)
    }
    const gitRevision = input.gitRevision !== undefined ? input.gitRevision : project.pinnedGitRevision
    if (gitRevision !== null && !GIT_REV_RE.test(gitRevision)) {
      throw new ResearchProjectError("gitRevision must be a 7..64 hex commit SHA.", "INVALID_GIT_REVISION", 400)
    }

    const availableRuns = await this.listProjectRuns(input.orgId, input.projectId)
    const manifest = auditPaperDraft({
      projectId: input.projectId,
      title,
      gitRevision,
      sections: input.sections,
      availableRuns,
    })

    const rejectOnFirewall = input.rejectOnFirewallViolation ?? true
    if (rejectOnFirewall && !manifest.firewallClean) {
      throw new PaperDraftFirewallError(
        `Manuscript draft rejected by SYS-024 / provenance firewall (${manifest.firewallViolations.map((v) => v.claimKey).join(", ")}).`,
        manifest,
      )
    }

    const nowIso = input.nowIso ?? new Date().toISOString()
    const draft: ProjectPaperDraftRecord = {
      draftId,
      projectId: project.projectId,
      orgId: project.orgId,
      title,
      status: manifest.status,
      gitRevision,
      sections: input.sections.map((s) => ({
        sectionId: s.sectionId,
        heading: s.heading,
        markdown: s.markdown,
        ...(s.linkedRunIds ? { linkedRunIds: [...s.linkedRunIds] } : {}),
        ...(s.claims ? { claims: s.claims.map((c) => ({ ...c, ...(c.linkedRunIds ? { linkedRunIds: [...c.linkedRunIds] } : {}) })) } : {}),
      })),
      evidenceLinks: manifest.evidenceLinks,
      evidenceGaps: manifest.evidenceGaps,
      firewallViolations: manifest.firewallViolations,
      reviewManifestJcsSha256: manifest.manifestJcsSha256,
      createdBy: input.createdBy.trim(),
      createdAt: nowIso,
      updatedAt: nowIso,
    }
    this.drafts.set(draft.draftId, draft)
    return { draft: { ...draft }, manifest }
  }

  async listPaperDrafts(orgId: string, projectId: string): Promise<ProjectPaperDraftRecord[]> {
    const out: ProjectPaperDraftRecord[] = []
    for (const d of this.drafts.values()) {
      if (d.orgId === orgId && d.projectId === projectId) {
        out.push({ ...d })
      }
    }
    out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return out
  }

  async lookupReplayByDeepLink(
    rawQuery: URL | URLSearchParams | string | Record<string, string | undefined | null>,
    opts?: { orgId?: string; includePublishedLedger?: boolean },
  ): Promise<ReplayLookupResult> {
    const query = parseReplayDeepLinkQuery(rawQuery)
    const candidates: ProjectRunRecord[] = []
    for (const r of this.runs.values()) {
      if (opts?.orgId && r.orgId !== opts.orgId) continue
      candidates.push(r)
    }
    return reconcileReplayCandidates(
      query,
      candidates,
      (runId) => {
        const list: ProjectArtifactRecord[] = []
        for (const a of this.artifacts.values()) {
          if (a.runId === runId) list.push({ ...a })
        }
        return list
      },
      opts?.includePublishedLedger ?? true,
    )
  }
}

// ── Neon Lakebase Postgres SQL Store (`@neondatabase/serverless`) ─────────────

export type SqlExecutor = (query: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

export function createNeonSqlExecutor(connectionString: string): SqlExecutor {
  const sql = neon(connectionString)
  return async (query: string, params: unknown[] = []) => {
    const rows = await sql(query, params)
    return rows as Record<string, unknown>[]
  }
}

function parseJsonColumn<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback
  if (typeof val === "string") {
    try {
      return JSON.parse(val) as T
    } catch {
      return fallback
    }
  }
  return val as T
}

function mapProjectRow(row: Record<string, unknown>): ResearchProject {
  const rawByok = parseJsonColumn<Record<string, unknown> | null>(row.byok_model_config, null)
  const hasByok = rawByok && typeof rawByok === "object" && typeof rawByok.credentialRefId === "string"
  return {
    projectId: String(row.project_id),
    orgId: String(row.org_id),
    workspaceId: row.workspace_id ? String(row.workspace_id) : null,
    slug: String(row.slug),
    title: String(row.title),
    summary: String(row.summary ?? ""),
    campaignCode: row.campaign_code ? String(row.campaign_code) : null,
    zenodoDoi: row.zenodo_doi ? String(row.zenodo_doi) : null,
    githubRepo: row.github_repo ? String(row.github_repo) : null,
    githubBranch: String(row.github_branch ?? "main"),
    pinnedGitRevision: row.pinned_git_revision ? String(row.pinned_git_revision) : null,
    byokModelConfig: hasByok ? validateByokModelReference(rawByok) : null,
    createdBy: String(row.created_by),
    archived: Boolean(row.archived),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  }
}

function mapRunRow(row: Record<string, unknown>): ProjectRunRecord {
  const provenance = normalizeAndValidateRunProvenance({
    backendName: String(row.backend_name),
    executionClass: String(row.execution_class) as CanonicalExecutionClass,
    evidenceClass: String(row.evidence_class) as CanonicalEvidenceClass,
    hardware: Boolean(row.hardware),
  })
  return {
    runId: String(row.run_id),
    projectId: String(row.project_id),
    orgId: String(row.org_id),
    gitRevision: row.git_revision ? String(row.git_revision) : null,
    circuitLcid: String(row.circuit_lcid),
    circuitPcid: String(row.circuit_pcid),
    qpySha256: row.qpy_sha256 ? String(row.qpy_sha256) : null,
    sourceSha256: String(row.source_sha256),
    qasmSha256: String(row.qasm_sha256),
    backendName: String(row.backend_name),
    executionClass: provenance.executionClass,
    evidenceClass: provenance.evidenceClass,
    hardware: provenance.hardware,
    shots: Number(row.shots),
    seed: row.seed !== null && row.seed !== undefined ? Number(row.seed) : null,
    receiptId: String(row.receipt_id),
    receiptJcsSha256: String(row.receipt_jcs_sha256),
    rawArtifactSha256: String(row.raw_artifact_sha256),
    campaignCode: row.campaign_code ? String(row.campaign_code) : null,
    zenodoDoi: row.zenodo_doi ? String(row.zenodo_doi) : null,
    metricsSummary: parseJsonColumn<Record<string, unknown>>(row.metrics_summary, {}),
    recordedBy: String(row.recorded_by),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  }
}

function mapArtifactRow(row: Record<string, unknown>): ProjectArtifactRecord {
  return {
    artifactId: String(row.artifact_id),
    projectId: String(row.project_id),
    runId: row.run_id ? String(row.run_id) : null,
    orgId: String(row.org_id),
    artifactKind: String(row.artifact_kind) as ProjectArtifactKind,
    locator: String(row.locator),
    sha256: String(row.sha256),
    parentArtifactId: row.parent_artifact_id ? String(row.parent_artifact_id) : null,
    metadata: parseJsonColumn<Record<string, unknown>>(row.metadata, {}),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  }
}

function mapDraftRow(row: Record<string, unknown>): ProjectPaperDraftRecord {
  return {
    draftId: String(row.draft_id),
    projectId: String(row.project_id),
    orgId: String(row.org_id),
    title: String(row.title),
    status: String(row.status) as PaperDraftStatus,
    gitRevision: row.git_revision ? String(row.git_revision) : null,
    sections: parseJsonColumn<PaperDraftSectionInput[]>(row.sections, []),
    evidenceLinks: parseJsonColumn<PaperDraftEvidenceLink[]>(row.evidence_links, []),
    evidenceGaps: parseJsonColumn<PaperDraftEvidenceGap[]>(row.evidence_gaps, []),
    firewallViolations: parseJsonColumn<PaperDraftFirewallViolation[]>(row.firewall_violations, []),
    reviewManifestJcsSha256: String(row.review_manifest_jcs_sha256),
    createdBy: String(row.created_by),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  }
}

export class NeonLakebaseResearchProjectStore implements ResearchProjectStore {
  readonly backendInfo: NeonStoreBackendInfo
  private sql: SqlExecutor

  constructor(sql: SqlExecutor, backendInfo: NeonStoreBackendInfo) {
    this.sql = sql
    this.backendInfo = backendInfo
  }

  async createProject(input: CreateResearchProjectInput): Promise<ResearchProject> {
    const v = validateCreateProjectInput(input)
    const rows = await this.sql(
      `INSERT INTO research_projects (
         project_id, org_id, workspace_id, slug, title, summary,
         campaign_code, zenodo_doi, github_repo, github_branch,
         pinned_git_revision, byok_model_config, created_by, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::timestamptz, $14::timestamptz)
       RETURNING *`,
      [
        v.projectId,
        v.orgId,
        v.workspaceId,
        v.slug,
        v.title,
        v.summary,
        v.campaignCode,
        v.zenodoDoi,
        v.githubRepo,
        v.githubBranch,
        v.pinnedGitRevision,
        JSON.stringify(v.byokModelConfig ?? {}),
        v.createdBy,
        v.nowIso,
      ],
    )
    if (!rows[0]) {
      throw new ResearchProjectError("Failed to create research project in Neon Lakebase Postgres.", "DB_WRITE_FAILED", 500)
    }
    return mapProjectRow(rows[0])
  }

  async getProject(orgId: string, projectId: string): Promise<ResearchProject | null> {
    if (!UUID_RE.test(orgId) || !UUID_RE.test(projectId)) return null
    const rows = await this.sql(
      `SELECT * FROM research_projects
       WHERE org_id = $1 AND project_id = $2 AND archived = false
       LIMIT 1`,
      [orgId, projectId],
    )
    return rows[0] ? mapProjectRow(rows[0]) : null
  }

  async searchProjects(filter: SearchProjectsFilter): Promise<ResearchProject[]> {
    if (!UUID_RE.test(filter.orgId)) {
      throw new ResearchProjectError("orgId must be a valid UUID.", "INVALID_ORG_ID", 400)
    }
    const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 25), 1), 100)
    const q = filter.query?.trim() || null
    const campaign = filter.campaignCode?.trim() || null
    const doi = filter.zenodoDoi?.trim() || null

    const rows = await this.sql(
      `SELECT * FROM research_projects
       WHERE org_id = $1
         AND archived = false
         AND ($2::text IS NULL OR search_tsv @@ plainto_tsquery('english', $2) OR title ILIKE '%' || $2 || '%')
         AND ($3::text IS NULL OR lower(campaign_code) = lower($3))
         AND ($4::text IS NULL OR zenodo_doi = $4)
       ORDER BY updated_at DESC
       LIMIT $5`,
      [filter.orgId, q, campaign, doi, limit],
    )
    return rows.map(mapProjectRow)
  }

  async bindGitHubRevision(input: BindGitHubRevisionInput): Promise<ResearchProject> {
    const repoParsed = GitHubRepoSchema.safeParse(input.githubRepo)
    if (!repoParsed.success) {
      throw new ResearchProjectError("Invalid GitHub repository (expected owner/name).", "INVALID_GITHUB_REPO", 400)
    }
    const branchParsed = GitHubBranchSchema.safeParse(input.githubBranch ?? "main")
    if (!branchParsed.success) {
      throw new ResearchProjectError("Invalid GitHub branch name.", "INVALID_GITHUB_BRANCH", 400)
    }
    const commitSha = input.commitSha.trim().toLowerCase()
    if (!GIT_REV_RE.test(commitSha)) {
      throw new ResearchProjectError("commitSha must be a 7..64 hex git commit digest.", "INVALID_GIT_REVISION", 400)
    }
    const nowIso = input.nowIso ?? new Date().toISOString()

    const rows = await this.sql(
      `UPDATE research_projects
       SET github_repo = $3,
           github_branch = $4,
           pinned_git_revision = $5,
           updated_at = $6::timestamptz
       WHERE org_id = $1 AND project_id = $2 AND archived = false
       RETURNING *`,
      [input.orgId, input.projectId, repoParsed.data, branchParsed.data, commitSha, nowIso],
    )
    if (!rows[0]) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    return mapProjectRow(rows[0])
  }

  async bindByokModelConfig(input: BindByokModelInput): Promise<ResearchProject> {
    const validatedRef = validateByokModelReference(input.byokModelConfig)
    const nowIso = input.nowIso ?? new Date().toISOString()

    const rows = await this.sql(
      `UPDATE research_projects
       SET byok_model_config = $3::jsonb,
           updated_at = $4::timestamptz
       WHERE org_id = $1 AND project_id = $2 AND archived = false
       RETURNING *`,
      [input.orgId, input.projectId, JSON.stringify(validatedRef), nowIso],
    )
    if (!rows[0]) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    return mapProjectRow(rows[0])
  }

  async recordProjectRun(input: RecordProjectRunInput): Promise<{
    run: ProjectRunRecord
    artifacts: ProjectArtifactRecord[]
  }> {
    const project = await this.getProject(input.orgId, input.projectId)
    if (!project) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    const { run, artifacts } = validateRecordRunInput(input, project)

    const runRows = await this.sql(
      `INSERT INTO project_runs (
         run_id, project_id, org_id, git_revision, circuit_lcid, circuit_pcid,
         qpy_sha256, source_sha256, qasm_sha256, backend_name, execution_class,
         evidence_class, hardware, shots, seed, receipt_id, receipt_jcs_sha256,
         raw_artifact_sha256, campaign_code, zenodo_doi, metrics_summary,
         recorded_by, created_at
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10, $11,
         $12, $13, $14, $15, $16, $17,
         $18, $19, $20, $21::jsonb,
         $22, $23::timestamptz
       )
       RETURNING *`,
      [
        run.runId,
        run.projectId,
        run.orgId,
        run.gitRevision,
        run.circuitLcid,
        run.circuitPcid,
        run.qpySha256,
        run.sourceSha256,
        run.qasmSha256,
        run.backendName,
        run.executionClass,
        run.evidenceClass,
        run.hardware,
        run.shots,
        run.seed,
        run.receiptId,
        run.receiptJcsSha256,
        run.rawArtifactSha256,
        run.campaignCode,
        run.zenodoDoi,
        JSON.stringify(run.metricsSummary),
        run.recordedBy,
        run.createdAt,
      ],
    )
    if (!runRows[0]) {
      throw new ResearchProjectError("Failed to persist project run.", "DB_WRITE_FAILED", 500)
    }

    const savedArtifacts: ProjectArtifactRecord[] = []
    for (const art of artifacts) {
      const artRows = await this.sql(
        `INSERT INTO project_artifacts (
           artifact_id, project_id, run_id, org_id, artifact_kind,
           locator, sha256, parent_artifact_id, metadata, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::timestamptz)
         RETURNING *`,
        [
          art.artifactId,
          art.projectId,
          art.runId,
          art.orgId,
          art.artifactKind,
          art.locator,
          art.sha256,
          art.parentArtifactId,
          JSON.stringify(art.metadata),
          art.createdAt,
        ],
      )
      if (artRows[0]) savedArtifacts.push(mapArtifactRow(artRows[0]))
    }

    await this.sql(
      `UPDATE research_projects SET updated_at = $3::timestamptz WHERE org_id = $1 AND project_id = $2`,
      [run.orgId, run.projectId, run.createdAt],
    )

    return {
      run: mapRunRow(runRows[0]),
      artifacts: savedArtifacts,
    }
  }

  async simulateAndRecordProjectRun(input: SimulateAndRecordRunInput): Promise<{
    run: ProjectRunRecord
    artifacts: ProjectArtifactRecord[]
    receiptSha256: string
    outputCounts: Record<string, number>
  }> {
    const built = buildSimulationRunPayload(input)
    const saved = await this.recordProjectRun(built.recordInput)
    return {
      ...saved,
      receiptSha256: built.receiptSha256,
      outputCounts: built.outputCounts,
    }
  }

  async listProjectRuns(orgId: string, projectId: string): Promise<ProjectRunRecord[]> {
    const rows = await this.sql(
      `SELECT * FROM project_runs
       WHERE org_id = $1 AND project_id = $2
       ORDER BY created_at DESC`,
      [orgId, projectId],
    )
    return rows.map(mapRunRow)
  }

  async listProjectArtifacts(
    orgId: string,
    projectId: string,
    runId?: string,
  ): Promise<ProjectArtifactRecord[]> {
    const rows = await this.sql(
      `SELECT * FROM project_artifacts
       WHERE org_id = $1
         AND project_id = $2
         AND ($3::uuid IS NULL OR run_id = $3::uuid)
       ORDER BY created_at ASC`,
      [orgId, projectId, runId ?? null],
    )
    return rows.map(mapArtifactRow)
  }

  async savePaperDraft(input: SavePaperDraftInput): Promise<{
    draft: ProjectPaperDraftRecord
    manifest: PaperDraftReviewManifest
  }> {
    const project = await this.getProject(input.orgId, input.projectId)
    if (!project) {
      throw new ResearchProjectError("Research project not found.", "PROJECT_NOT_FOUND", 404)
    }
    const draftId = input.draftId ?? crypto.randomUUID()
    if (!UUID_RE.test(draftId)) {
      throw new ResearchProjectError("draftId must be a valid UUID.", "INVALID_DRAFT_ID", 400)
    }
    const title = input.title.trim()
    if (title.length < 1 || title.length > 300) {
      throw new ResearchProjectError("Draft title must be 1..300 characters.", "INVALID_DRAFT_TITLE", 400)
    }
    const gitRevision = input.gitRevision !== undefined ? input.gitRevision : project.pinnedGitRevision
    if (gitRevision !== null && !GIT_REV_RE.test(gitRevision)) {
      throw new ResearchProjectError("gitRevision must be a 7..64 hex commit SHA.", "INVALID_GIT_REVISION", 400)
    }

    const availableRuns = await this.listProjectRuns(input.orgId, input.projectId)
    const manifest = auditPaperDraft({
      projectId: input.projectId,
      title,
      gitRevision,
      sections: input.sections,
      availableRuns,
    })

    const rejectOnFirewall = input.rejectOnFirewallViolation ?? true
    if (rejectOnFirewall && !manifest.firewallClean) {
      throw new PaperDraftFirewallError(
        `Manuscript draft rejected by SYS-024 / provenance firewall (${manifest.firewallViolations.map((v) => v.claimKey).join(", ")}).`,
        manifest,
      )
    }

    const nowIso = input.nowIso ?? new Date().toISOString()
    const rows = await this.sql(
      `INSERT INTO project_paper_drafts (
         draft_id, project_id, org_id, title, status, git_revision,
         sections, evidence_links, evidence_gaps, firewall_violations,
         review_manifest_jcs_sha256, created_by, created_at, updated_at
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb,
         $11, $12, $13::timestamptz, $13::timestamptz
       )
       RETURNING *`,
      [
        draftId,
        project.projectId,
        project.orgId,
        title,
        manifest.status,
        gitRevision,
        JSON.stringify(input.sections),
        JSON.stringify(manifest.evidenceLinks),
        JSON.stringify(manifest.evidenceGaps),
        JSON.stringify(manifest.firewallViolations),
        manifest.manifestJcsSha256,
        input.createdBy.trim(),
        nowIso,
      ],
    )
    if (!rows[0]) {
      throw new ResearchProjectError("Failed to save paper draft.", "DB_WRITE_FAILED", 500)
    }
    return { draft: mapDraftRow(rows[0]), manifest }
  }

  async listPaperDrafts(orgId: string, projectId: string): Promise<ProjectPaperDraftRecord[]> {
    const rows = await this.sql(
      `SELECT * FROM project_paper_drafts
       WHERE org_id = $1 AND project_id = $2
       ORDER BY updated_at DESC`,
      [orgId, projectId],
    )
    return rows.map(mapDraftRow)
  }

  async lookupReplayByDeepLink(
    rawQuery: URL | URLSearchParams | string | Record<string, string | undefined | null>,
    opts?: { orgId?: string; includePublishedLedger?: boolean },
  ): Promise<ReplayLookupResult> {
    const query = parseReplayDeepLinkQuery(rawQuery)
    const pcidHex = query.pcid ? normalizeCircuitIdentifierHex(query.pcid) : null
    const lcidHex = query.lcid ? normalizeCircuitIdentifierHex(query.lcid) : null

    const rows = await this.sql(
      `SELECT * FROM project_runs
       WHERE ($1::uuid IS NULL OR org_id = $1::uuid)
         AND (
           ($2::text IS NOT NULL AND (lower(circuit_pcid) = lower($2) OR lower(circuit_pcid) = 'pcid:sha256:' || $3))
           OR ($4::text IS NOT NULL AND (lower(circuit_lcid) = lower($4) OR lower(circuit_lcid) = 'lcid:sha256:' || $5))
           OR ($6::text IS NOT NULL AND qpy_sha256 = $6)
           OR ($7::text IS NOT NULL AND zenodo_doi = $7)
           OR ($8::text IS NOT NULL AND lower(campaign_code) = lower($8))
         )
       ORDER BY created_at DESC
       LIMIT 50`,
      [
        opts?.orgId ?? null,
        query.pcid,
        pcidHex,
        query.lcid,
        lcidHex,
        query.qpySha256,
        query.doi,
        query.campaign,
      ],
    )
    const candidates = rows.map(mapRunRow)
    const runIds = candidates.map((r) => r.runId)
    const artifactsByRun = new Map<string, ProjectArtifactRecord[]>()

    if (runIds.length > 0) {
      const artRows = await this.sql(
        `SELECT * FROM project_artifacts WHERE run_id = ANY($1::uuid[]) ORDER BY created_at ASC`,
        [runIds],
      )
      for (const ar of artRows) {
        const mapped = mapArtifactRow(ar)
        if (mapped.runId) {
          const arr = artifactsByRun.get(mapped.runId) ?? []
          arr.push(mapped)
          artifactsByRun.set(mapped.runId, arr)
        }
      }
    }

    return reconcileReplayCandidates(
      query,
      candidates,
      (runId) => artifactsByRun.get(runId) ?? [],
      opts?.includePublishedLedger ?? true,
    )
  }
}

// ── Connection Resolution & Store Factory ─────────────────────────────────────

function maskNeonConnectionFingerprint(connectionString: string): string {
  const digest = crypto.createHash("sha256").update(connectionString, "utf8").digest("hex").slice(0, 8)
  return `neon:len${connectionString.length}:${digest}`
}

export function resolveNeonConnectionConfig(
  env: Record<string, string | undefined> = process.env,
): {
  info: NeonStoreBackendInfo
  connectionString: string | null
} {
  if (env.OSIRIS_NEON_FORCE_MEMORY === "1") {
    return {
      info: {
        backend: "in_memory_fallback",
        configured: false,
        envSource: "none",
        connectionFingerprint: null,
      },
      connectionString: null,
    }
  }

  const neonUrl = env.NEON_DATABASE_URL?.trim()
  const dbUrl = env.DATABASE_URL?.trim()
  const chosen = neonUrl || dbUrl || ""
  const envSource: "NEON_DATABASE_URL" | "DATABASE_URL" | "none" = neonUrl
    ? "NEON_DATABASE_URL"
    : dbUrl
      ? "DATABASE_URL"
      : "none"

  if (!chosen || !/^postgres(?:ql)?:\/\//i.test(chosen)) {
    return {
      info: {
        backend: "in_memory_fallback",
        configured: false,
        envSource: "none",
        connectionFingerprint: null,
      },
      connectionString: null,
    }
  }

  return {
    info: {
      backend: "neon_lakebase",
      configured: true,
      envSource,
      connectionFingerprint: maskNeonConnectionFingerprint(chosen),
    },
    connectionString: chosen,
  }
}

const defaultMemoryFallbackStore = new InMemoryResearchProjectStore()

export function createResearchProjectStore(opts?: {
  env?: Record<string, string | undefined>
  sql?: SqlExecutor
  fallbackStore?: InMemoryResearchProjectStore
}): ResearchProjectStore {
  if (opts?.sql) {
    return new NeonLakebaseResearchProjectStore(opts.sql, {
      backend: "neon_lakebase",
      configured: true,
      envSource: "injected_sql",
      connectionFingerprint: "neon:injected:00000000",
    })
  }

  const resolved = resolveNeonConnectionConfig(opts?.env ?? process.env)
  if (resolved.connectionString) {
    return new NeonLakebaseResearchProjectStore(
      createNeonSqlExecutor(resolved.connectionString),
      resolved.info,
    )
  }

  return opts?.fallbackStore ?? defaultMemoryFallbackStore
}

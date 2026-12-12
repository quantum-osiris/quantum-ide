/**
 * Pure Web `Request` / `Response` dispatcher for `/api/osiris/research-projects`.
 *
 * Kept free of `next/headers` and `server-only` so both the Next.js App Router route
 * (`app/api/osiris/research-projects/route.ts`) and `node --test` suites exercise the
 * exact same HTTP parsing, body-size guard, strict I-JSON validation, authorization checks,
 * provenance gates, and `Cache-Control: no-store` response formatting.
 */

import { parseJsonStrict } from "../osiris/jcs.ts"
import {
  auditPaperDraft,
  createResearchProjectStore,
  PaperDraftFirewallError,
  ProvenanceViolationError,
  ResearchProjectError,
  SecretLeakRefusalError,
  UUID_RE,
  type CanonicalEvidenceClass,
  type InputExecutionClass,
  type PaperDraftSectionInput,
  type ProjectArtifactKind,
  type ResearchProjectStore,
} from "./research-projects.ts"

export const RESEARCH_PROJECTS_ROUTE = "/api/osiris/research-projects"
export const MAX_RESEARCH_PROJECT_BODY_BYTES = 131_072
const NO_STORE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
}

export interface AuthenticatedActorContext {
  userId: string
  defaultOrgId?: string | null
  defaultWorkspaceId?: string | null
  isMemberOfOrg: (orgId: string) => Promise<boolean>
}

export type AuthResolverResult =
  | { status: "authenticated"; actor: AuthenticatedActorContext }
  | { status: "unauthenticated" }
  | { status: "unconfigured" }

export interface DispatchResearchProjectsDeps {
  store?: ResearchProjectStore
  resolveAuth: (request: Request) => Promise<AuthResolverResult>
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: NO_STORE_HEADERS,
  })
}

function errorToResponse(err: unknown): Response {
  if (err instanceof PaperDraftFirewallError) {
    return jsonResponse(
      {
        ok: false,
        error: err.message,
        error_code: err.errorCode,
        firewall: true,
        manifest: err.manifest,
      },
      err.httpStatus,
    )
  }
  if (
    err instanceof ProvenanceViolationError ||
    err instanceof SecretLeakRefusalError ||
    err instanceof ResearchProjectError
  ) {
    return jsonResponse(
      {
        ok: false,
        error: err.message,
        error_code: err.errorCode,
      },
      err.httpStatus,
    )
  }
  return jsonResponse(
    {
      ok: false,
      error: "Internal research project store error.",
      error_code: "INTERNAL_ERROR",
    },
    500,
  )
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

export async function dispatchResearchProjectsGet(
  request: Request,
  deps: DispatchResearchProjectsDeps,
): Promise<Response> {
  const store = deps.store ?? createResearchProjectStore()
  const url = new URL(request.url)
  const mode = url.searchParams.get("mode")?.trim()

  try {
    // 1. Deep-link PCID / DOI / QPY replay & verification mode (`?source=quantumosiris&mode=verify&...`)
    if (mode === "verify" || mode === "replay") {
      const requestedOrgId = url.searchParams.get("orgId")?.trim() || undefined
      let scopedOrgId: string | undefined
      let includeTenantRuns = false

      if (requestedOrgId) {
        if (!UUID_RE.test(requestedOrgId)) {
          return jsonResponse({ ok: false, error: "orgId must be a valid UUID.", error_code: "INVALID_ORG_ID" }, 400)
        }
        const auth = await deps.resolveAuth(request)
        if (auth.status === "unconfigured") {
          return jsonResponse(
            { ok: false, error: "Workspace store not configured.", error_code: "WORKSPACE_UNCONFIGURED" },
            503,
          )
        }
        if (auth.status !== "authenticated") {
          return jsonResponse({ ok: false, error: "Unauthorized", error_code: "UNAUTHORIZED" }, 401)
        }
        const allowed = await auth.actor.isMemberOfOrg(requestedOrgId)
        if (!allowed) {
          return jsonResponse(
            { ok: false, error: "Forbidden: Not a member of this organization.", error_code: "FORBIDDEN" },
            403,
          )
        }
        scopedOrgId = requestedOrgId
        includeTenantRuns = true
      }

      if (includeTenantRuns && scopedOrgId) {
        const lookup = await store.lookupReplayByDeepLink(url, {
          orgId: scopedOrgId,
          includePublishedLedger: true,
        })
        return jsonResponse(
          {
            ok: lookup.ok,
            backend: store.backendInfo,
            replay: lookup,
          },
          lookup.status === "MISMATCH_CONFLICT" ? 409 : lookup.status === "NOT_FOUND" ? 404 : 200,
        )
      }

      // Unauthenticated public deep-link verify queries ONLY public published ledger entries
      // (never private tenant project runs).
      const publicOnlyStore = createResearchProjectStore({
        env: { OSIRIS_NEON_FORCE_MEMORY: "1" },
        fallbackStore: undefined,
      })
      const queryOnlyLookup = await publicOnlyStore.lookupReplayByDeepLink(url, {
        orgId: "00000000-0000-4000-8000-000000000000",
        includePublishedLedger: true,
      })
      return jsonResponse(
        {
          ok: queryOnlyLookup.ok,
          backend: store.backendInfo,
          replay: queryOnlyLookup,
        },
        queryOnlyLookup.status === "NOT_FOUND" ? 404 : 200,
      )
    }

    // 2. Authenticated tenant project inspection or search
    const auth = await deps.resolveAuth(request)
    if (auth.status === "unconfigured") {
      return jsonResponse(
        { ok: false, error: "Workspace store not configured.", error_code: "WORKSPACE_UNCONFIGURED" },
        503,
      )
    }
    if (auth.status !== "authenticated") {
      return jsonResponse({ ok: false, error: "Unauthorized", error_code: "UNAUTHORIZED" }, 401)
    }

    const orgId = url.searchParams.get("orgId")?.trim() || auth.actor.defaultOrgId || ""
    if (!UUID_RE.test(orgId)) {
      return jsonResponse(
        { ok: false, error: "Valid orgId query parameter is required.", error_code: "INVALID_ORG_ID" },
        400,
      )
    }
    const allowed = await auth.actor.isMemberOfOrg(orgId)
    if (!allowed) {
      return jsonResponse(
        { ok: false, error: "Forbidden: Not a member of this organization.", error_code: "FORBIDDEN" },
        403,
      )
    }

    const projectId = url.searchParams.get("projectId")?.trim()
    if (projectId) {
      if (!UUID_RE.test(projectId)) {
        return jsonResponse(
          { ok: false, error: "projectId must be a valid UUID.", error_code: "INVALID_PROJECT_ID" },
          400,
        )
      }
      const project = await store.getProject(orgId, projectId)
      if (!project) {
        return jsonResponse(
          { ok: false, error: "Research project not found.", error_code: "PROJECT_NOT_FOUND" },
          404,
        )
      }
      const [runs, artifacts, paperDrafts] = await Promise.all([
        store.listProjectRuns(orgId, projectId),
        store.listProjectArtifacts(orgId, projectId),
        store.listPaperDrafts(orgId, projectId),
      ])
      return jsonResponse({
        ok: true,
        backend: store.backendInfo,
        project,
        runs,
        artifacts,
        paperDrafts,
      })
    }

    const rawLimit = Number(url.searchParams.get("limit") ?? 25)
    const projects = await store.searchProjects({
      orgId,
      query: url.searchParams.get("q") ?? undefined,
      campaignCode: url.searchParams.get("campaign") ?? undefined,
      zenodoDoi: url.searchParams.get("doi") ?? undefined,
      limit: Number.isFinite(rawLimit) ? rawLimit : 25,
    })

    return jsonResponse({
      ok: true,
      backend: store.backendInfo,
      orgId,
      projects,
    })
  } catch (err) {
    return errorToResponse(err)
  }
}

function parseSectionsInput(raw: unknown): PaperDraftSectionInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) {
    throw new ResearchProjectError(
      "sections must be a non-empty array of up to 32 manuscript sections.",
      "INVALID_DRAFT_SECTIONS",
      400,
    )
  }
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new ResearchProjectError(`sections[${idx}] must be an object.`, "INVALID_DRAFT_SECTIONS", 400)
    }
    const sectionId = typeof item.sectionId === "string" ? item.sectionId.trim() : ""
    const heading = typeof item.heading === "string" ? item.heading.trim() : ""
    const markdown = typeof item.markdown === "string" ? item.markdown : ""
    if (!sectionId || sectionId.length > 80) {
      throw new ResearchProjectError(`sections[${idx}].sectionId is required (1..80 chars).`, "INVALID_DRAFT_SECTIONS", 400)
    }
    if (!heading || heading.length > 200) {
      throw new ResearchProjectError(`sections[${idx}].heading is required (1..200 chars).`, "INVALID_DRAFT_SECTIONS", 400)
    }
    if (markdown.length > 65_536) {
      throw new ResearchProjectError(`sections[${idx}].markdown exceeds 64 KiB.`, "INVALID_DRAFT_SECTIONS", 400)
    }
    const linkedRunIds = Array.isArray(item.linkedRunIds)
      ? item.linkedRunIds.filter((x): x is string => typeof x === "string")
      : undefined
    const claims = Array.isArray(item.claims)
      ? item.claims.map((c, cIdx) => {
          if (!isPlainObject(c) || typeof c.claimId !== "string" || typeof c.statement !== "string") {
            throw new ResearchProjectError(
              `sections[${idx}].claims[${cIdx}] requires claimId and statement strings.`,
              "INVALID_DRAFT_CLAIMS",
              400,
            )
          }
          return {
            claimId: c.claimId.trim(),
            statement: c.statement.trim(),
            ...(Array.isArray(c.linkedRunIds)
              ? { linkedRunIds: c.linkedRunIds.filter((x): x is string => typeof x === "string") }
              : {}),
          }
        })
      : undefined
    return {
      sectionId,
      heading,
      markdown,
      ...(linkedRunIds ? { linkedRunIds } : {}),
      ...(claims ? { claims } : {}),
    }
  })
}

export async function dispatchResearchProjectsPost(
  request: Request,
  deps: DispatchResearchProjectsDeps,
): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? 0)
  if (Number.isFinite(contentLength) && contentLength > MAX_RESEARCH_PROJECT_BODY_BYTES) {
    return jsonResponse({ ok: false, error: "Payload too large", error_code: "PAYLOAD_TOO_LARGE" }, 413)
  }

  let rawText: string
  try {
    rawText = await request.text()
  } catch {
    return jsonResponse({ ok: false, error: "Unable to read request body", error_code: "BAD_BODY" }, 400)
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_RESEARCH_PROJECT_BODY_BYTES) {
    return jsonResponse({ ok: false, error: "Payload too large", error_code: "PAYLOAD_TOO_LARGE" }, 413)
  }

  let parsedBody: unknown
  try {
    parsedBody = parseJsonStrict(rawText, { maxBytes: MAX_RESEARCH_PROJECT_BODY_BYTES })
  } catch {
    return jsonResponse(
      { ok: false, error: "Invalid or non-I-JSON request body", error_code: "INVALID_JSON" },
      400,
    )
  }

  if (!isPlainObject(parsedBody)) {
    return jsonResponse({ ok: false, error: "Request body must be a JSON object", error_code: "INVALID_JSON" }, 400)
  }

  const auth = await deps.resolveAuth(request)
  if (auth.status === "unconfigured") {
    return jsonResponse(
      { ok: false, error: "Workspace store not configured.", error_code: "WORKSPACE_UNCONFIGURED" },
      503,
    )
  }
  if (auth.status !== "authenticated") {
    return jsonResponse({ ok: false, error: "Unauthorized", error_code: "UNAUTHORIZED" }, 401)
  }

  const store = deps.store ?? createResearchProjectStore()
  const action = typeof parsedBody.action === "string" ? parsedBody.action.trim() : ""
  const orgId =
    (typeof parsedBody.orgId === "string" ? parsedBody.orgId.trim() : "") ||
    auth.actor.defaultOrgId ||
    ""

  if (!UUID_RE.test(orgId)) {
    return jsonResponse({ ok: false, error: "Valid orgId is required.", error_code: "INVALID_ORG_ID" }, 400)
  }

  const isMember = await auth.actor.isMemberOfOrg(orgId)
  if (!isMember) {
    return jsonResponse(
      { ok: false, error: "Forbidden: Not a member of this organization.", error_code: "FORBIDDEN" },
      403,
    )
  }

  try {
    switch (action) {
      case "project.create": {
        const project = await store.createProject({
          projectId: typeof parsedBody.projectId === "string" ? parsedBody.projectId : undefined,
          orgId,
          workspaceId:
            typeof parsedBody.workspaceId === "string"
              ? parsedBody.workspaceId
              : (auth.actor.defaultWorkspaceId ?? null),
          slug: typeof parsedBody.slug === "string" ? parsedBody.slug : undefined,
          title: typeof parsedBody.title === "string" ? parsedBody.title : "",
          summary: typeof parsedBody.summary === "string" ? parsedBody.summary : "",
          campaignCode: typeof parsedBody.campaignCode === "string" ? parsedBody.campaignCode : null,
          zenodoDoi: typeof parsedBody.zenodoDoi === "string" ? parsedBody.zenodoDoi : null,
          githubRepo: typeof parsedBody.githubRepo === "string" ? parsedBody.githubRepo : null,
          githubBranch: typeof parsedBody.githubBranch === "string" ? parsedBody.githubBranch : undefined,
          pinnedGitRevision:
            typeof parsedBody.pinnedGitRevision === "string" ? parsedBody.pinnedGitRevision : null,
          byokModelConfig: parsedBody.byokModelConfig,
          createdBy: auth.actor.userId,
        })
        return jsonResponse({ ok: true, backend: store.backendInfo, project }, 201)
      }

      case "project.bind_github": {
        const project = await store.bindGitHubRevision({
          orgId,
          projectId: typeof parsedBody.projectId === "string" ? parsedBody.projectId : "",
          githubRepo: typeof parsedBody.githubRepo === "string" ? parsedBody.githubRepo : "",
          githubBranch: typeof parsedBody.githubBranch === "string" ? parsedBody.githubBranch : undefined,
          commitSha: typeof parsedBody.commitSha === "string" ? parsedBody.commitSha : "",
        })
        return jsonResponse({ ok: true, backend: store.backendInfo, project })
      }

      case "project.bind_byok": {
        const project = await store.bindByokModelConfig({
          orgId,
          projectId: typeof parsedBody.projectId === "string" ? parsedBody.projectId : "",
          byokModelConfig: parsedBody.byokModelConfig,
        })
        return jsonResponse({ ok: true, backend: store.backendInfo, project })
      }

      case "run.simulate": {
        if (typeof parsedBody.source !== "string" || parsedBody.source.trim().length === 0) {
          return jsonResponse(
            { ok: false, error: "Circuit source is required for run.simulate.", error_code: "MISSING_SOURCE" },
            400,
          )
        }
        const simulated = await store.simulateAndRecordProjectRun({
          runId: typeof parsedBody.runId === "string" ? parsedBody.runId : undefined,
          projectId: typeof parsedBody.projectId === "string" ? parsedBody.projectId : "",
          orgId,
          source: parsedBody.source,
          shots: typeof parsedBody.shots === "number" ? parsedBody.shots : undefined,
          seed: typeof parsedBody.seed === "number" ? parsedBody.seed : undefined,
          backendName: typeof parsedBody.backendName === "string" ? parsedBody.backendName : undefined,
          gitRevision: typeof parsedBody.gitRevision === "string" ? parsedBody.gitRevision : undefined,
          qpySha256: typeof parsedBody.qpySha256 === "string" ? parsedBody.qpySha256 : null,
          campaignCode: typeof parsedBody.campaignCode === "string" ? parsedBody.campaignCode : undefined,
          zenodoDoi: typeof parsedBody.zenodoDoi === "string" ? parsedBody.zenodoDoi : undefined,
          recordedBy: auth.actor.userId,
        })
        return jsonResponse(
          {
            ok: true,
            backend: store.backendInfo,
            run: simulated.run,
            artifacts: simulated.artifacts,
            receiptSha256: simulated.receiptSha256,
            outputCounts: simulated.outputCounts,
          },
          201,
        )
      }

      case "run.record": {
        const rawArtifacts = Array.isArray(parsedBody.artifacts)
          ? parsedBody.artifacts.filter(isPlainObject).map((a) => ({
              artifactId: typeof a.artifactId === "string" ? a.artifactId : undefined,
              artifactKind: String(a.artifactKind ?? "") as ProjectArtifactKind,
              locator: String(a.locator ?? ""),
              sha256: String(a.sha256 ?? ""),
              parentArtifactId: typeof a.parentArtifactId === "string" ? a.parentArtifactId : null,
              metadata: isPlainObject(a.metadata) ? a.metadata : {},
            }))
          : undefined

        const recorded = await store.recordProjectRun({
          runId: typeof parsedBody.runId === "string" ? parsedBody.runId : undefined,
          projectId: typeof parsedBody.projectId === "string" ? parsedBody.projectId : "",
          orgId,
          gitRevision: typeof parsedBody.gitRevision === "string" ? parsedBody.gitRevision : undefined,
          circuitLcid: typeof parsedBody.circuitLcid === "string" ? parsedBody.circuitLcid : "",
          circuitPcid: typeof parsedBody.circuitPcid === "string" ? parsedBody.circuitPcid : "",
          qpySha256: typeof parsedBody.qpySha256 === "string" ? parsedBody.qpySha256 : null,
          sourceSha256: typeof parsedBody.sourceSha256 === "string" ? parsedBody.sourceSha256 : "",
          qasmSha256: typeof parsedBody.qasmSha256 === "string" ? parsedBody.qasmSha256 : "",
          backendName: typeof parsedBody.backendName === "string" ? parsedBody.backendName : "",
          executionClass: String(parsedBody.executionClass ?? "") as InputExecutionClass,
          evidenceClass:
            typeof parsedBody.evidenceClass === "string"
              ? (parsedBody.evidenceClass as CanonicalEvidenceClass)
              : undefined,
          hardware: typeof parsedBody.hardware === "boolean" ? parsedBody.hardware : undefined,
          shots: typeof parsedBody.shots === "number" ? parsedBody.shots : 0,
          seed: typeof parsedBody.seed === "number" ? parsedBody.seed : null,
          receiptId: typeof parsedBody.receiptId === "string" ? parsedBody.receiptId : "",
          receiptJcsSha256:
            typeof parsedBody.receiptJcsSha256 === "string" ? parsedBody.receiptJcsSha256 : "",
          rawArtifactSha256:
            typeof parsedBody.rawArtifactSha256 === "string" ? parsedBody.rawArtifactSha256 : "",
          campaignCode: typeof parsedBody.campaignCode === "string" ? parsedBody.campaignCode : undefined,
          zenodoDoi: typeof parsedBody.zenodoDoi === "string" ? parsedBody.zenodoDoi : undefined,
          metricsSummary: isPlainObject(parsedBody.metricsSummary) ? parsedBody.metricsSummary : {},
          recordedBy: auth.actor.userId,
          artifacts: rawArtifacts,
        })
        return jsonResponse(
          {
            ok: true,
            backend: store.backendInfo,
            run: recorded.run,
            artifacts: recorded.artifacts,
          },
          201,
        )
      }

      case "paper.audit": {
        const projectId = typeof parsedBody.projectId === "string" ? parsedBody.projectId.trim() : ""
        if (!UUID_RE.test(projectId)) {
          return jsonResponse(
            { ok: false, error: "Valid projectId is required.", error_code: "INVALID_PROJECT_ID" },
            400,
          )
        }
        const project = await store.getProject(orgId, projectId)
        if (!project) {
          return jsonResponse(
            { ok: false, error: "Research project not found.", error_code: "PROJECT_NOT_FOUND" },
            404,
          )
        }
        const sections = parseSectionsInput(parsedBody.sections)
        const runs = await store.listProjectRuns(orgId, projectId)
        const manifest = auditPaperDraft({
          projectId,
          title: typeof parsedBody.title === "string" ? parsedBody.title.trim() : project.title,
          gitRevision:
            typeof parsedBody.gitRevision === "string" ? parsedBody.gitRevision : project.pinnedGitRevision,
          sections,
          availableRuns: runs,
        })
        return jsonResponse(
          {
            ok: manifest.firewallClean,
            backend: store.backendInfo,
            manifest,
          },
          manifest.firewallClean ? 200 : 422,
        )
      }

      case "paper.draft": {
        const sections = parseSectionsInput(parsedBody.sections)
        const saved = await store.savePaperDraft({
          draftId: typeof parsedBody.draftId === "string" ? parsedBody.draftId : undefined,
          projectId: typeof parsedBody.projectId === "string" ? parsedBody.projectId : "",
          orgId,
          title: typeof parsedBody.title === "string" ? parsedBody.title : "",
          gitRevision: typeof parsedBody.gitRevision === "string" ? parsedBody.gitRevision : undefined,
          sections,
          createdBy: auth.actor.userId,
          rejectOnFirewallViolation: true,
        })
        return jsonResponse(
          {
            ok: true,
            backend: store.backendInfo,
            draft: saved.draft,
            manifest: saved.manifest,
          },
          201,
        )
      }

      default:
        return jsonResponse(
          {
            ok: false,
            error: `Unsupported research-projects action "${action}". Expected project.create, project.bind_github, project.bind_byok, run.simulate, run.record, paper.audit, or paper.draft.`,
            error_code: "UNSUPPORTED_ACTION",
          },
          400,
        )
    }
  } catch (err) {
    return errorToResponse(err)
  }
}

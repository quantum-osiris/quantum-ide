import { NextResponse, type NextRequest } from "next/server"
import { decidePublicProofEvidence } from "@/lib/quantum/evidence-taxonomy"
import { createClient } from "@supabase/supabase-js"
import { z } from "zod"
import { workspaceConfig } from "@/lib/osiris-hosted-workspace/config"
import { identityBackend, neonRouteFailure, signedIn, type SignedIn } from "@/lib/neon/identity"
import { publicationActor, publicProof, publishProof, verification } from "@/lib/neon/publication"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  computeProofRecordDigest,
  getReferencePublicProof,
  renderVerificationBadgeSvg,
  type PublicProofRecord,
} from "@/lib/osiris/public-proof"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const MAX_BODY_BYTES = 16_384
const NO_STORE = { "Cache-Control": "no-store" }

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function publicProofClient() {
  const ws = workspaceConfig()
  const url = ws?.url ?? process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? process.env.SUPABASE_URL?.trim()
  const key =
    ws?.key ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ??
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}

const PublishProofSchema = z.object({
  orgId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  title: z.string().min(2).max(240),
  compilerVersion: z.string().min(2).max(80).default("dnalang-0.4"),
  zenodoDoi: z.string().max(120).optional(),
})

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ dispositionId: string }> },
) {
  const { dispositionId } = await context.params
  if (!UUID_RE.test(dispositionId)) {
    return jsonNoStore({ ok: false, error: "Invalid dispositionId UUID" }, 400)
  }

  let proof: PublicProofRecord | null = null
  const native = identityBackend() === "neon"
  const client = native ? null : publicProofClient()
  if (native) {
    try {
      proof = await publicProof(dispositionId)
    } catch (error) {
      proof = getReferencePublicProof(dispositionId)
      if (!proof) return neonRouteFailure(error)
    }
  }
  if (client) {
    const { data } = await client
      .from("public_verification_proofs")
      .select(
        "disposition_id, title, compiler_version, evidence_class, hardware, verified_status, input_sha256, output_sha256, verifier_signature, verifier_id, zenodo_doi, published_at",
      )
      .eq("disposition_id", dispositionId)
      .single()

    if (data) proof = data as PublicProofRecord
  }

  if (!proof) {
    proof = getReferencePublicProof(dispositionId)
  }

  if (!proof) {
    if (!native && !client) {
      return jsonNoStore(
        { ok: false, error: "Verification proof ledger is not configured", error_code: "LEDGER_UNCONFIGURED" },
        503,
      )
    }
    return jsonNoStore(
      { ok: false, error: "No published verification proof found for this disposition ID." },
      404,
    )
  }

  const url = new URL(request.url)
  if (url.searchParams.get("format") === "svg") {
    const svg = renderVerificationBadgeSvg(proof)
    return new NextResponse(svg, {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": "image/svg+xml; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    })
  }

  return jsonNoStore({
    ok: true,
    proof,
    proofDigest: computeProofRecordDigest(proof),
    badgeUrl: `/api/verify/${dispositionId}?format=svg`,
    disclaimer:
      "Cryptographic integrity and provenance record only. hardware=false confirms classical simulation rather than quantum processor execution.",
  })
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ dispositionId: string }> },
) {
  const { dispositionId } = await context.params
  if (!UUID_RE.test(dispositionId)) {
    return jsonNoStore({ ok: false, error: "Invalid dispositionId UUID" }, 400)
  }

  let auth: SignedIn
  try {
    auth = await signedIn(request, true)
  } catch (error) {
    return neonRouteFailure(error)
  }
  const { user, supabase } = auth

  const rawText = await request.text()
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return jsonNoStore({ error: "Payload too large" }, 413)
  }

  let body: unknown
  try {
    body = JSON.parse(rawText)
  } catch {
    return jsonNoStore({ error: "Invalid JSON body" }, 400)
  }

  const parsed = PublishProofSchema.safeParse(body)
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid proof publish request", details: parsed.error.flatten() }, 400)
  }

  const { orgId, projectId, title, compilerVersion, zenodoDoi } = parsed.data

  if (!supabase) {
    try {
      const actor = await publicationActor(user.id, orgId, true)
      if (!["owner", "admin", "operator"].includes(actor.memberships[orgId.toLowerCase()])) {
        return jsonNoStore({ error: "Forbidden: owner, admin, or operator role required" }, 403)
      }
      const record = await verification(actor, orgId, dispositionId, false)
      if (!record) return jsonNoStore({ error: "Disposition not found" }, 404)
      const decision = decidePublicProofEvidence({ hardware: record.hardware !== false })
      if (!decision.ok) return jsonNoStore({ error: decision.message, code: decision.code }, decision.status)
      const proof = await publishProof(actor, dispositionId, parsed.data)
      if (!proof) return jsonNoStore({ error: "Proof already published" }, 409)
      return jsonNoStore({
        ok: true, proof, proofDigest: computeProofRecordDigest(proof),
        verifyUrl: `/verify/${dispositionId}`, badgeUrl: `/api/verify/${dispositionId}?format=svg`,
      }, 201)
    } catch (error) {
      return neonRouteFailure(error)
    }
  }

  const { data: membership } = await supabase
    .from("organization_members")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .single()

  if (!membership || !["owner", "admin", "operator"].includes(membership.role)) {
    return jsonNoStore({ error: "Forbidden: owner, admin, or operator role required" }, 403)
  }

  const { data: verifiedRow, error: verErr } = await supabase
    .from("verified_dispositions")
    .select("id, cli_run_id, verified_status, input_sha256, output_sha256, verifier_signature, verifier_id")
    .eq("id", dispositionId)
    .eq("org_id", orgId)
    .single()

  if (verErr || !verifiedRow) {
    return jsonNoStore(
      { error: "Disposition not found in verified_dispositions for this organization" },
      404,
    )
  }

  let hardware = false
  if (verifiedRow.cli_run_id) {
    const { data: runRow } = await supabase
      .from("cli_runs")
      .select("hardware")
      .eq("id", verifiedRow.cli_run_id)
      .eq("org_id", orgId)
      .single()
    hardware = Boolean(runRow?.hardware)
  }

  // A hardware submission is not attestation; refuse rather than publish it as HARDWARE_ATTESTED (QAL-PROV-006).
  const evidenceDecision = decidePublicProofEvidence({ hardware })
  if (!evidenceDecision.ok) {
    return jsonNoStore({ error: evidenceDecision.message, code: evidenceDecision.code }, evidenceDecision.status)
  }

  const { data: published, error: insertError } = await supabase
    .from("public_verification_proofs")
    .insert({
      disposition_id: verifiedRow.id,
      org_id: orgId,
      project_id: projectId ?? null,
      title,
      compiler_version: compilerVersion,
      evidence_class: evidenceDecision.evidenceClass,
      hardware,
      verified_status: verifiedRow.verified_status,
      input_sha256: verifiedRow.input_sha256,
      output_sha256: verifiedRow.output_sha256,
      verifier_signature: verifiedRow.verifier_signature ?? null,
      verifier_id: verifiedRow.verifier_id ?? null,
      zenodo_doi: zenodoDoi ?? null,
      published_by: user.id,
    })
    .select(
      "disposition_id, title, compiler_version, evidence_class, hardware, verified_status, input_sha256, output_sha256, verifier_signature, verifier_id, zenodo_doi, published_at",
    )
    .single()

  if (insertError || !published) {
    return jsonNoStore({ error: "Failed to publish public proof", detail: insertError?.message }, 409)
  }

  await supabase.from("org_audit_logs").insert({
    org_id: orgId,
    actor_id: user.id,
    event_type: "proof.published",
    resource_type: "public_verification_proof",
    resource_id: dispositionId,
    governance_tier: 2,
    summary: `Published opt-in public proof for disposition ${dispositionId}`,
  })

  return jsonNoStore(
    {
      ok: true,
      proof: published,
      proofDigest: computeProofRecordDigest(published as PublicProofRecord),
      verifyUrl: `/verify/${dispositionId}`,
      badgeUrl: `/api/verify/${dispositionId}?format=svg`,
    },
    201,
  )
}

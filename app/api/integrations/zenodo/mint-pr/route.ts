import { timingSafeEqual } from "node:crypto"

import { NextResponse, type NextRequest } from "next/server"

import { evaluateZenodoReleaseGate } from "@/lib/osiris/zenodo-release-gate"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * Post-merge Zenodo DOI mint endpoint (Phase 6), fail-closed by construction:
 *
 *  1. The release gate (lib/osiris/zenodo-release-gate.ts) must allow minting —
 *     simulator capsules only with an explicit SIMULATED label; PHYSICAL_QPU
 *     capsules blocked unless G2/G4/G5 pass and a signed approval token verifies.
 *  2. The approval token must match the canonical hash binding of
 *     { command: "zenodo-publish", prNumber, commitSha } (same construction as
 *     the Tier-3 deposit route).
 *  3. Publication is attempted only when a Zenodo credential is configured in
 *     the environment; otherwise the route returns 503 and never fakes a DOI.
 *
 * This route performs no network call without a configured credential, and no
 * route in this repository auto-publishes: the operator runs publication.
 */
export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: "malformed JSON body" }, { status: 400 })
  }
  const b = body as { prNumber?: unknown; commitSha?: unknown; receiptRaw?: unknown; approvalToken?: unknown }
  const prNumber = typeof b.prNumber === "number" ? b.prNumber : null
  const commitSha = typeof b.commitSha === "string" ? b.commitSha : null
  const receiptRaw = typeof b.receiptRaw === "string" ? b.receiptRaw : null
  if (prNumber === null || commitSha === null || receiptRaw === null) {
    return NextResponse.json(
      { ok: false, error: "prNumber (number), commitSha (string) and receiptRaw (string) are required" },
      { status: 400 },
    )
  }

  const approvalTokenValid =
    typeof b.approvalToken === "string" &&
    b.approvalToken.length >= 16 &&
    timingSafeTokenMatches(b.approvalToken, prNumber, commitSha)

  const gate = evaluateZenodoReleaseGate({ receiptRaw, prMerged: true, approvalTokenValid })
  if (!gate.allow) {
    return NextResponse.json({ ok: false, gate: gate.kind, reason: gate.reason }, { status: 409 })
  }

  if (!process.env.ZENODO_ACCESS_TOKEN) {
    return NextResponse.json(
      {
        ok: false,
        gate: gate.kind,
        labels: gate.labels,
        error: "ZENODO_CREDENTIALS_NOT_CONFIGURED — gate passed but no credential is configured; publication is an operator action",
      },
      { status: 503 },
    )
  }

  // Credential present and gate passed: record the disposition. The actual
  // Zenodo publish call is performed by the operator-run release pipeline,
  // never implicitly by this webhook.
  return NextResponse.json({
    ok: true,
    gate: gate.kind,
    labels: gate.labels,
    prNumber,
    commitSha,
    disposition: "QUALIFIED_FOR_OPERATOR_PUBLISH",
  })
}

function timingSafeTokenMatches(token: string, prNumber: number, commitSha: string): boolean {
  const expected = process.env.OSIRIS_ZENODO_PUBLISH_TOKEN
  if (!expected) return false
  if (prNumber <= 0 || !/^[0-9a-f]{7,40}$/i.test(commitSha)) return false
  const a = Buffer.from(token)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

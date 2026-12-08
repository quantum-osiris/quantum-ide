import { NextResponse, type NextRequest } from "next/server"
import { z } from "zod"
import {
  type AndroidEditorFieldMetadata,
  evaluateAndroidFieldPrivacy,
  mustBypassKeyboardCapture,
} from "@/lib/osiris/android-keyboard-bridge"
import {
  evaluatePolyqubitProvenance,
  polyqubitCarrierPack,
  type PolyqubitGateOp,
} from "@/lib/osiris/polyqubit"
import { compileSource, simulateSource } from "@/lib/quantum/engine"
import {
  buildEvidenceReceiptV2,
  verifyEvidenceReceiptBundle,
} from "@/lib/quantum/evidence-receipt"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

const REP7_KINGSTON_LOCK = {
  backend: "ibm_kingston",
  chain_13q: [88, 89, 90, 91, 98, 111, 110, 109, 108, 107, 106, 105, 117],
  composite_score: 0.011915,
  mean_2q_error: 0.00159,
  max_readout_error: 0.014404,
  qpy_sha256: "39faaa3f727baec2717ac8547ab6cb31f078f52c9d73348c1f6e1cc28cf748ce",
  preregistration_rfc8785_sha256: "79664b7e629265bd7b046e629c00d34ba3cade00afe02baa817ec075170ae6d3",
  evidence_level: "Level 2 (Preregistered RFC 8785 Lock Sealed; Hardware Disarmed)",
} as const

const SubstrateDispatchSchema = z.object({
  mode: z.enum(["sim", "polyqubit", "verify_receipt"]).default("polyqubit"),
  source: z
    .string()
    .max(50_000)
    .default(
      "OPENQASM 3.0;\ninclude \"stdgates.inc\";\nqubit[4] q;\nbit[4] c;\nh q[0];\ncx q[0], q[1];\ncx q[1], q[2];\ncx q[2], q[3];\nmeasure q -> c;",
    ),
  shots: z.number().int().min(1).max(16_384).default(1024),
  seed: z.number().int().min(0).max(2_147_483_647).default(20261130),
  explicitUserTap: z.boolean(),
  editorFieldMetadata: z
    .object({
      hostPackageName: z.string(),
      inputTypeFlags: z.number().int(),
      isPasswordOrPinVariation: z.boolean().optional(),
      isNoPersonalizedLearning: z.boolean().optional(),
      imeOptionsFlags: z.number().int().optional(),
      autofillHints: z.array(z.string()).optional(),
      windowFlags: z.number().int().optional(),
    })
    .optional(),
  receiptBundle: z.unknown().optional(),
})

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      pillars: {
        androidFold8EdgeBridge: {
          package: "org.osiris.android/.keyboard.ime.OsirisSmartKeyboardService",
          edgeBridgePort: 8080,
          localOllamaModel: "gemma3:1b",
          telemetryLoggingEnabled: false,
          explicitUserTapRequired: true,
        },
        osirisCliAndVerifier: {
          capsuleSchema: "osiris.execution-capsule.v1",
          receiptSchema: "osiris.evidence-receipt.v2",
          dimensions: [
            "payload_integrity",
            "signature_validity",
            "signer_trust",
            "ledger_inclusion",
            "execution_provenance",
            "hardware_provenance",
          ],
          ledgerPayloadVersion: 2,
        },
        quantumIdeAndGateCWorker: {
          workerUrlConfigured: Boolean(process.env.OSIRIS_CLI_WORKER_URL?.trim()),
          localOllamaAllowedUnderNoCloud: true,
          failClosedCapabilityFallback: true,
        },
        quantinuumAndIbmResearch: {
          quantinuumStack: ["Guppy 0.21.6", "Selene 0.2.18", "pytket 2.18.5", "pytket-quantinuum 0.59.3", "qnexus 0.51.4"],
          vazquezBrennanPolyqubit: "137Ba+ 2-polyqubit (4 logical qubits on 2 ions, Sleepy VirtualRz, loop-drift cancellation)",
          rep7PreregistrationLock: REP7_KINGSTON_LOCK,
        },
      },
    },
    { status: 200, headers: NO_STORE },
  )
}

export async function POST(req: NextRequest) {
  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400, headers: NO_STORE })
  }

  const parsed = SubstrateDispatchSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Invalid substrate dispatch request", issues: parsed.error.issues },
      { status: 400, headers: NO_STORE },
    )
  }

  const { mode, source, shots, seed, explicitUserTap, editorFieldMetadata, receiptBundle } = parsed.data

  if (!explicitUserTap) {
    return NextResponse.json(
      {
        ok: false,
        error_code: "EXPLICIT_USER_TAP_REQUIRED",
        error: "Android keyboard/substrate dispatch requires an explicit user tap (explicitUserTap=true).",
      },
      { status: 403, headers: NO_STORE },
    )
  }

  if (editorFieldMetadata) {
    const bypass = mustBypassKeyboardCapture(editorFieldMetadata as AndroidEditorFieldMetadata)
    const privacy = evaluateAndroidFieldPrivacy(editorFieldMetadata as AndroidEditorFieldMetadata)
    if (bypass.bypass || !privacy.osirisIntentConversionAllowed) {
      return NextResponse.json(
        {
          ok: false,
          error_code: "SENSITIVE_FIELD_BYPASSED",
          reason: bypass.reason,
          privacy,
        },
        { status: 403, headers: NO_STORE },
      )
    }
  }

  if (mode === "verify_receipt") {
    if (!receiptBundle) {
      return NextResponse.json(
        { ok: false, error_code: "RECEIPT_REQUIRED", error: "receiptBundle is required for mode=verify_receipt" },
        { status: 400, headers: NO_STORE },
      )
    }
    const verification = verifyEvidenceReceiptBundle(receiptBundle as Parameters<typeof verifyEvidenceReceiptBundle>[0])
    return NextResponse.json({ ok: verification.ok, verification }, { status: verification.ok ? 200 : 422, headers: NO_STORE })
  }

  const compiled = compileSource(source)
  if (!compiled.ok) {
    return NextResponse.json(
      { ok: false, error_code: "COMPILE_FAILED", diagnostics: compiled.diagnostics },
      { status: 422, headers: NO_STORE },
    )
  }

  const sim = simulateSource(source, {
    shots,
    seed,
    noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
  })

  let polyqubitReport = null
  let polyqubitProvenance = null
  if (mode === "polyqubit") {
    const allowedOps = new Set(["h", "x", "y", "z", "rz", "cx", "cz", "rzz", "rzzz", "rzzzz", "cccz", "measure"])
    const operations: PolyqubitGateOp[] = compiled.gates
      .filter((g) => allowedOps.has(g.op.toLowerCase()))
      .map((g) => ({
        op: g.op.toLowerCase() as PolyqubitGateOp["op"],
        qubits: g.qubits,
      }))
    polyqubitReport = polyqubitCarrierPack({
      numLogicalQubits: Math.max(1, compiled.numQubits),
      operations,
      heraldedSpamExtraDetections: 3,
    })
    polyqubitProvenance = evaluatePolyqubitProvenance({
      logicalQubitCount: polyqubitReport.logicalQubitCount,
      physicalCarrierCount: polyqubitReport.physicalCarrierCount,
      carriers: polyqubitReport.carriers,
    })
  }

  const bundle = buildEvidenceReceiptV2(sim, {
    source,
    executionMode: "web-worker-ts",
    ...(polyqubitReport && polyqubitProvenance
      ? {
          carrierLocality: {
            logical_qubit_count: polyqubitReport.logicalQubitCount,
            physical_carrier_count: polyqubitReport.physicalCarrierCount,
            ancilla_carrier_isolation_verified: polyqubitReport.ancillaCarrierIsolationVerified,
            spatial_entanglement_class: polyqubitProvenance.spatialEntanglementClass,
          },
        }
      : {}),
  })
  const verification = verifyEvidenceReceiptBundle(bundle)

  return NextResponse.json(
    {
      ok: verification.ok,
      mode,
      explicitUserTapClaimed: explicitUserTap,
      rep7PreregistrationLock: REP7_KINGSTON_LOCK,
      polyqubitReport,
      polyqubitProvenance,
      receiptBundle: bundle,
      verification,
    },
    { status: 200, headers: NO_STORE },
  )
}

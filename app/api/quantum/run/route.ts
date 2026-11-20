import { type NextRequest, NextResponse } from "next/server"
import {
  compileSource,
  MAX_QUBITS,
  MAX_SHOTS_EXACT,
  MAX_SHOTS_TRAJECTORY,
  QUANTUM_TEMPLATES,
  type QecCodeId,
  runQecSyndromeCheck,
  simulateSource,
} from "@/lib/quantum/engine"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }
const MAX_RUN_BODY_BYTES = 128 * 1024

export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      engine: "dna-lang-ts-statevector/1.0",
      evidence_class: "SIMULATED",
      hardware: false,
      limits: {
        max_qubits: MAX_QUBITS,
        max_shots_exact: MAX_SHOTS_EXACT,
        max_shots_trajectory: MAX_SHOTS_TRAJECTORY,
      },
      templates: QUANTUM_TEMPLATES.map((t) => ({
        id: t.id,
        title: t.title,
        language: t.language,
        qubits: t.qubits,
        category: t.category,
        summary: t.summary,
      })),
    },
    { headers: NO_STORE },
  )
}

export async function POST(request: NextRequest) {
  const declaredLength = Number(request.headers.get("content-length") ?? 0)
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RUN_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: "Request body exceeds maximum permitted size." }, { status: 413, headers: NO_STORE })
  }
  let body: Record<string, unknown>
  try {
    const text = await request.text()
    if (Buffer.byteLength(text, "utf8") > MAX_RUN_BODY_BYTES) {
      return NextResponse.json({ ok: false, error: "Request body exceeds maximum permitted size." }, { status: 413, headers: NO_STORE })
    }
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ ok: false, error: "Request body must be a JSON object." }, { status: 400, headers: NO_STORE })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ ok: false, error: "Malformed JSON body." }, { status: 400, headers: NO_STORE })
  }

  const mode = typeof body.mode === "string" ? body.mode : "simulate"

  if (mode === "qec") {
    const allowedCodes: QecCodeId[] = ["steane_7_1_3", "rep_d3", "rep_d5", "tesseract_16_6_4"]
    const codeId = (typeof body.codeId === "string" && allowedCodes.includes(body.codeId as QecCodeId))
      ? (body.codeId as QecCodeId)
      : "steane_7_1_3"
    const xErrors = Array.isArray(body.xErrors) ? body.xErrors.map((v) => (v ? 1 : 0)) : []
    const zErrors = Array.isArray(body.zErrors) ? body.zErrors.map((v) => (v ? 1 : 0)) : []
    const result = runQecSyndromeCheck(codeId, xErrors, zErrors)
    return NextResponse.json({ ok: true, mode: "qec", evidence_class: "SIMULATED", hardware: false, result }, { headers: NO_STORE })
  }

  const source = typeof body.source === "string" ? body.source : ""
  if (!source.trim()) {
    return NextResponse.json({ ok: false, error: "Circuit source is required." }, { status: 400, headers: NO_STORE })
  }

  if (mode === "compile") {
    const compile = compileSource(source)
    return NextResponse.json(
      { ok: compile.ok, mode: "compile", compile },
      { status: compile.ok ? 200 : 422, headers: NO_STORE },
    )
  }

  const shots = typeof body.shots === "number" && Number.isFinite(body.shots) ? body.shots : 1024
  const seed = typeof body.seed === "number" && Number.isFinite(body.seed) ? body.seed : 20261117
  const rawNoise = body.noise && typeof body.noise === "object" && !Array.isArray(body.noise)
    ? (body.noise as Record<string, unknown>)
    : {}

  const sim = simulateSource(source, {
    shots,
    seed,
    noise: {
      depolarizing1Q: typeof rawNoise.depolarizing1Q === "number" ? rawNoise.depolarizing1Q : 0,
      depolarizing2Q: typeof rawNoise.depolarizing2Q === "number" ? rawNoise.depolarizing2Q : 0,
      readoutError: typeof rawNoise.readoutError === "number" ? rawNoise.readoutError : 0,
    },
  })

  return NextResponse.json(sim, { status: sim.ok ? 200 : 422, headers: NO_STORE })
}

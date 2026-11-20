import { NextResponse } from "next/server"
import { backendRequiredRefusal } from "@/lib/osiris/contracts"
import { readHostPerformance } from "@/lib/osiris/host-metrics"

export const runtime = "nodejs"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET() {
  return NextResponse.json(readHostPerformance(), { headers: NO_STORE })
}

export async function POST() {
  return NextResponse.json(backendRequiredRefusal("POST /api/performance"), {
    status: 503,
    headers: NO_STORE,
  })
}

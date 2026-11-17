import { NextResponse } from "next/server"
import { backendRequiredRefusal } from "@/lib/osiris/contracts"

export const runtime = "nodejs"

const NO_STORE = { "Cache-Control": "no-store" }

export async function POST() {
  return NextResponse.json(backendRequiredRefusal("POST /api/11dcrsm/security"), {
    status: 503,
    headers: NO_STORE,
  })
}

export async function GET() {
  return NextResponse.json(backendRequiredRefusal("GET /api/11dcrsm/security"), {
    status: 503,
    headers: NO_STORE,
  })
}

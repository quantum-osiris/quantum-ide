import { NextResponse } from "next/server"
import { backendRequiredRefusal } from "@/lib/osiris/contracts"

export const runtime = "nodejs"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET() {
  return NextResponse.json(backendRequiredRefusal("GET /api/scimitar-ion/manifold/tension"), {
    status: 503,
    headers: NO_STORE,
  })
}

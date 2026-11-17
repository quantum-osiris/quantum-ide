import { NextResponse } from "next/server"
import { backendRequiredRefusal } from "@/lib/osiris/contracts"

export const runtime = "nodejs"

const NO_STORE = { "Cache-Control": "no-store" }

export async function POST() {
  return NextResponse.json(backendRequiredRefusal("POST /api/lambda-phi/consciousness"), {
    status: 503,
    headers: NO_STORE,
  })
}

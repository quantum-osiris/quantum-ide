import { gateway } from "@/lib/bluequbit/server"
import { quoteRequest } from "@/lib/horus-qpu/estimate"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 45

export function POST(request: Request) {
  return quoteRequest(request, gateway(request).actor)
}

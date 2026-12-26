import { gateway } from "@/lib/bluequbit/server"
import { webRequest } from "@/lib/bluequbit/gateway"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return webRequest(request, gateway(request))
}

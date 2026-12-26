import { gateway } from "@/lib/bluequbit/server"
import { workerRequest } from "@/lib/bluequbit/gateway"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return workerRequest(request, gateway(request, true))
}

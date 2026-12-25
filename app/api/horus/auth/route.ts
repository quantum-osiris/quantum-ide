import { horusAuth, horusError } from "@/lib/neon/horus-identity"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export function POST(request: Request) {
  return horusAuth(request).catch(horusError)
}

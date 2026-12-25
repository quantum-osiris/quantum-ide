import { inferStudioDraft } from "@/lib/horus/capture-infer"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function POST(request: Request) {
  return inferStudioDraft(request, process.env)
}

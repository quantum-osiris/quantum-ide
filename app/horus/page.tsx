import type { Metadata } from "next"
import { HorusReviewWorkspace } from "@/components/horus/review-workspace"

export const metadata: Metadata = {
  title: "HORUS Engineering Review",
  description: "Read-only evidence review of paired engineering evaluations and OSIRIS task graphs.",
}

export default function HorusPage() {
  return <HorusReviewWorkspace />
}

import type { Metadata } from "next"
import { HorusReviewWorkspace } from "@/components/horus/review-workspace"

export const metadata: Metadata = {
  title: "HORUS Engineering",
  description: "Quantum Agent Lab: follow live HORUS engineering sessions from your machine, and review paired engineering evaluations and planner task graphs read-only.",
}

export default function HorusPage() {
  return <HorusReviewWorkspace />
}

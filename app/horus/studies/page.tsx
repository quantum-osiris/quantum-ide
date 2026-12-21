import type { Metadata } from "next"
import { HorusStudies } from "@/components/workbench/horus-studies"
import { HorusEstimate } from "@/components/workbench/horus-estimate"

export const metadata: Metadata = {
  title: "HORUS circuit studies and BlueQubit estimates",
  description: "Compare 22 published Ising and toric-code circuits. Inspect the original DNA-Lang, OpenQASM, counts and BlueQubit cost estimates.",
  alternates: { canonical: "/horus/studies" },
}

export default function StudiesPage() {
  return (
    <div className="min-h-screen bg-[#080d16] text-slate-100">
      <HorusStudies />
      <HorusEstimate />
    </div>
  )
}

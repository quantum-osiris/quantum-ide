import type { Metadata } from "next"
import { IdeWorkbench } from "@/components/workbench/osiris-ide-workbench"

export const metadata: Metadata = {
  title: "Workbench",
  description: "Local-first DNA-Lang and OpenQASM 3.0 workbench with explicit simulation and hardware staging states.",
}

export default function WorkbenchPage() {
  return <IdeWorkbench />
}

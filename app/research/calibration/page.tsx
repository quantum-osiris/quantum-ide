import type { Metadata } from "next"
import { Calibration } from "./experiment"

const title = "Wire Check · HORUS Experiment 02"
const description = "Trace four qubits to their readout positions and compare two matched-depth echoes in the Dark Port experiment."

export const metadata: Metadata = {
  title, description, alternates: {canonical: "/research/calibration"},
  openGraph: {title, description, url: "https://www.quantumagentlab.com/research/calibration", type: "website"},
  twitter: {title, description, card: "summary"},
}

export default function CalibrationPage() { return <Calibration /> }

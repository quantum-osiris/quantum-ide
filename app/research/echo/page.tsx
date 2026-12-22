import type { Metadata } from "next"
import { EchoDrift } from "./experiment"

const title = "Echo Drift · HORUS Experiment 03"
const description = "Compare each qubit’s readout before and after a randomized pair of matched-depth Dark Port echoes."

export const metadata: Metadata = {
  title, description, alternates: {canonical: "/research/echo"},
  openGraph: {title, description, url: "https://www.quantumagentlab.com/research/echo", type: "website"},
  twitter: {title, description, card: "summary"},
}

export default function EchoDriftPage() { return <EchoDrift /> }

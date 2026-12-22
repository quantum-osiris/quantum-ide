import type { Metadata } from "next"
import { BitOrder } from "./experiment"

const title = "Bit Order · HORUS Experiment 04"
const description = "Test forward and reversed readout predictions for eight probes and compare two matched-depth Dark Port echo blocks."

export const metadata: Metadata = {
  title, description, alternates: {canonical: "/research/reversal"},
  openGraph: {title, description, url: "https://www.quantumagentlab.com/research/reversal", type: "website"},
  twitter: {title, description, card: "summary"},
}

export default function BitOrderPage() { return <BitOrder /> }

import type { Metadata } from "next"
import { DarkPort } from "./experiment"

const title = "Dark Port · A four-path quantum experiment"
const description = "Run 22 dna::}{::lang circuits. Tune a two-particle interaction, test coherence and play the Mermin–Peres magic square."
export const metadata: Metadata = {
  title, description, alternates:{canonical:"/research/dark-port"},
  openGraph:{title,description,url:"https://www.quantumagentlab.com/research/dark-port",type:"website"},
  twitter:{title,description,card:"summary"},
}

export default function DarkPortPage() { return <DarkPort /> }

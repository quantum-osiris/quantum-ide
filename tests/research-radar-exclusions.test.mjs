// Legacy legal-matter Zenodo records must never reach Research Radar or the Copilot,
// even when a live Zenodo or GitHub search returns them. Fixtures use synthetic titles.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"

import {
  EXCLUDED_ZENODO_RECORDS,
  fetchGitHubRepos,
  fetchZenodoRecords,
  fuseRankedResearchItems,
  isExcludedCitationRef,
  isExcludedResearchItem,
  provenanceBadgeLabel,
  searchLocalLedgerPriorArt,
  searchZenodoTwoPass,
} from "../lib/osiris/research-radar.ts"

const ROOT = path.resolve(import.meta.dirname, "..")

function zenodoHit(id, title, description = "Research record") {
  return {
    id,
    doi: `10.5281/zenodo.${id}`,
    links: { self_html: `https://zenodo.org/records/${id}` },
    metadata: { title, description, creators: [{ name: "Example, A." }] },
  }
}

function zenodoResponse(hits) {
  return new Response(JSON.stringify({ hits: { hits } }), { status: 200 })
}

const MIXED_HITS = [
  zenodoHit(24025547, "Formal Status Update on an architecture alignment (Case #1234567)"),
  zenodoHit(19482796, "Analysis record listed only by its id"),
  zenodoHit(999101, "Notice of IP Encumbrance and Litigation Hold, version 2"),
  zenodoHit(999102, "dnalang-core 0.4.0: a genome-style language for quantum circuit families"),
  zenodoHit(999103, "Formal Erratum and Forensic Audit: statistical validation of a geometry claim"),
]

test("the two named records are on the exclusion list by Zenodo id", () => {
  const ids = EXCLUDED_ZENODO_RECORDS.map((r) => r.zenodoRecordId)
  assert.ok(ids.includes("24025547"))
  assert.ok(ids.includes("19482796"))
})

test("isExcludedResearchItem matches by id, DOI, URL and narrow title phrases only", () => {
  assert.equal(isExcludedResearchItem({ id: "zenodo:24025547", title: "x" }), true)
  assert.equal(isExcludedResearchItem({ doi: "10.5281/zenodo.19482796", title: "x" }), true)
  assert.equal(isExcludedResearchItem({ url: "https://zenodo.org/records/24025547", title: "x" }), true)
  assert.equal(isExcludedResearchItem({ url: "https://doi.org/10.5281/zenodo.19482796", title: "x" }), true)
  assert.equal(isExcludedResearchItem({ title: "Supplemental record (Case #564883000)" }), true)
  assert.equal(isExcludedResearchItem({ title: "Something", summary: "This notice reinstates a litigation hold." }), true)
  // Legitimate erratum / audit records stay visible.
  assert.equal(isExcludedResearchItem({ title: "Formal Erratum & Forensic Audit of a W2 analysis" }), false)
  assert.equal(isExcludedResearchItem({ id: "zenodo:19482797", title: "Unrelated" }), false)
  assert.equal(isExcludedResearchItem({ id: "github:24025547", title: "quantum-osiris/osiris-cli" }), false)
})

test("fetchZenodoRecords drops excluded records from a live response and still fills the slots", async () => {
  let requestedSize = null
  const mockFetch = async (rawUrl) => {
    requestedSize = Number(new URL(String(rawUrl)).searchParams.get("size"))
    return zenodoResponse(MIXED_HITS)
  }
  const items = await fetchZenodoRecords("osiris dnalang", 2, undefined, mockFetch)
  assert.ok(requestedSize > 2, "asks Zenodo for headroom beyond the requested size")
  assert.deepEqual(
    items.map((i) => i.id),
    ["zenodo:999102", "zenodo:999103"],
  )
})

test("searchZenodoTwoPass (used by Research Radar and Copilot) never returns excluded records", async () => {
  const mockFetch = async () => zenodoResponse(MIXED_HITS)
  const res = await searchZenodoTwoPass({ query: "OSIRIS DNA-Lang", limit: 6, fetchImpl: mockFetch })
  assert.ok(res.items.length > 0)
  for (const item of res.items) {
    assert.equal(isExcludedResearchItem(item), false, `leaked: ${item.id} ${item.title}`)
  }
  assert.ok(!res.items.some((i) => /24025547|19482796/.test(`${i.id} ${i.doi} ${i.url}`)))
})

test("GitHub results, the local ledger and RRF fusion are filtered too", async () => {
  const ghFetch = async () =>
    new Response(
      JSON.stringify({
        items: [
          {
            id: 1,
            full_name: "someone/notice-archive",
            description: "Mirror of the litigation hold notice for Case #1234567",
            html_url: "https://github.com/someone/notice-archive",
            stargazers_count: 0,
            language: null,
            updated_at: "2026-12-01T00:00:00Z",
          },
          {
            id: 2,
            full_name: "quantum-osiris/dnalang-core",
            description: "Genome-style language for quantum circuit families",
            html_url: "https://github.com/quantum-osiris/dnalang-core",
            stargazers_count: 3,
            language: "Python",
            updated_at: "2026-12-01T00:00:00Z",
          },
        ],
      }),
      { status: 200 },
    )
  const gh = await fetchGitHubRepos("dnalang", 5, undefined, ghFetch)
  assert.deepEqual(gh.map((i) => i.title), ["quantum-osiris/dnalang-core"])

  for (const item of searchLocalLedgerPriorArt("case notice forensic", 20)) {
    assert.equal(isExcludedResearchItem(item), false)
  }

  const fused = fuseRankedResearchItems({
    canonicalItems: [
      { id: "zenodo:24025547", source: "zenodo", title: "t", summary: "s", url: "https://zenodo.org/records/24025547" },
      { id: "zenodo:1", source: "zenodo", title: "Steane code", summary: "s", url: "https://zenodo.org/records/1" },
    ],
    ecosystemItems: [],
  })
  assert.deepEqual(fused.map((i) => i.id), ["zenodo:1"])
})

test("isExcludedCitationRef flags excluded DOIs and record URLs", () => {
  assert.equal(isExcludedCitationRef("https://doi.org/10.5281/zenodo.24025547"), true)
  assert.equal(isExcludedCitationRef("https://zenodo.org/records/19482796"), true)
  assert.equal(isExcludedCitationRef("https://zenodo.org/records/25181946"), false)
})

test("provenance labels say where an item came from, not that its contents are verified", () => {
  assert.equal(provenanceBadgeLabel("VERIFIED_ZENODO_API"), "FETCHED FROM ZENODO")
  assert.equal(provenanceBadgeLabel("VERIFIED_GITHUB_API"), "FETCHED FROM GITHUB")
  const panel = readFileSync(path.join(ROOT, "components/workbench/osiris-copilot-panel.tsx"), "utf8")
  const radar = readFileSync(path.join(ROOT, "components/workbench/osiris-research-radar.tsx"), "utf8")
  assert.doesNotMatch(panel, /"VERIFIED ZENODO API"|"VERIFIED GITHUB API"/)
  assert.doesNotMatch(radar, /VERIFIED ZENODO\/GITHUB API|badged VERIFIED ZENODO API/)
})

test("Copilot cards show each record's own description, and the prompt forbids paraphrasing beyond it", () => {
  const panel = readFileSync(path.join(ROOT, "components/workbench/osiris-copilot-panel.tsx"), "utf8")
  assert.match(panel, /data-testid="copilot-prior-art-description"/)
  assert.match(panel, /filterExcludedResearchItems\(output\.items\)/)
  const route = readFileSync(path.join(ROOT, "app/api/osiris/copilot/route.ts"), "utf8")
  assert.match(route, /describe it only from that item's own summary field/)
  assert.match(route, /never say a court, institution, or reviewer has decided or verified anything/)
})

test("searches don't pad results with unrelated ecosystem records when nothing matches", async () => {
  const zenQueries = []
  const zen = await searchZenodoTwoPass({
    query: "photosynthesis light harvesting",
    limit: 5,
    fetchImpl: async (rawUrl) => {
      const q = new URL(String(rawUrl)).searchParams.get("q") ?? ""
      zenQueries.push(q)
      // Only a topic-free ecosystem query would return this record.
      if (q === 'OSIRIS OR "DNA-Lang" OR dnalang') {
        return zenodoResponse([zenodoHit(999200, "Unrelated OSIRIS record")])
      }
      return zenodoResponse([])
    },
  })
  assert.equal(zen.items.length, 0)
  assert.ok(!zenQueries.includes('OSIRIS OR "DNA-Lang" OR dnalang'), "no topic-free Zenodo fallback")

  const ghQueries = []
  const { searchGithubTwoPass } = await import("../lib/osiris/research-radar.ts")
  const gh = await searchGithubTwoPass({
    query: "photosynthesis light harvesting",
    limit: 5,
    handles: ["quantum-osiris"],
    fetchImpl: async (rawUrl) => {
      const q = new URL(String(rawUrl)).searchParams.get("q") ?? ""
      ghQueries.push(q)
      return new Response(JSON.stringify({ items: [] }), { status: 200 })
    },
  })
  assert.equal(gh.items.length, 0)
  assert.ok(!ghQueries.includes("user:quantum-osiris"), "no topic-free GitHub fallback")
})

test("the pinned ledger only answers with records that share a topic word with the question", () => {
  assert.equal(searchLocalLedgerPriorArt("photosynthesis protein folding", 4).length, 0)
  assert.ok(searchLocalLedgerPriorArt("dynamical decoupling echo", 4).length > 0)
  // The explicit Browse action can still list pinned records.
  assert.ok(searchLocalLedgerPriorArt("photosynthesis", 4, { requireMatch: false }).length > 0)
})

test("the signed-out Copilot says its answer is offline, not a live Zenodo search", async () => {
  const { runDeterministicCopilotTurn } = await import("../lib/osiris/copilot-tools.ts")
  const miss = runDeterministicCopilotTurn({
    prompt: "Find related Zenodo papers on photosynthesis",
    activeFile: "scratch.qasm",
    activeSource: "OPENQASM 3.0;\nqubit[1] q;\nh q[0];\n",
  })
  assert.match(miss.replyText, /No pinned OSIRIS records match/)
  assert.match(miss.replyText, /not a live search/)
  assert.doesNotMatch(miss.replyText, /10\.5281\/zenodo\./)
})

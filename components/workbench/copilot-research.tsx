"use client"

import { BookOpen, ExternalLink, GitBranch, RotateCcw, Sparkles } from "lucide-react"
import { useCircuitResearch } from "@/hooks/use-circuit-research"
import { describeSourceStatus } from "@/lib/osiris/research-radar"
import { generateResearchSuggestions } from "@/lib/osiris/research-prompts"
import { priorArtTopic, type WorkbenchContextSnapshot } from "@/lib/osiris/workbench-context"

/** Live Zenodo and GitHub matches for the open circuit, each ready to use in a prompt. */
export function CopilotResearch({ context, disabled, onUse }: {
  context: WorkbenchContextSnapshot
  disabled: boolean
  onUse: (prompt: string) => void
}) {
  const topic = context.astSummary.parseSuccess ? priorArtTopic(context) : null
  const { phase, data, retry } = useCircuitResearch(topic)
  if (!topic) return null
  const suggestions = data ? generateResearchSuggestions(context, data) : []
  const notes = data ? [
    describeSourceStatus("Zenodo", data.status.zenodo),
    describeSourceStatus("GitHub", data.status.github),
  ].filter((note): note is string => Boolean(note)) : []
  const incomplete = phase === "failed" || (data && [data.status.zenodo, data.status.github].some(({ state, partial }) =>
    partial || state === "rate_limited" || state === "unavailable"))

  return (
    <section aria-labelledby="copilot-research-title" data-testid="copilot-research" data-phase={phase} className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="copilot-research-title" className="text-sm font-semibold">Related work: {topic}</h2>
        {incomplete && (
          <button type="button" onClick={retry} className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-primary hover:bg-muted">
            <RotateCcw className="size-3" aria-hidden /> Search again
          </button>
        )}
      </div>
      <div role="status" className="space-y-1 text-xs leading-relaxed text-muted-foreground empty:hidden">
        {phase === "loading" && <p>Searching Zenodo and GitHub…</p>}
        {phase === "failed" && <p>The search did not finish, so there are no sources to show.</p>}
        {notes.map((note) => <p key={note}>{note}</p>)}
      </div>
      {suggestions.length > 0 && <>
        <ul className="space-y-2">
          {suggestions.map(({ item, question, prompt }) => {
            const Icon = item.source === "zenodo" ? BookOpen : GitBranch
            return (
              <li key={item.id} data-testid="copilot-research-item" className="rounded-lg border border-input bg-card p-2.5">
                <div className="flex items-start gap-2">
                  <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <a href={item.url} target="_blank" rel="noreferrer" className="break-words text-[13px] font-semibold text-foreground hover:underline">
                      {item.title}<ExternalLink className="ml-1 inline size-3 text-muted-foreground" aria-label="(opens in a new tab)" />
                    </a>
                    <p className="mt-0.5 text-muted-foreground">
                      {item.source === "zenodo" ? "Zenodo" : "GitHub"}
                      {item.doi ? ` · ${item.doi}` : ""}
                      {item.publishedAt ? ` · ${item.source === "github" ? "updated " : ""}${item.publishedAt.slice(0, 10)}` : ""}
                    </p>
                    <p className="mt-1 line-clamp-3 break-words leading-relaxed text-muted-foreground">{item.summary}</p>
                  </div>
                </div>
                <button type="button" disabled={disabled} title={question} data-testid="copilot-research-use" onClick={() => onUse(prompt)}
                  aria-label={`Compare with this circuit: ${item.title}`}
                  className="mt-2 inline-flex min-h-8 items-center gap-1 rounded-md border border-input px-2 font-medium text-primary hover:border-primary hover:bg-primary/5 disabled:cursor-wait disabled:opacity-60">
                  <Sparkles className="size-3" aria-hidden /> Compare with this circuit
                </button>
              </li>
            )
          })}
        </ul>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Titles and descriptions come from the sources and are not verified here. Only the topic was sent.
        </p>
      </>}
    </section>
  )
}

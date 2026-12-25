import { z } from "zod"

// Labels are derived from trusted execution paths, never inferred from prose.
// A model, imported project or client trace has no authority to mint a QPU label.
const measured = z.object({
  counts: z.record(z.string().regex(/^[01]+$/), z.number().int().nonnegative()),
  hardware: z.literal(false).optional(), ok: z.literal(true).optional(),
}).refine(result => Object.values(result.counts).some(n => n > 0))
export function evidenceForTurn(tools: readonly { tool: string; output: unknown }[]) {
  if (tools.some(t => t.tool === "simulate_circuit" && (measured.safeParse(t.output).success ||
    z.object({ receiptSha256: z.string().regex(/^[a-f0-9]{64}$/), hardware: z.literal(false).optional() }).safeParse(t.output).success))) return "[SIM]"
  if (tools.some(t => t.tool === "search_local_ledger")) return "[FIXTURE]"
  return "[ASSERTED]"
}

export function describeDocument(file: string, source: string, request: string) {
  const lines = source.split(/\r?\n/)
  const query = request.trim().toLowerCase()
  if (query === "suggest a control") {
    return "Compare two runs with the same circuit, shots, seed and readout. Change only the parameter under study. Record both source hashes and the expected outcome before comparing counts."
  }
  const overview = /^(?:explain this file|help|how can you help\??|recap)$/.test(query)
  const matches = lines.flatMap((line, i) => (overview
    ? /^\s*#{1,4}\s|^\s*(?:method|question|result|control|abstract|conclusion)/i.test(line)
    : line.toLowerCase().includes(query)) ? ["L" + (i + 1)] : [])
  const summary = file + " · " + lines.length + " lines · " + new TextEncoder().encode(source).length + " bytes."
  const locations = matches.length ? " " + matches.length + (overview ? " section markers" : " matching lines") +
    " (" + matches.slice(0, 8).join(", ") + (matches.length > 8 ? ", …" : "") + ")."
    : overview ? "" : " No exact matches. Try a shorter phrase."
  return summary + locations + " Search by phrase, use /notes or select text in the editor and choose /convert."
}

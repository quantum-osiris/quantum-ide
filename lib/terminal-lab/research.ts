export const RECORD_TYPES = ["all", "preprint", "dataset"] as const
export type RecordType = typeof RECORD_TYPES[number]
export type PaperSource = {
  id: string
  doi: string
  title: string
  authors: string[]
  date: string
  kind: string
  summary: string
  files: { key: string, size: number, sha256: string | null }[]
}
export const DOI = /^10\.\d{4,9}\/[-._;()/:a-z0-9]+$/i
export const DIGEST = /^[a-f0-9]{64}$/i
export const MAX_DOWNLOAD = 3 * 1024 * 1024
export const MAX_LEDGER = 160 * 1024

// No secrets or session state belong in requests to the public catalogue.
export const privateText = /-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:gh[pousr]_|github_pat_|AKIA|sk-|xox[baprs]-)[\w-]{12,}|\bbearer\s+\S+|\b(?:password|api[_-]?key|access[_-]?token|private[_-]?key|client[_-]?secret|secret)\s*[:=]\s*\S+|(?:https?|postgres(?:ql)?):\/\/[^/\s]+:[^/\s]+@/i

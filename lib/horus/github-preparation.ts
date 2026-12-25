import { jcsSha256Hex } from "../osiris/jcs.ts"

export const GITHUB_REPOSITORIES = [
  "quantum-osiris/osiris-cli",
  "quantum-osiris/dnalang-core",
  "quantum-osiris/quantum-osiris-portfolio",
] as const
export type PublicRepository = typeof GITHUB_REPOSITORIES[number]

const patterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\b(?:IBM_QUANTUM_TOKEN|QUANTINUUM(?:_NEXUS)?_TOKEN|IONQ_API_KEY|BLUEQUBIT_API_KEY|GITHUB_TOKEN|GH_TOKEN|ZENODO_TOKEN|(?:[a-z0-9]+_)*API_KEY|ACCESS_TOKEN|CLIENT_SECRET|PASSWORD|TOKEN)["']?\s*[:=]\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,]+)/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ya29\.[A-Za-z0-9_.-]{20,}|AIza[0-9A-Za-z_-]{25,}|sk-[A-Za-z0-9_-]{20,})\b/g,
]

/** Best effort. Keep raw values out of the preview, downloaded metadata and digest input. */
export function redactCredentialText(value: string) {
  let redactions = 0
  for (const pattern of patterns) {
    value = value.replace(pattern, () => {
      redactions++
      return "[REDACTED_CREDENTIAL]"
    })
  }
  return { value, redactions }
}

export function safeCircuitName(filename: string) {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}\.(dna|qasm)$/i.test(filename)
    && !filename.includes("..") && !redactCredentialText(filename).redactions
    ? filename : /\.qasm$/i.test(filename) ? "active-circuit.qasm" : "active-circuit.dna"
}

export type GitHubDraft = {
  base: string
  head: string
  message: string
  title: string
  body: string
}

function usableBranch(name: string) {
  // A conservative subset of git-check-ref-format. These values are never executable.
  return name.length <= 120 && name.toUpperCase() !== "HEAD" && !name.includes("..")
    && !redactCredentialText(name).redactions
    && name.split("/").every(part => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(part)
      && !part.endsWith(".") && !part.endsWith(".lock"))
}

export function suggestedDraft(filename: string, sourceSha256: string, branch?: string | null): GitHubDraft {
  const safeName = safeCircuitName(filename)
  return {
    base: branch && usableBranch(branch) ? branch : "main",
    head: "circuit/" + sourceSha256.slice(0, 12),
    message: "Update " + safeName,
    title: "Review " + safeName,
    body: "Review the circuit and generated OpenQASM. Check readout order and compare the expected distribution with a local simulation.",
  }
}

export function prepareChange(repository: PublicRepository, input: GitHubDraft) {
  if (!GITHUB_REPOSITORIES.includes(repository)) throw Error("Choose a listed public repository.")
  const base = input.base.trim()
  const head = input.head.trim()
  if (!usableBranch(base) || !usableBranch(head)) {
    throw Error("Use simple branch names without spaces, credentials, empty segments or consecutive dots.")
  }
  if (head === base) throw Error("Choose a change branch different from the base branch.")
  const fields = [input.message.trim(), input.title.trim(), input.body.trim()]
  if (fields.some(text => !text || !text.isWellFormed() || text.includes("\0"))
    || fields.slice(0, 2).some(text => text.length > 120 || /[\r\n]/.test(text)) || fields[2].length > 4000) {
    throw Error("Provide a single-line commit message and title up to 120 characters, and a description up to 4,000 characters.")
  }
  const [message, title, body] = fields.map(redactCredentialText)
  return {
    schema: "osiris.github-change-draft.v1",
    delivery: "local_export",
    repository,
    base_branch: base,
    head_branch: head,
    commit_message: message.value,
    pull_request: { draft: true, title: title.value, body: body.value },
    credential_redactions: message.redactions + title.redactions + body.redactions,
  }
}

export function bindChange(
  change: ReturnType<typeof prepareChange>,
  files: Record<string, string>,
  provenanceSha256: string,
) {
  const change_request = {
    ...change,
    provenance_sha256: provenanceSha256,
    files_sha256: jcsSha256Hex(files),
    paths: Object.keys(files).sort(),
  }
  return { change_request, change_request_sha256: jcsSha256Hex(change_request) }
}

/**
 * One rule for which file extension a saved project's language runs as. Used by the workbench (to name the
 * active file) and by the server when it freezes a run's input (to refuse a name that disagrees with the
 * saved language). No dependencies, erasable TypeScript, safe for client and server bundles.
 */
export type SavedLanguage = "dnalang" | "openqasm3" | "python"

export const EXTENSION_FOR_LANGUAGE: Record<SavedLanguage, string> = { dnalang: "dna", openqasm3: "qasm", python: "py" }

export function extensionForLanguage(language: string | null | undefined): string {
  return EXTENSION_FOR_LANGUAGE[(language ?? "dnalang") as SavedLanguage] ?? "dna"
}

/** File name for a saved project: its name, with the extension of the language it was saved as. */
export function projectFilename(name: string, language: string | null | undefined): string {
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "circuit"
  return `${stem}.${extensionForLanguage(language)}`
}

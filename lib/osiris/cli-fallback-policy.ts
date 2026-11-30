import type { CliRunResult, OsirisCliCommand } from "./cli-contracts.ts"

const SANDBOX_REFUSAL_PATTERN = /\b(sandbox|bwrap|bubblewrap|isolation)\b/i

/**
 * Tier 1 in-process fallback is permitted ONLY on a verified terminal capability
 * refusal from osiris-cli-worker:
 *  - Explicit failed execution (`ok === false`) and worker refusal exit code (`exitCode === 2`)
 *  - Not timed out (`!timedOut`), not truncated (`!truncated`), no run-id status (`!workerStatus`)
 *  - Zero partial stdout (`!stdout`)
 *  - Terminal errorCode is strictly `"UNSUPPORTED_CAPABILITY"` (never `"SANDBOX_UNAVAILABLE"`, auth, or protocol)
 *  - Non-empty refusal diagnostic on stderr that is not a sandbox/isolation failure
 */
export function shouldFallbackToInProcessTier1(
  command: OsirisCliCommand,
  result: Pick<CliRunResult, "ok" | "exitCode" | "errorCode" | "stderr"> &
    Partial<Pick<CliRunResult, "timedOut" | "truncated" | "workerStatus" | "stdout">>,
): boolean {
  if (command.cmd !== "compile" && command.cmd !== "sim" && command.cmd !== "inspect") {
    return false
  }
  if (result.ok !== false) return false
  if (result.exitCode !== 2) return false
  if (result.timedOut === true) return false
  if (result.truncated === true) return false
  if (result.workerStatus !== undefined) return false
  if (typeof result.stdout === "string" && result.stdout.length > 0) return false
  if (result.errorCode !== "UNSUPPORTED_CAPABILITY") return false
  if (typeof result.stderr !== "string" || result.stderr.trim().length === 0) return false
  if (SANDBOX_REFUSAL_PATTERN.test(result.stderr)) return false
  return true
}

export async function executeTier1WithCapabilityFallback(opts: {
  command: OsirisCliCommand
  execute: () => Promise<CliRunResult>
  fallback: () => Promise<CliRunResult>
}): Promise<{ result: CliRunResult; fallbackReason: string | null }> {
  const result = await opts.execute()
  if (!shouldFallbackToInProcessTier1(opts.command, result)) {
    return { result, fallbackReason: null }
  }

  const fallbackReason = result.stderr.trim().replace(/\s+/g, " ").slice(0, 400) || "worker capability refusal"
  return { result: await opts.fallback(), fallbackReason }
}

/**
 * Resolves the exact input source bound to a Tier 1 command without ever
 * substituting `activeSource` when `command` targets a different file than `activeFile`.
 */
export function resolveTier1CommandSource(opts: {
  command: OsirisCliCommand
  activeFile?: string
  activeSource?: string
  sourceOverride?: string
  proposedPatches?: ReadonlyMap<string, string>
}): { targetFile: string | undefined; effectiveSource: string | undefined } {
  const requestedFile =
    "file" in opts.command
      ? opts.command.file
      : "syndromeFile" in opts.command
        ? opts.command.syndromeFile
        : undefined

  if (!requestedFile) {
    return { targetFile: opts.activeFile, effectiveSource: opts.sourceOverride ?? opts.activeSource }
  }

  if (opts.sourceOverride !== undefined) {
    return { targetFile: requestedFile, effectiveSource: opts.sourceOverride }
  }

  const patched = opts.proposedPatches?.get(requestedFile)
  if (patched !== undefined) {
    return { targetFile: requestedFile, effectiveSource: patched }
  }

  // Only bind activeSource when activeFile is unnamed or matches requestedFile.
  if (opts.activeSource !== undefined && (!opts.activeFile || opts.activeFile === requestedFile)) {
    return { targetFile: requestedFile, effectiveSource: opts.activeSource }
  }

  return { targetFile: requestedFile, effectiveSource: undefined }
}

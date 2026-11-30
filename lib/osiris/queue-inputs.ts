/**
 * Job-row payload for queued CLI runs (Milestone 3 / P1-P2: queued execution of saved revisions).
 *
 * A queued job must execute the exact saved project revision that was enqueued, so the enqueue
 * route freezes the saved source bytes server-side (read under the requester's RLS, SHA-256
 * hashed on the server) into the job row itself. Later project edits therefore cannot change
 * an already-enqueued run, and the sandbox worker independently recomputes the digest and
 * refuses on mismatch.
 *
 * `cli_job_queue.args` is the only free-form jsonb carrier on the job row, so a frozen job
 * stores an object:
 *
 *   { argv: string[], input: { path, sha256, content } }
 *
 * Commands that need no input file — and legacy jobs enqueued before this contract — keep the
 * plain argv array. The queue worker accepts both shapes, delivers `inputs` to the sandbox
 * worker, and records a content-stripped, engine-labeled args object in `cli_runs` so evidence
 * rows never duplicate source bytes and never claim an engine they did not use.
 *
 * Erasable TypeScript only (no server-only imports) so `node --test` can import it directly.
 */

/** The recorded engine that will execute (or executed) a queued job. */
export const NODE_BETA_ENGINE = "OSIRIS_NODE_BETA"

export interface FrozenInput {
  path: string
  sha256: string
  content: string
}

export type QueueJobArgs = string[] | { argv: string[]; input: FrozenInput }

const SHA256_RE = /^[0-9a-f]{64}$/

export type ExtractedQueueJobArgs =
  | { ok: true; argv: string[]; input: FrozenInput | null }
  | { ok: false; error: string }

/**
 * Parse a `cli_job_queue.args` jsonb value from the queue worker's perspective.
 * Accepts the frozen-object shape and the legacy argv array; rejects everything else
 * (fail closed — an unparseable job must never be run against guessed inputs).
 */
export function extractQueueJobArgs(raw: unknown): ExtractedQueueJobArgs {
  if (Array.isArray(raw)) {
    if (!raw.every((a) => typeof a === "string")) {
      return { ok: false, error: "job args must be an array of strings" }
    }
    return { ok: true, argv: raw as string[], input: null }
  }
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>
    const argv = obj.argv
    if (!Array.isArray(argv) || !argv.every((a) => typeof a === "string" && a.length <= 4096)) {
      return { ok: false, error: "frozen job args.argv must be an array of strings" }
    }
    if (argv.length === 0) {
      return { ok: false, error: "frozen job args.argv must not be empty" }
    }
    const inputRaw = obj.input
    if (inputRaw === undefined || inputRaw === null) {
      return { ok: true, argv: argv as string[], input: null }
    }
    if (typeof inputRaw !== "object" || Array.isArray(inputRaw)) {
      return { ok: false, error: "frozen job args.input must be an object" }
    }
    const input = inputRaw as Record<string, unknown>
    const { path, sha256, content } = input
    if (typeof path !== "string" || !path || path.length > 240 || path.startsWith("/") || path.includes("..")) {
      return { ok: false, error: "frozen job args.input.path is not a workspace-relative path" }
    }
    if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) {
      return { ok: false, error: "frozen job args.input.sha256 is not a hex SHA-256 digest" }
    }
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > 64 * 1024) {
      return { ok: false, error: "frozen job args.input.content is missing or exceeds 64 KiB" }
    }
    return { ok: true, argv: argv as string[], input: input as unknown as FrozenInput }
  }
  return { ok: false, error: "job args must be an argv array or a frozen { argv, input } object" }
}

/** Build the job-row args value: frozen object for file-backed runs, plain argv otherwise. */
export function buildQueueJobArgs(argv: readonly string[], input: FrozenInput | null): QueueJobArgs {
  if (input) return { argv: [...argv], input }
  return [...argv]
}

/**
 * Content-stripped, engine-labeled args for the `cli_runs` evidence row: the run identifies
 * the engine that actually executed it and the exact input digest, without duplicating the
 * frozen source bytes into the ledger.
 */
export function engineLabeledLedgerArgs(
  argv: readonly string[],
  input: FrozenInput | null,
  engine: string = NODE_BETA_ENGINE,
): Record<string, unknown> {
  return {
    argv: [...argv],
    input_sha256: input?.sha256 ?? null,
    input_path: input?.path ?? null,
    engine,
  }
}

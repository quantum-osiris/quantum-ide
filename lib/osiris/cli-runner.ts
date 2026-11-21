import "server-only"

import type { CliRunResult, CliStreamChunk, OsirisCliCommand } from "./cli-contracts"
import { DEFAULT_WORKSPACE_ROOT, dispatchWorkerCli } from "./cli-worker-client"

export type { CliRunResult, CliStreamChunk }

export async function executeOsirisCli(opts: {
  orgId: string
  workspaceId: string
  runId: string
  command: OsirisCliCommand
  timeoutMs?: number
  onChunk?: (event: CliStreamChunk) => void | Promise<void>
}): Promise<CliRunResult> {
  return dispatchWorkerCli({
    orgId: opts.orgId,
    workspaceId: opts.workspaceId,
    runId: opts.runId,
    command: opts.command,
    timeoutMs: opts.timeoutMs,
    onChunk: opts.onChunk,
    workerUrl: process.env.OSIRIS_CLI_WORKER_URL,
    workerToken: process.env.OSIRIS_CLI_WORKER_TOKEN,
    workspaceRoot: process.env.OSIRIS_WORKSPACE_ROOT ?? DEFAULT_WORKSPACE_ROOT,
  })
}

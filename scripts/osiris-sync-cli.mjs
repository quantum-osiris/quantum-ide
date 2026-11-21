#!/usr/bin/env node
/**
 * OSIRIS v1.0 Standalone Sync, Benchmark & Verification CLI (Sprint 7 / S7-02).
 *
 * Commands:
 *   osiris-sync-cli login --url <url> --token <jwt> --org <uuid> --workspace <uuid>
 *   osiris-sync-cli pull [--branch main]
 *   osiris-sync-cli push <file1> [file2 ...] [--branch main]
 *   osiris-sync-cli benchmark <file> [--backends statevector,qccd,quantinuum_h2_1,quantinuum_helios,ibm_fez] [--shots 1024] [--csv]
 *   osiris-sync-cli verify <dispositionId> [--url https://www.quantumagentlab.com]
 */
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  assertSafeRelativeSyncPath,
  pullSyncManifest,
  pushSyncFiles,
  runRemoteBenchmark,
  verifyPublicProofLocally,
} from "../lib/osiris/sync-cli.ts"

const CONFIG_DIR = path.join(os.homedir(), ".osiris")
const CONFIG_PATH = path.join(CONFIG_DIR, "cli-config.json")
const DEFAULT_BASE_URL = "https://www.quantumagentlab.com"

function parseFlags(argv) {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith("--")) {
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (!next || next.startsWith("--")) {
        flags[key] = true
      } else {
        flags[key] = next
        i++
      }
    } else {
      positionals.push(arg)
    }
  }
  return { positionals, flags }
}

async function readConfig() {
  try {
    const raw = await fs.readFile(CONFIG_PATH, "utf8")
    return JSON.parse(raw)
  } catch {
    return { baseUrl: DEFAULT_BASE_URL }
  }
}

async function writeConfig(cfg) {
  await fs.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 })
  await fs.writeFile(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 })
  await fs.chmod(CONFIG_PATH, 0o600)
}

function printHelp() {
  console.log(`OSIRIS CLI v1.0 (Quantum Agent Lab)
Usage:
  node scripts/osiris-sync-cli.mjs login --token <jwt> --org <uuid> --workspace <uuid> [--url https://www.quantumagentlab.com]
  node scripts/osiris-sync-cli.mjs pull [--branch main]
  node scripts/osiris-sync-cli.mjs push <file...> [--branch main]
  node scripts/osiris-sync-cli.mjs benchmark <file> [--backends statevector,qccd,quantinuum_h2_1,quantinuum_helios,ibm_fez] [--shots 1024] [--csv]
  node scripts/osiris-sync-cli.mjs verify <dispositionId> [--url https://www.quantumagentlab.com]`)
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    printHelp()
    return
  }

  const { positionals, flags } = parseFlags(rest)
  const stored = await readConfig()
  const cfg = {
    baseUrl: String(flags.url || stored.baseUrl || DEFAULT_BASE_URL),
    token: typeof flags.token === "string" ? flags.token : stored.token,
    orgId: typeof flags.org === "string" ? flags.org : stored.orgId,
    workspaceId: typeof flags.workspace === "string" ? flags.workspace : stored.workspaceId,
  }

  if (cmd === "login") {
    if (!cfg.token || !cfg.orgId || !cfg.workspaceId) {
      console.error("Usage: login --token <jwt> --org <uuid> --workspace <uuid> [--url <url>]")
      process.exit(1)
    }
    await writeConfig(cfg)
    console.log(`Saved OSIRIS CLI session to ${CONFIG_PATH} (mode 0600, baseUrl=${cfg.baseUrl}, org=${cfg.orgId})`)
    return
  }

  if (cmd === "pull") {
    const res = await pullSyncManifest(cfg, typeof flags.branch === "string" ? flags.branch : undefined)
    if (!res.ok) {
      console.error(`Pull failed (${res.status}): ${res.error}`)
      process.exit(1)
    }
    console.log(`Remote workspace sync blobs (${res.blobs.length}):`)
    for (const b of res.blobs) {
      console.log(`  ${b.file_path}  sha256:${b.content_sha256.slice(0, 16)}  [${b.git_branch}]  ${b.updated_at}`)
    }
    return
  }

  if (cmd === "push") {
    if (positionals.length === 0) {
      console.error("Usage: push <file1> [file2 ...] [--branch main]")
      process.exit(1)
    }
    const files = []
    for (const rel of positionals) {
      const safePath = assertSafeRelativeSyncPath(rel)
      const content = await fs.readFile(path.resolve(process.cwd(), safePath), "utf8")
      files.push({ filePath: safePath, content })
    }
    const res = await pushSyncFiles(cfg, files, {
      gitBranch: typeof flags.branch === "string" ? flags.branch : "main",
    })
    if (res.conflict) {
      console.error(`SYNC CONFLICT (409): ${res.error}`)
      console.error(JSON.stringify(res.conflicts, null, 2))
      process.exit(2)
    }
    if (!res.ok) {
      console.error(`Push failed (${res.status}): ${res.error}`)
      process.exit(1)
    }
    console.log(`Synced ${res.syncedCount} file(s) to ${cfg.baseUrl}`)
    return
  }

  if (cmd === "benchmark") {
    const file = positionals[0]
    if (!file) {
      console.error("Usage: benchmark <file> [--backends statevector,qccd,quantinuum_h2_1,quantinuum_helios,ibm_fez] [--shots 1024] [--csv]")
      process.exit(1)
    }
    const source = await fs.readFile(path.resolve(process.cwd(), file), "utf8")
    const backends =
      typeof flags.backends === "string"
        ? flags.backends.split(",").map((s) => s.trim()).filter(Boolean)
        : ["statevector", "qccd", "quantinuum_h2_1", "quantinuum_helios", "ibm_fez"]
    const res = await runRemoteBenchmark(cfg, {
      source,
      backends,
      shots: flags.shots ? Number(flags.shots) : 1024,
      csv: Boolean(flags.csv),
    })
    if (!res.ok) {
      console.error(`Benchmark failed (${res.status}): ${res.error}`)
      process.exit(1)
    }
    if (flags.csv) {
      process.stdout.write(res.bodyText ?? "")
    } else {
      console.log(JSON.stringify(res.data, null, 2))
    }
    return
  }

  if (cmd === "verify") {
    const dispositionId = positionals[0]
    if (!dispositionId) {
      console.error("Usage: verify <dispositionId> [--url https://www.quantumagentlab.com]")
      process.exit(1)
    }
    const res = await verifyPublicProofLocally(cfg.baseUrl, dispositionId)
    if (!res.ok || !res.proof) {
      console.error(`VERIFICATION FAILED: ${res.error}`)
      process.exit(2)
    }
    console.log(`PROOF INTEGRITY VERIFIED (local SHA-256 digest matches server)`)
    console.log(`  disposition_id : ${res.proof.disposition_id}`)
    console.log(`  status         : ${res.proof.verified_status} (${res.proof.evidence_class}, hardware=${res.proof.hardware})`)
    console.log(`  proof_digest   : ${res.computedDigest}`)
    if (res.proof.zenodo_doi) console.log(`  zenodo_doi     : https://doi.org/${res.proof.zenodo_doi}`)
    return
  }

  console.error(`Unknown command: ${cmd}`)
  printHelp()
  process.exit(1)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})

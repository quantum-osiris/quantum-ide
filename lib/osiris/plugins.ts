/**
 * Tenant Plugin Registry contracts & zero-trust sandbox bounds (Sprint 5 / S5-05).
 *
 * Uses only erasable TypeScript so `node --test` and API routes can import it directly.
 */
import { z } from "zod"
import { isSafeWebhookUrl } from "./tenant-webhooks.ts"

export const PLUGIN_KINDS = [
  "qec_decoder",
  "transpiler_pass",
  "simulator_backend",
  "verifier_hook",
] as const

export const PLUGIN_RUNTIMES = ["wasm", "container_hook"] as const

export const RegisterPluginSchema = z.object({
  orgId: z.string().uuid(),
  slug: z
    .string()
    .trim()
    .min(3)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, "Slug must be lowercase alphanumeric with hyphens"),
  name: z.string().trim().min(2).max(120),
  version: z
    .string()
    .trim()
    .regex(/^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?$/, "Semantic version required (e.g. 1.0.0)"),
  kind: z.enum(PLUGIN_KINDS),
  runtime: z.enum(PLUGIN_RUNTIMES).default("wasm"),
  manifestUrl: z
    .string()
    .trim()
    .url()
    .refine(isSafeWebhookUrl, "Plugin manifestUrl must be a public HTTPS URL"),
  sha256Digest: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{64}$/i, "64-hex SHA-256 artifact digest is required")
    .transform((s) => s.toLowerCase()),
  cpuLimitMs: z.number().int().min(100).max(30_000).default(5_000),
  memoryLimitMb: z.number().int().min(32).max(512).default(128),
  allowNetwork: z.literal(false).default(false),
})

export type RegisterPluginInput = z.infer<typeof RegisterPluginSchema>

export interface PluginProvenanceRecord {
  slug: string
  version: string
  kind: (typeof PLUGIN_KINDS)[number]
  runtime: (typeof PLUGIN_RUNTIMES)[number]
  sha256Digest: string
  sandbox: {
    cpuLimitMs: number
    memoryLimitMb: number
    allowNetwork: false
  }
}

export function buildPluginProvenanceRecord(plugin: {
  slug: string
  version: string
  kind: (typeof PLUGIN_KINDS)[number]
  runtime: (typeof PLUGIN_RUNTIMES)[number]
  sha256_digest: string
  cpu_limit_ms: number
  memory_limit_mb: number
}): PluginProvenanceRecord {
  return {
    slug: plugin.slug,
    version: plugin.version,
    kind: plugin.kind,
    runtime: plugin.runtime,
    sha256Digest: plugin.sha256_digest,
    sandbox: {
      cpuLimitMs: plugin.cpu_limit_ms,
      memoryLimitMb: plugin.memory_limit_mb,
      allowNetwork: false,
    },
  }
}

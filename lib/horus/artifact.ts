import { z } from "zod"

export const digest = z.string().regex(/^[0-9a-f]{64}$/)
const secrets = /(?:bearer\s+\S+|-----BEGIN .{0,30}PRIVATE KEY|gh[pousr]_|github_pat_|ya29\.|sk-[\w-]{16}|(?:token|api[_-]?key|password|secret|credential|client[_-]?id)["']?\s*[:=]|s_[a-f0-9]{32})/i
export const artifact = z.object({
  filename: z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,119}\.(?:qasm|dna|py|txt|md|json)$/)
    .refine(name => !name.includes("..") && name !== "source.txt"),
  source: z.string().max(300000).refine(text => !!text.trim() && !secrets.test(text) &&
    !/[\u0000\ud800-\udfff]/u.test(text) && new TextEncoder().encode(text).length <= 300000),
  sha: digest,
  evidence: z.literal("[ASSERTED]"),
}).strict()
export type Artifact = z.infer<typeof artifact>

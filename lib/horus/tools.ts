import { z } from "zod"

const manifest = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  label: z.string().trim().min(1).max(96),
  permission: z.enum(["local", "simulate", "review", "read", "export"]),
}).strict()
type Manifest = z.infer<typeof manifest>
type Permission = Manifest["permission"]
export type HorusCommand = { name: string; label: string; action: () => void }

// Register trusted modules in the application, never model-provided functions.
// A new tool cannot expand the grants of the context where it is invoked.
export function createToolRegistry<Output>(grants: readonly Permission[]) {
  const allowed = new Set(grants)
  const plugins = new Map<string, { manifest: Manifest; run: (input: unknown) => Output }>()
  function register<T>(meta: Manifest, input: z.ZodType<T>, execute: (args: T) => Output) {
    const checked = manifest.parse(meta)
    if (plugins.has(checked.name)) throw new Error("Duplicate HORUS tool")
    plugins.set(checked.name, { manifest: checked, run: raw => execute(input.parse(raw)) })
  }
  function invoke(name: string, input: unknown) {
    const plugin = plugins.get(name)
    if (!plugin || !allowed.has(plugin.manifest.permission)) throw new Error("Tool unavailable in this context")
    return plugin.run(input)
  }
  function list() {
    return [...plugins.values()].filter(p => allowed.has(p.manifest.permission)).map(p => ({ ...p.manifest }))
  }
  return { register, invoke, list }
}

const groups = {
  local: {
    capture: "Capture source or research", import: "Open a local file", notes: "Project notes",
    convert: "Convert the selection", compile: "Compile to OpenQASM 3", circuit: "View the circuit",
    evidence: "View the latest receipt", runs: "Compare this session's runs", matrix: "Compare backends", terminal: "Simulation log",
    lens: "Compare circuit changes", help: "Browse HORUS commands", account: "Workspace access",
  },
  simulate: { run: "Run with editor settings" },
  read: {
    radar: "Open Research Radar", github: "Browse GitHub circuits", zenodo: "Find Zenodo records",
    history: "Review project revisions", vercel: "Inspect deployments",
  },
  review: { backends: "Check providers and stage a job", drive: "Sync a research artifact", save: "Review a Neon revision" },
  export: { export: "Export this project", cli: "Prepare a CLI capsule" },
} as const
type Group = typeof groups
type CommandName = { [P in keyof Group]: keyof Group[P] }[keyof Group]

// Parse static descriptors once. Buffer-dependent callbacks are bound by the
// Workbench, and are only invoked after the registry checks the requested tool.
export type WorkspaceActions = Partial<Record<CommandName, (() => void) | false>>
function buildWorkspaceCatalog() {
  const registry = createToolRegistry<CommandName>(["local", "simulate", "review", "read", "export"])
  const empty = z.object({}).strict()
  for (const key of Object.keys(groups)) {
    const permission = key as Permission
    for (const [name, label] of Object.entries(groups[permission])) {
      registry.register({ name, label, permission }, empty, () => name as CommandName)
    }
  }
  return registry.list().map(({ name, label }) => ({
    key: name as CommandName, name: "/" + name, label,
    invoke(actions: WorkspaceActions) {
      const handler = actions[registry.invoke(name, {})]
      if (handler) handler()
    },
  }))
}

export const workspaceCommands = buildWorkspaceCatalog()

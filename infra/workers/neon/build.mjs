// Run from the repository root. The output is a single index.mjs per function.
// Never package .env, node_modules, a database URL or a project configuration.
import { build } from "esbuild"
import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { resolve } from "node:path"

for (const kind of ["cli", "verifier", "oauth", "bluequbit"]) {
  const local = kind === "cli" || kind === "verifier"
  const dir = resolve("build/neon", kind)
  mkdirSync(dir, { recursive: true })
  await build({
    stdin: {
      contents: `import { schedule } from "./runtime.mjs"
        import { tick } from "./${kind === "oauth" ? "oauth-trigger" : kind}.mjs"
        ${local ? 'import { withWorker } from "./database.mjs"' : ""}
        export default schedule("${kind}", ${local ? '() => withWorker("' + kind + '", tick)' : 'tick'})`,
      resolveDir: resolve("infra/workers/neon"),
    },
    platform: "node", target: "node24", format: "esm", bundle: true, minify: true,
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
    outfile: resolve(dir, "index.mjs"),
  })
  execFileSync("python3", ["-c", `import pathlib, zipfile
with zipfile.ZipFile("../qal-${kind}.zip", "w") as archive:
    archive.writestr(zipfile.ZipInfo("index.mjs"), pathlib.Path("index.mjs").read_bytes(), zipfile.ZIP_DEFLATED)
`], { cwd: dir })
}

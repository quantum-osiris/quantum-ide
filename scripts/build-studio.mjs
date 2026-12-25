// Build the single-file, offline-capable Studio from the Workbench compiler.
import { buildSync } from "esbuild"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const digest = (data, encoding = "hex") => createHash("sha256").update(data).digest(encoding)
const bundle = (entry, define = {}) => buildSync({
  absWorkingDir: root,
  entryPoints: [entry],
  write: false,
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  legalComments: "none",
  minify: true,
  define,
}).outputFiles[0].text

export function renderStudio() {
  const worker = bundle("studio/worker.js")
  const engine = readFileSync(new URL("../lib/quantum/engine.ts", import.meta.url))
  const theme = bundle("studio/theme.js")
  const studio = bundle("studio/studio.js", {
    ENGINE_SHA: JSON.stringify(digest(engine)),
    WORKER_SHA: JSON.stringify(digest(worker)),
    WORKER_JS: JSON.stringify(worker),
  })
  const values = {
    THEME_HASH: "sha256-" + digest(theme, "base64"),
    STUDIO_HASH: "sha256-" + digest(studio, "base64"),
    THEME_JS: theme,
    STUDIO_JS: studio,
  }
  const template = readFileSync(new URL("../studio/index.html", import.meta.url), "utf8")
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error("Unknown template key " + key)
    return values[key]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(new URL("../public/horus-capture.html", import.meta.url), renderStudio())
}

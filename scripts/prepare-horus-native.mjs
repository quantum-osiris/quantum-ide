// Materialize only a pinned, source-matched release build. No build-time or
// runtime toolchain downloads, shell commands or user-selectable executables.
import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { gzipSync, gunzipSync } from "node:zlib"
import { join } from "node:path"

const root = "tools/horus-compiler"
const packageDir = join(root, "linux-x64")
const sha = bytes => createHash("sha256").update(bytes).digest("hex")
const bytes = path => readFileSync(join(packageDir, path))
const inputs = ["Cargo.toml", "Cargo.lock", "build.rs", "src/lib.rs", "src/base.ll.in",
  "src/adaptive.rs", "src/adaptive.ll.in",
  "src/bin/horus-native.rs", "src/bin/horus-native/llvm.rs", "src/bin/horus-native/distance.rs"]
const sourceSha256 = sha(JSON.stringify(inputs.map(name => [name,sha(readFileSync(join(root, name)))])))

if (process.argv[2] === "--package" && process.argv[3] && !process.env.CI && !process.env.VERCEL) {
  const worker = readFileSync(process.argv[3])
  const pin = { sourceSha256, sha256: sha(worker) }
  writeFileSync(join(packageDir,"horus-native.gz"), gzipSync(worker, {level:9}))
  writeFileSync(join(packageDir,"pin.json"), JSON.stringify(pin, null, 2)+"\n")
}
const pin = JSON.parse(bytes("pin.json"))
const worker = gunzipSync(bytes("horus-native.gz"), {maxOutputLength: 16*1024*1024})
if (pin.sourceSha256 !== sourceSha256 || pin.sha256 !== sha(worker)) {
  throw Error("Native worker or compiler source has changed. Rebuild and verify the Linux package.")
}
if (process.platform === "linux" && process.arch === "x64" && process.report.getReport().header.glibcVersionRuntime) {
  mkdirSync("build", {recursive:true})
  const path = "build/horus-native." + process.pid
  writeFileSync(path, worker, {mode:0o755, flag:"wx"})
  chmodSync(path, 0o755)
  renameSync(path, "build/horus-native")
} else if (process.env.VERCEL) {
  throw Error("Native HORUS compiler requires glibc Linux x86-64")
} else {
  console.warn("Run the native compiler on glibc Linux x86-64. Frontend development is still available.")
}

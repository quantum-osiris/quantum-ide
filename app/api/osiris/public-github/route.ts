import { NextResponse, type NextRequest } from "next/server"
import { ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE } from "@/lib/quantum/laflamme-513"
import { ADAPTIVE_QEC_SOURCE } from "@/lib/quantum/adaptive-qec"
import { QUANTUM_TEMPLATES } from "@/lib/quantum/engine"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }
const MAX_FILE_BYTES = 100_000
const ALLOWED_REPOS = new Set([
  "quantum-osiris/osiris-cli",
  "quantum-osiris/dnalang-core",
  "quantum-osiris/quantum-osiris-portfolio",
])
const FALLBACK_FILES: Record<string, { path: string; content: string; language: "dna-lang" | "openqasm" }[]> = {
  "quantum-osiris/osiris-cli": [{ path: "examples/adaptive_qec.dna", content: ADAPTIVE_QEC_SOURCE, language: "dna-lang" }],
  "quantum-osiris/dnalang-core": [{ path: "examples/adaptive_qec_dynamic.qasm", content: ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, language: "openqasm" }],
  "quantum-osiris/quantum-osiris-portfolio": [{ path: "examples/bell_state.dna", content: QUANTUM_TEMPLATES[0].source, language: "dna-lang" }],
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

function safePath(raw: string): string | null {
  if (raw.length < 1 || raw.length > 240 || raw.startsWith("/") || raw.includes("\\")) return null
  const segments = raw.split("/")
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || !/^[A-Za-z0-9_.-]+$/.test(segment))) return null
  if (!/\.(?:dna|qasm)$/i.test(raw)) return null
  return segments.map(encodeURIComponent).join("/")
}

export async function GET(request: NextRequest) {
  const repo = request.nextUrl.searchParams.get("repo") ?? ""
  if (!ALLOWED_REPOS.has(repo)) return json({ error: "Repository is not in the public import allowlist." }, 400)
  const path = request.nextUrl.searchParams.get("path")
  const fixtures = FALLBACK_FILES[repo] ?? []

  if (path === null) {
    try {
      const repoResponse = await fetch(`https://api.github.com/repos/${repo}`, {
        headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "OSIRIS-Quantum-IDE" },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      })
      if (!repoResponse.ok) throw new Error("repository endpoint unavailable")
      const repoData = (await repoResponse.json()) as { default_branch?: string }
      const branch = typeof repoData.default_branch === "string" && /^[A-Za-z0-9._/-]{1,120}$/.test(repoData.default_branch) ? repoData.default_branch : "main"
      const treeResponse = await fetch(`https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`, {
        headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "OSIRIS-Quantum-IDE" },
        cache: "no-store",
        signal: AbortSignal.timeout(7000),
      })
      if (!treeResponse.ok) throw new Error("repository tree unavailable")
      const tree = (await treeResponse.json()) as { tree?: Array<{ path?: string; type?: string; size?: number }> }
      const files = (tree.tree ?? []).filter((item) => item.type === "blob" && typeof item.path === "string" && /\.(?:dna|qasm)$/i.test(item.path) && (item.size ?? 0) <= MAX_FILE_BYTES).slice(0, 60)
      return json({ repo, branch, source: "LIVE_PUBLIC_API", files: files.map((file) => ({ path: file.path, size: file.size ?? 0 })) })
    } catch {
      return json({ repo, branch: null, source: "LOCAL_FIXTURE_FALLBACK", files: fixtures.map((file) => ({ path: file.path, size: new TextEncoder().encode(file.content).length })) })
    }
  }

  const encodedPath = safePath(path)
  if (!encodedPath) return json({ error: "Only bounded .dna and .qasm file paths are accepted." }, 400)
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/contents/${encodedPath}`, {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "OSIRIS-Quantum-IDE" },
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) throw new Error("GitHub content unavailable")
    const file = (await response.json()) as { encoding?: string; content?: string; size?: number; path?: string }
    if (file.encoding !== "base64" || typeof file.content !== "string" || (file.size ?? 0) > MAX_FILE_BYTES) throw new Error("unsupported GitHub file response")
    const content = Buffer.from(file.content.replace(/\s/g, ""), "base64").toString("utf8")
    if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) return json({ error: "File exceeds import size limit." }, 413)
    return json({ repo, path: file.path ?? path, source: "LIVE_PUBLIC_API", content })
  } catch {
    const fixture = fixtures.find((file) => file.path === path)
    if (fixture) return json({ repo, path: fixture.path, source: "LOCAL_FIXTURE_FALLBACK", content: fixture.content })
    return json({ error: "The public GitHub file is unavailable and no local fixture matches that path." }, 502)
  }
}

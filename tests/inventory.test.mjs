import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const script = fileURLToPath(new URL("../scripts/osiris-inventory.mjs", import.meta.url))

test("the inventory resolves page API calls through imported route constants", () => {
  const root = mkdtempSync(join(tmpdir(), "osiris-inventory-"))
  const write = (path, content) => {
    const target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }

  try {
    write("app/demo/page.tsx", `import { DEMO_ROUTE } from "@/lib/routes"\nexport default function Page() { fetch(DEMO_ROUTE) }`)
    write("app/api/demo/route.ts", "export function GET() {}")
    write("lib/routes.ts", `export const DEMO_ROUTE = "/api/demo"`)
    mkdirSync(join(root, "osiris"))

    const result = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
    assert.equal(result.status, 0, result.stderr)
    const inventory = JSON.parse(result.stdout)
    assert.deepEqual(inventory.pages[0].api_calls, ["/api/demo"])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

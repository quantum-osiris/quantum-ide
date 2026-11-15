// Tests that the static assets the 3D scenes request are in the repository.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"

const path = (rel) => new URL(`../${rel}`, import.meta.url)
const read = (rel) => readFileSync(path(rel), "utf8")

test("the font the helix background loads is served from public/", () => {
  const component = read("components/dna-helix-background.tsx")
  const fonts = [...component.matchAll(/font="(\/fonts\/[^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(fonts, ["/fonts/helvetiker_regular.typeface.json"])
  for (const font of fonts) assert.ok(existsSync(path(`public${font}`)), `public${font} is missing: the pages that show this background fail to render`)
})

test("the font is the unchanged three.js file, with its licence beside it", () => {
  const bytes = readFileSync(path("public/fonts/helvetiker_regular.typeface.json"))
  assert.equal(createHash("sha256").update(bytes).digest("hex"), "d5c5467690f74061179a292af83bd85c4c551e0f106b2af99714f11184c96981")
  const font = JSON.parse(bytes.toString("utf8"))
  assert.equal(font.familyName, "Helvetiker")
  assert.ok(Object.keys(font.glyphs).length > 100)
  assert.match(read("public/fonts/LICENSE"), /MAGENTA Ltd/)
  assert.match(read("public/fonts/README.md"), /d5c5467690f74061179a292af83bd85c4c551e0f106b2af99714f11184c96981/)
})

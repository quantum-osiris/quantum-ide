// WCAG 2.2 AA (SC 1.4.3, 4.5:1 for text under 18.66px bold / 24px) guard for the muted-text token.
//
// The dark palette renders `text-slate-500` at 10-12px. Tailwind's default slate-500 (#62748e)
// measured 4.08:1 on #090d16 (Lighthouse, 2026-12-22), so app/globals.css overrides the token. This test
// recomputes the contrast of whatever value globals.css holds against every surface that token sits on.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8")

function oklchToRgb(L, C, H) {
  const h = (H * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  return linear.map((c) => {
    const v = Math.min(1, Math.max(0, c))
    return Math.round((v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055) * 255)
  })
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const over = (top, alpha, bottom) => top.map((v, i) => Math.round(v * alpha + bottom[i] * (1 - alpha)))
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function parseOklch(value) {
  const m = value.match(/oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)/)
  assert.ok(m, `expected an oklch() value, got ${value}`)
  return [Number(m[1]) / (m[2] ? 100 : 1), Number(m[3]), Number(m[4])]
}

function themeValue(name) {
  const re = new RegExp(`@theme\\s*\\{[^}]*?${name}:\\s*([^;]+);`, "s")
  const m = css.match(re)
  assert.ok(m, `${name} must be overridden in a @theme block of app/globals.css`)
  return m[1].trim()
}

// Surfaces where `text-slate-500` text renders (body, panels, editor gutter, splitter, badges, footer).
const slate900 = oklchToRgb(0.208, 0.042, 265.755)
const SURFACES = {
  "body #07090e": hex("#07090e"),
  "editor #070a10": hex("#070a10"),
  "gutter / matrix #090d16": hex("#090d16"),
  "splitter / params #0a0f1a": hex("#0a0f1a"),
  "panel #0b0f18": hex("#0b0f18"),
  "toggle #0b101b": hex("#0b101b"),
  "header #0e1422": hex("#0e1422"),
  "slate-950": oklchToRgb(0.129, 0.042, 264.695),
  "slate-900": slate900,
  "telemetry badge zinc-900": oklchToRgb(0.21, 0.006, 285.885),
  "diff filler slate-900/40 on #070a10": over(slate900, 0.4, hex("#070a10")),
}

test("muted text token (slate-500) meets 4.5:1 on every dark surface it is used on", () => {
  const fg = oklchToRgb(...parseOklch(themeValue("--color-slate-500")))
  const failures = Object.entries(SURFACES)
    .map(([name, bg]) => [name, Math.round(contrast(fg, bg) * 100) / 100])
    .filter(([, ratio]) => ratio < 4.5)
  assert.deepEqual(failures, [])
})

test("Tailwind's default slate-500 is the measured failure (the override is not cosmetic)", () => {
  const tailwindDefault = oklchToRgb(0.554, 0.046, 257.417)
  assert.deepEqual(tailwindDefault, hex("#62748e"))
  assert.ok(contrast(tailwindDefault, hex("#090d16")) < 4.5)
})

test("light muted text stays legible on the page, editor, toolbar and selected row", () => {
  const root = css.match(/:root\s*\{([^}]+)\}/)[1]
  const fg = hex(root.match(/--muted-foreground:\s*(#[0-9a-f]{6});/)[1])
  for (const surface of ["#eef2f6", "#ffffff", "#e2e8f0", "#d9f3fa"]) {
    assert.ok(contrast(fg, hex(surface)) >= 4.5, surface)
  }
  const palette = readFileSync(new URL("../app/light-palette.css", import.meta.url), "utf8")
  assert.match(palette, /--color-slate-500: var\(--muted-foreground\)/)
})

// Read the actual token values in both modes. Decorative separators are distinct
// from the input token used to identify controls (SC 1.4.11).
for (const [name, rule] of [["light", /:root\s*\{([^}]+)\}/], ["dark", /\.dark\s*\{([^}]+)\}/]]) {
  test(name + " Workbench ink, semantic fills, control borders and focus rings meet AA", () => {
    const tokens = new Map(Array.from(css.match(rule)[1].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g),
      ([, token, color]) => [token, hex(color)]))
    const check = (fg, bg, minimum = 4.5) => {
      assert.ok(tokens.has(fg) && tokens.has(bg), fg + " on " + bg)
      const ratio = contrast(tokens.get(fg), tokens.get(bg))
      assert.ok(ratio >= minimum, fg + " on " + bg + " is " + ratio.toFixed(2))
    }
    const semantic = ["primary", "secondary", "accent", "destructive"]
    for (const surface of ["background", "card", "muted", "well"]) {
      for (const ink of ["foreground", "muted-foreground", "code-ink", ...semantic]) check(ink, surface)
      for (const boundary of ["input", "ring"]) check(boundary, surface, 3)
    }
    for (const fill of semantic) check(fill + "-foreground", fill)
  })
}

/**
 * Pure CSV helpers, shared by the browser Decision Matrix export and the server audit exports.
 *
 * This module must stay free of Node built-ins (`node:crypto`, `node:fs`, ...): it is reachable from
 * client components, and any Node import here makes the bundler ship browser polyfills such as
 * crypto-browserify to every visitor (tests/client-bundle-node-builtins.test.mjs guards this).
 * `billing.ts` re-exports both functions for existing server callers.
 */

/** Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR) and quotes CSV fields. */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`
  }
  return neutralized
}

export function rowsToCsv(columns: readonly string[], rows: Array<Record<string, unknown>>): string {
  const header = columns.map((c) => escapeCsvCell(c)).join(",")
  const body = rows.map((row) => columns.map((col) => escapeCsvCell(row[col])).join(","))
  return [header, ...body].join("\n") + "\n"
}

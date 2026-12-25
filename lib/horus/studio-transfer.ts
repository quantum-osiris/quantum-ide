// Keep the code in this tab only. The URL carries a short-lived lookup key.
export function takeStudioCircuit(
  id: string,
  storage?: Pick<Storage, "getItem" | "removeItem">,
  now = Date.now(),
): { code: string; filename: string } | null {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return null
  const key = "horus.capture." + id
  try {
    // Browsers can deny the sessionStorage getter itself. Consume before parsing,
    // including malformed or expired entries, and refuse a failed removal.
    const session = storage ?? window.sessionStorage
    const raw = session.getItem(key)
    session.removeItem(key)
    if (!raw || raw.length > 400_000) return null
    const doc = JSON.parse(raw)
    if (
      typeof doc?.code !== "string" || !doc.code.trim() || doc.code.length > 65_536 ||
      new TextEncoder().encode(doc.code).length > 65_536 ||
      doc.code.includes("\0") || /[\ud800-\udfff]/u.test(doc.code) ||
      typeof doc.filename !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}\.(dna|qasm)$/.test(doc.filename) ||
      doc.filename.includes("..") || !Number.isSafeInteger(doc.at) || doc.at < 0 ||
      !Number.isSafeInteger(now) || doc.at > now || now - doc.at > 120_000
    ) return null
    return { code: doc.code, filename: doc.filename }
  } catch {
    return null
  }
}

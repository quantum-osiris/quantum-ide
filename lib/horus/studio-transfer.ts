// Consume exactly once. No project data in browser history, URLs, or cross-tab storage.
export function takeStudioCircuit(
  id: string,
  storage: Pick<Storage, "getItem" | "removeItem">,
  now = Date.now(),
): { code: string, filename: string } | null {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return null
  const key = "horus.capture." + id
  try {
    const raw = storage.getItem(key)
    storage.removeItem(key)
    if (!raw || raw.length > 400_000) return null
    const doc = JSON.parse(raw)
    if (typeof doc?.code !== "string" || !doc.code.trim() || doc.code.length > 65536 ||
        typeof doc.filename !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}\.(dna|qasm)$/.test(doc.filename) ||
        doc.filename.includes("..") || !Number.isSafeInteger(doc.at) || doc.at > now || now - doc.at > 120_000) return null
    return { code: doc.code, filename: doc.filename }
  } catch { return null }
}

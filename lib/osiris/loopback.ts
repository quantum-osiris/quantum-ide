export const DEFAULT_OSIRIS_LOOPBACK = "http://127.0.0.1:8788"

export function validateOsirisLoopbackOrigin(value: string): { ok: true; origin: string } | { ok: false; reason: string } {
  try {
    const url = new URL(value)
    const localHost = url.hostname === "127.0.0.1" || url.hostname === "localhost"
    if (url.protocol !== "http:" || !localHost || url.port !== "8788" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return { ok: false, reason: "Use the local osiris-cli origin http://127.0.0.1:8788 or http://localhost:8788 only." }
    }
    return { ok: true, origin: url.origin }
  } catch {
    return { ok: false, reason: "Enter a valid local loopback origin." }
  }
}
